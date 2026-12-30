import { clientIp } from "@/lib/server/tenant";
import { globalDb, scoped } from "@/lib/server/org-context";
import { HttpError, errorResponse } from "@/lib/server/supabase";

/** Aditivo de troca ou extensão. GET ?token= → texto; POST { token, accept, name } → resposta do locatário. */
export const dynamic = "force-dynamic";
export const GET = scoped(async function GET(request: Request) {
  try {
    const { data } = await globalDb().rpc("rental_change_for_token", { p_token: new URL(request.url).searchParams.get("token") ?? "" });
    if (!data) throw new HttpError(404, "Proposta não encontrada. Confira o link ou fale com a locadora.");
    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (e) { return errorResponse(e); }
});
export const POST = scoped(async function POST(request: Request) {
  try {
    const b = (await request.json().catch(() => ({}))) as Record<string, unknown>, db = globalDb(), ip = clientIp(request) ?? "sem-ip";
    const { data: free } = await db.rpc("hit_rate_limit", { p_key: `change:${ip}`, p_max: 20, p_window: "1 hour" });
    if (free === false) throw new HttpError(429, "Muitas tentativas. Aguarde um pouco.");
    if (typeof b.accept !== "boolean") throw new HttpError(422, "Escolha aceitar ou recusar.");
    const { data, error } = await db.rpc("answer_rental_change", { p_token: String(b.token ?? ""), p_accept: b.accept, p_name: String(b.name ?? ""), p_ip: ip });
    if (error) throw new HttpError(error.code === "P0002" ? 404 : 409, ["P0001", "P0002"].includes(error.code ?? "") ? error.message : "Não foi possível registrar. Tente de novo.");
    return Response.json({ status: data });
  } catch (e) { return errorResponse(e); }
});
