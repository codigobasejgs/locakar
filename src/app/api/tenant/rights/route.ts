import { moduleOn, type ModuleKey, type ModuleState } from "@/lib/modules";
import { globalDb } from "@/lib/server/org-context";
import { notifyStaff } from "@/lib/server/push";
import { HttpError } from "@/lib/server/supabase";
import { readBody, tenantOptions, tenantRoute, text } from "@/lib/server/tenant";

/**
 * Direitos do locatário no app: extrato da caução, contestação e pedido de privacidade.
 * GET → só o que a locadora ligou. POST { action } → a regra e a permissão ficam no banco, com a sessão da pessoa.
 */
export const dynamic = "force-dynamic";
export const OPTIONS = tenantOptions;
const KEYS = ["deposits", "disputes", "privacy", "corporate"] as const satisfies readonly ModuleKey[];
const PRIVACY = ["access", "correction", "deletion", "portability", "objection", "information"];

async function modules(orgId: string): Promise<ModuleState> {
  const { data } = await globalDb().from("org_modules").select("module,enabled,settings").eq("organization_id", orgId).in("module", [...KEYS]);
  return Object.fromEntries((data ?? []).map((m) => [m.module, { enabled: m.enabled, settings: m.settings ?? {} }]));
}

export const GET = tenantRoute(async (_request, { db, clientId, orgId }) => {
  const state = await modules(orgId), on = (k: ModuleKey) => moduleOn(state, k), admin = globalDb();
  const { data: rentals } = await db.from("tenant_rentals").select("id").order("start_date", { ascending: false }).limit(5), ids = (rentals ?? []).map((r) => r.id as string);
  const [deposits, disputes, requests, possessions] = await Promise.all([
    on("deposits") ? Promise.all(ids.map(async (id) => ({ rentalId: id, statement: (await db.rpc("deposit_statement", { p_rental: id })).data }))) : [],
    on("disputes") && ids.length ? admin.from("disputes").select("id,rental_id,target_type,target_id,cents,reason,status,resolution,created_at").eq("organization_id", orgId).in("rental_id", ids).order("created_at", { ascending: false }).then((r) => r.data ?? []) : [],
    on("privacy") ? admin.from("privacy_requests").select("protocol,kind,status,answer,created_at,answered_at").eq("organization_id", orgId).eq("client_id", clientId).order("created_at", { ascending: false }).limit(20).then((r) => r.data ?? []) : [],
    on("corporate") ? db.rpc("my_driver_possessions").then((r) => r.data ?? []) : [],
  ]);
  return { enabled: { deposits: on("deposits"), disputes: on("disputes"), privacy: on("privacy") }, deposits: deposits.filter((d) => d.statement), disputes, requests, possessions };
});

export const POST = tenantRoute(async (request, { db, clientId }) => {
  const b = await readBody(request), action = String(b.action ?? ""), reason = text(b.text, 1000);
  const { data: free } = await globalDb().rpc("hit_rate_limit", { p_key: `rights:${clientId}`, p_max: 20, p_window: "1 day" });
  if (free === false) throw new HttpError(429, "Muitos pedidos hoje. Fale com a locadora pelo atendimento.");
  if (!reason || reason.length < 5) throw new HttpError(422, "Explique com pelo menos algumas palavras.");
  const call = async (fn: string, args: Record<string, unknown>) => { const { data, error } = await db.rpc(fn, args); if (error) throw new HttpError(error.code === "42501" ? 403 : 409, ["P0001", "P0002", "42501"].includes(error.code) ? error.message : "Não foi possível registrar. Tente de novo."); return data as string | null; };
  if (action === "contest_deposit") {
    const id = String(b.id ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(422, "Retenção inválida.");
    await call("deposit_contest", { p_id: id, p_text: reason });
    await tell("Caução contestada pelo locatário", reason, "/admin/caucoes", `deposit:${id}`);
    return { ok: true };
  }
  if (action === "dispute") {
    const type = b.type === "fine" ? "fine" : b.type === "receipt" ? "receipt" : null, rentalId = text(b.rentalId, 64), target = text(b.target, 64);
    if (!type || !rentalId || !target) throw new HttpError(422, "Escolha o que você quer contestar.");
    // O valor vem do banco; o app não informa quanto está em disputa.
    const { data: rental } = await db.from("tenant_rentals").select("id,receipts").eq("id", rentalId).maybeSingle();
    if (!rental) throw new HttpError(404, "Locação não encontrada.");
    let amount: unknown;
    if (type === "receipt") amount = ((rental.receipts ?? []) as { id: string; amount: number }[]).find((r) => r.id === target)?.amount;
    else amount = (await globalDb().from("fines").select("amount").eq("id", target).eq("client_id", clientId).maybeSingle()).data?.amount;
    if (amount == null) throw new HttpError(404, "Item não encontrado nesta locação.");
    const id = await call("open_dispute", { p_rental: rentalId, p_type: type, p_target: target, p_cents: Math.round(Number(amount) * 100), p_reason: reason });
    await tell(type === "receipt" ? "Parcela contestada pelo locatário" : "Multa contestada pelo locatário", reason, "/admin/contestacoes", `dispute:${id}`);
    return { ok: true };
  }
  if (action === "privacy") {
    if (!PRIVACY.includes(String(b.kind))) throw new HttpError(422, "Escolha o tipo de pedido.");
    const protocol = await call("open_privacy_request", { p_kind: b.kind, p_details: reason });
    await tell("Pedido de privacidade pelo aplicativo", `Protocolo ${protocol}`, "/admin/privacidade", `privacy:${protocol}`);
    return { ok: true, protocol };
  }
  throw new HttpError(400, "Ação inválida.");
});

/** Aviso à equipe não pode derrubar o registro que já foi feito. */
const tell = (title: string, body: string, url: string, dedupeKey: string) => notifyStaff([{ type: "tenant.rights", category: "rentals", severity: "warning", title, body: body.slice(0, 200), url, dedupeKey }]).then(() => {}, (e: Error) => console.error("[direitos] aviso:", e.message));
