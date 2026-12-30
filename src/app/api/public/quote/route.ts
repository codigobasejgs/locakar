import { clientIp } from "@/lib/server/tenant";
import { globalDb, loadOrgBySlug, runWithOrg, scoped } from "@/lib/server/org-context";
import { notifyStaff, serviceDb } from "@/lib/server/push";
import { HttpError, errorResponse } from "@/lib/server/supabase";
import { isValidDoc, docKind } from "@/lib/utils";
import { isPixReady, pixPayload } from "@/lib/billing";
import { DEFAULT_SETTINGS } from "@/lib/constants";
import { mergeSettings } from "@/repositories/types";

/**
 * Cotação pública. GET ?slug= (vitrine) ou ?token= (proposta). POST { slug, ... } cria pedido; { token, accept } aceita.
 * Preço, validade, vaga e estado vêm sempre do banco; o navegador nunca envia valor.
 */
export const dynamic = "force-dynamic";
const friendly = (e: { code?: string; message: string }) => new HttpError(e.code === "P0002" ? 404 : 409, ["P0001", "P0002", "23P01", "42501"].includes(e.code ?? "") ? e.message : "Não foi possível concluir. Tente de novo em instantes.");

export const GET = scoped(async function GET(request: Request) {
  try {
    const q = new URL(request.url).searchParams, db = globalDb(), token = q.get("token");
    if (token) {
      const { data } = await db.rpc("quote_for_token", { p_token: token });
      if (!data) throw new HttpError(404, "Proposta não encontrada. Confira o link ou fale com a locadora.");
      const quote = data as { status: string; depositCents: number; number: number; org: { slug: string } };
      // Pix do sinal: só quando a vaga está retida e a locadora tem chave cadastrada. A equipe confere e confirma.
      let pix: string | null = null;
      if (quote.status === "awaiting_deposit") {
        const org = await loadOrgBySlug(quote.org.slug);
        const { data: s } = await db.from("settings").select("data").eq("organization_id", org!.id).maybeSingle(), settings = mergeSettings(DEFAULT_SETTINGS, s?.data);
        if (isPixReady(settings.pix) && settings.pix.enabled !== false) pix = pixPayload(settings.pix, quote.depositCents / 100, `COT${quote.number}`);
      }
      return Response.json({ quote: data, pix }, { headers: { "Cache-Control": "no-store" } });
    }
    const { data } = await db.rpc("public_quote_options", { p_slug: q.get("slug") ?? "" });
    if (!data) throw new HttpError(404, "Esta locadora não recebe cotações pelo site.");
    return Response.json(data, { headers: { "Cache-Control": "public, max-age=60" } });
  } catch (e) {
    return errorResponse(e);
  }
});

export const POST = scoped(async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>, db = globalDb(), ip = clientIp(request) ?? "sem-ip";
    const { data: free } = await db.rpc("hit_rate_limit", { p_key: `quote:${ip}`, p_max: 20, p_window: "1 hour" });
    if (free === false) throw new HttpError(429, "Muitos pedidos deste acesso. Tente mais tarde ou fale pelo WhatsApp.");
    if (body.token) {
      const doc = String(body.document ?? ""), kind = docKind(doc);
      if (!kind || !isValidDoc(doc, kind)) throw new HttpError(422, "CPF ou CNPJ inválido.");
      if (body.accepted !== true) throw new HttpError(422, "Confirme que leu e aceita as condições.");
      const { data, error } = await db.rpc("accept_quote", { p_token: String(body.token), p_version: Number(body.version), p_name: String(body.name ?? ""), p_doc: doc, p_ip: ip });
      if (error) throw friendly(error);
      const { data: row } = await db.from("quotes").select("organization_id,number,customer_name").eq("token", String(body.token)).single();
      await notify(row!.organization_id as string, `Cotação ${row!.number} aceita`, `${row!.customer_name} · ${data === "awaiting_deposit" ? "vaga retida, aguardando o sinal" : data === "review" ? "sem carro livre: decida" : "confirme a reserva"}`, `quote:${body.token}:accepted`);
      return Response.json({ status: data });
    }
    const org = await loadOrgBySlug(String(body.slug ?? "").toLowerCase());
    if (!org) throw new HttpError(404, "Locadora não encontrada.");
    const { data: id, error } = await db.rpc("create_quote", { p_org: org.id, p: { name: body.name, phone: body.phone, email: body.email, groupId: body.groupId, unitId: body.unitId, returnUnitId: body.returnUnitId, startAt: body.startAt, endAt: body.endAt, extras: Array.isArray(body.extras) ? body.extras.slice(0, 20) : [], message: body.message } });
    if (error) throw friendly(error);
    const { data: q } = await db.from("quotes").select("token,number,status").eq("id", id).single();
    await notify(org.id, `Nova cotação ${q!.number} pelo site`, `${String(body.name).slice(0, 60)}${q!.status === "requested" ? " pediu preço" : ""}`, `quote:${id}:created`);
    return Response.json({ token: q!.token, status: q!.status });
  } catch (e) {
    return errorResponse(e);
  }
});

async function notify(orgId: string, title: string, body: string, dedupeKey: string) {
  const { loadOrg } = await import("@/lib/server/org-context"), org = await loadOrg(orgId);
  if (org) await runWithOrg({ org }, () => notifyStaff([{ type: "rental.requested", category: "rentals", severity: "info", title, body, url: "/admin/cotacoes", dedupeKey }], { db: serviceDb() })).catch((e) => console.error("[cotacao] aviso:", (e as Error).message));
}
