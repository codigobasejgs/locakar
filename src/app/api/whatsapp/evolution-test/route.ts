import { loadCopilotConfig } from "@/lib/server/copilot";
import { scoped } from "@/lib/server/org-context";
import { serviceDb } from "@/lib/server/push";
import { HttpError, errorResponse, requireStaff } from "@/lib/server/supabase";
import { audit, clientIp } from "@/lib/server/tenant";
import { normalizeTestPhones } from "@/lib/whatsapp/evolution-cards";

/**
 * Teste controlado de botões/listas nativos da Evolution (Configurações → WhatsApp). Dono/administrador.
 * GET → { enabled, phones }. POST { enabled, phones } ativa/desativa só para os telefones listados.
 * Reversão: enabled=false (as conversas voltam na hora para o menu numerado).
 */
export const dynamic = "force-dynamic";

export const GET = scoped(async function GET() {
  try {
    await requireStaff("integrations");
    const cfg = await loadCopilotConfig();
    return Response.json({ enabled: Boolean(cfg.evolution_interactive), phones: cfg.evolution_test_phones ?? [], migrationReady: "evolution_test_phones" in cfg });
  } catch (e) {
    return errorResponse(e);
  }
});

export const POST = scoped(async function POST(request: Request) {
  try {
    const { userId } = await requireStaff("integrations");
    const body = (await request.json().catch(() => ({}))) as { enabled?: unknown; phones?: unknown };
    const phones = normalizeTestPhones(body.phones);
    const enabled = body.enabled === true;
    if (enabled && !phones.length) throw new HttpError(400, "Informe ao menos um telefone de teste com DDD.");
    const cfg = await loadCopilotConfig();
    const { error } = await serviceDb()
      .from("copilot_config")
      .update({ evolution_interactive: enabled, evolution_test_phones: phones, updated_at: new Date().toISOString() })
      .eq("instance_key", cfg.instance_key);
    if (error) throw new HttpError(409, /column/i.test(error.message) ? "Aplique a migration 20261211000000_evolution_interactive_test.sql." : "Não foi possível salvar.");
    await audit({ actorType: "staff", actorId: userId, action: enabled ? "evolution.interactive_test_on" : "evolution.interactive_test_off", entity: "copilot_config", details: { phones: phones.map((p) => `••••${p.slice(-4)}`) }, ip: clientIp(request) });
    return Response.json({ ok: true, enabled, phones });
  } catch (e) {
    return errorResponse(e);
  }
});
