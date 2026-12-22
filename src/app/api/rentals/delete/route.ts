import { cancelCharge, loadAsaasConfig, loadTx } from "@/lib/server/asaas";
import { cancelGatewayTx } from "@/lib/server/gateways";
import { scoped } from "@/lib/server/org-context";
import { serviceDb } from "@/lib/server/push";
import { deleteRentalAsOwner } from "@/lib/server/rental-delete";
import { cancelSignature } from "@/lib/server/signature/service";
import { HttpError, errorResponse, requireStaff } from "@/lib/server/supabase";
import { clientIp } from "@/lib/server/tenant";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST { rentalId, version, force } → exclusão definitiva da locação. Só o proprietário (papel lido do banco). */
export const POST = scoped(async function POST(request: Request) {
  try {
    const { userId, orgId, role } = await requireStaff("operate");
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const db = serviceDb();
    const actor = { id: userId, ip: clientIp(request) };
    const result = await deleteRentalAsOwner(
      db,
      { orgId, userId, role, rentalId: body.rentalId, version: body.version, force: body.force === true, ip: actor.ip },
      {
        async asaas(id) {
          const cfg = await loadAsaasConfig(db);
          if (!cfg) throw new HttpError(409, "integração Asaas não configurada");
          await cancelCharge(db, cfg, await loadTx(db, id), actor);
        },
        gateway: (id) => cancelGatewayTx(db, id, actor),
        signature: (id) => cancelSignature(id, userId),
      },
    );
    return Response.json(result, { status: result.deleted ? 200 : 409, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
});
