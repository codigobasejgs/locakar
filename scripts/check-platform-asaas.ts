/**
 * Mensalidade Frota Easy somente pelo Asaas da plataforma — teste offline (sem rede, sem banco real, dados fictícios).
 * Rodar: node scripts/check-platform-asaas.cjs
 */
import assert from "node:assert/strict";

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {
  plans: [{ id: "essencial", name: "Essencial", price_cents: 7990, promo_price_cents: 7990, promo_active: false, promo_ends_at: null, active: true }],
  platform_invoices: [],
  organizations: [],
  subscriptions: [{ organization_id: "11111111-1111-4111-8111-111111111111", signup_offer: null }],
  subscription_terms: [],
};
let cycle = "start";
let termsFail = false;
const orgs: Record<string, Row> = {
  ok: { id: "11111111-1111-4111-8111-111111111111", name: "Locadora Teste", legal_name: "Locadora Teste Ltda", document: "11.222.333/0001-81", email: "teste@example.com", status: "trial" },
  semdoc: { id: "22222222-2222-4222-8222-222222222222", name: "Sem Documento", document: "", status: "trial" },
};
tables.organizations.push(...Object.values(orgs));
const settled: string[] = [];

/** Query builder mínimo do supabase-js usado pelo módulo (select/eq/not/order/limit/maybeSingle/insert/update/single). */
function from(table: string) {
  const filters: [string, string, unknown][] = [];
  let pendingInsert: Row | null = null;
  let pendingUpdate: Row | null = null;
  const rows = () => (tables[table] ?? []).filter((r) => filters.every(([op, k, v]) => (op === "eq" ? r[k] === v : r[k] != null)));
  const q = {
    select: () => q,
    eq: (k: string, v: unknown) => (filters.push(["eq", k, v]), q),
    not: (k: string) => (filters.push(["notnull", k, null]), q),
    order: () => q,
    limit: () => q,
    insert: (r: Row) => ((pendingInsert = { id: crypto.randomUUID(), status: "pending", ...r }), q),
    update: (r: Row) => ((pendingUpdate = r), q),
    maybeSingle: async () => ({ data: rows().at(-1) ?? null, error: null }),
    single: async () => {
      if (pendingInsert) {
        tables[table].push(pendingInsert);
        return { data: pendingInsert, error: null };
      }
      return { data: rows()[0] ?? null, error: null };
    },
    then: (res: (v: unknown) => void) => {
      if (!pendingUpdate) return res(table === "subscription_terms" && termsFail ? { data: null, error: { message: "fora do ar" } } : { data: rows(), error: null });
      if (pendingUpdate) for (const r of rows()) Object.assign(r, pendingUpdate);
      res({ data: null, error: null });
    },
  };
  return q;
}
export const fakeDb = {
  from,
  rpc: async (fn: string, args: { p_id: string }) => {
    if (fn === "subscription_cycle_key") return { data: cycle, error: null };
    const inv = tables.platform_invoices.find((r) => r.id === args.p_id);
    if (!inv || inv.status !== "pending") return { data: null, error: null };
    inv.status = "paid";
    settled.push(args.p_id);
    return { data: "2027-01-08T00:00:00Z", error: null };
  },
};

// Asaas simulado: registra cada chamada e a chave usada.
const calls: { method: string; url: string; key: string | null; body?: Row }[] = [];
let paymentStatus = "PENDING";
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const key = new Headers(init?.headers).get("access_token");
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, url, key, body });
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  if (url.includes("/customers?")) return json(200, { data: [] });
  if (url.endsWith("/customers")) return json(200, { id: "cus_ficticio" });
  if (method === "POST" && url.endsWith("/payments")) return json(200, { id: "pay_ficticio", invoiceUrl: "https://sandbox.asaas.com/i/ficticio" });
  if (method === "GET" && url.includes("/payments/pay_ficticio")) return json(200, { id: "pay_ficticio", status: paymentStatus, value: 79.9 });
  if (method === "DELETE" && url.includes("/payments/pay_ficticio")) return json(200, { deleted: true });
  return json(404, { errors: [{ code: "not_found" }] });
}) as typeof fetch;

process.env.PLATFORM_ASAAS_API_KEY = "$aact_hmlg_chave_ficticia_de_teste_0001";
process.env.PLATFORM_ASAAS_WEBHOOK_TOKEN = "w".repeat(40);

(async () => {
  (globalThis as { __fakeDb?: unknown }).__fakeDb = fakeDb;
  const billing = await import("../src/lib/server/platform-billing");
  const { POST: webhook } = await import("../src/app/api/webhooks/platform-asaas/route");

  // Só Asaas: InfinitePay nunca é oferecida para a mensalidade.
  assert.deepEqual(await billing.billingProviders(), { infinitepay: false, asaas: true });

  // Sem CNPJ/CPF: falha antes de registrar fatura ou chamar o Asaas.
  await assert.rejects(billing.createPlanInvoice({ orgId: orgs.semdoc.id as string, planId: "essencial", userId: "u" }), /CNPJ\/CPF/);
  assert.equal(tables.platform_invoices.length, 0);
  assert.equal(calls.length, 0);

  // Cobrança de R$ 79,90 com a chave da plataforma, referência da fatura e cliente escolhe Pix/boleto/cartão.
  const inv = await billing.createPlanInvoice({ orgId: orgs.ok.id as string, planId: "essencial", userId: "u" });
  assert.equal(inv.amountCents, 7990);
  const pay = calls.find((c) => c.method === "POST" && c.url.endsWith("/payments"))!;
  assert.ok(pay.url.startsWith("https://api-sandbox.asaas.com/v3"), "ambiente pelo prefixo da chave");
  assert.equal(pay.key, process.env.PLATFORM_ASAAS_API_KEY, "chave da plataforma, nunca a de uma locadora");
  assert.equal(pay.body!.value, 79.9);
  assert.equal(pay.body!.billingType, "UNDEFINED");
  assert.equal(pay.body!.externalReference, `frotaeasy-inv:${inv.id}`);
  assert.equal(tables.platform_invoices[0].provider, "asaas");

  // Segunda tentativa com fatura em aberto: reaproveita o link, sem nova cobrança.
  const before = calls.length;
  const again = await billing.createPlanInvoice({ orgId: orgs.ok.id as string, planId: "essencial", userId: "u" });
  assert.equal(again.id, inv.id);
  assert.equal(calls.length, before, "sem chamada nova ao Asaas");

  const event = (status = "PAYMENT_RECEIVED", paymentId = "pay_ficticio") =>
    new Request("https://x/api/webhooks/platform-asaas", {
      method: "POST",
      headers: { "asaas-access-token": process.env.PLATFORM_ASAAS_WEBHOOK_TOKEN! },
      body: JSON.stringify({ id: `evt_${Math.random()}`, event: status, payment: { id: paymentId, externalReference: `frotaeasy-inv:${inv.id}` } }),
    });

  // Webhook sem token / token errado: 401, nada muda.
  assert.equal((await webhook(new Request("https://x", { method: "POST", body: "{}" }))).status, 401);
  assert.equal((await webhook(new Request("https://x", { method: "POST", headers: { "asaas-access-token": "x".repeat(40) }, body: "{}" }))).status, 401);

  // Evento de pagamento, mas o Asaas ainda diz PENDING: não baixa.
  assert.equal((await (await webhook(event())).json()).decision, "pending");
  assert.equal(settled.length, 0);

  // Payment id diferente do registrado: ignora (evento forjado com referência válida).
  paymentStatus = "RECEIVED";
  assert.equal((await (await webhook(event("PAYMENT_RECEIVED", "pay_outro"))).json()).decision, "unknown");
  assert.equal(settled.length, 0);

  // Confirmado no Asaas: baixa uma vez; reenvio do evento não duplica.
  assert.equal((await (await webhook(event())).json()).decision, "paid");
  assert.equal((await (await webhook(event())).json()).decision, "already");
  assert.deepEqual(settled, [inv.id]);

  // ---------- Item 02: preço contratado ----------
  const org = orgs.ok.id as string;
  tables.plans.push({ id: "completo", name: "Completo", price_cents: 10990, promo_price_cents: 7990, promo_active: true, promo_ends_at: "2020-01-01T00:00:00Z", promo_guarantee: "while_active", active: true });
  cycle = "c2";
  tables.subscription_terms.push({ id: "t1", organization_id: org, version: 1, plan_id: "completo", price_cents: 7990, list_price_cents: 10990, kind: "promo", guarantee: "while_active", accepted_at: "2026-11-01T00:00:00Z", status: "active" });
  const kept = await billing.createPlanInvoice({ orgId: org, planId: "completo", userId: "u" });
  assert.equal(kept.amountCents, 7990, "promoção acabou, preço contratado continua");
  const row = tables.platform_invoices.find((r) => r.id === kept.id)!;
  assert.deepEqual([row.cycle_key, row.terms_id, (row.price_snapshot as Row).reason, (row.price_snapshot as Row).listCents], ["c2", "t1", "contracted", 10990], "retrato na fatura");
  // Trocar a escolha no mesmo ciclo cancela a cobrança anterior no Asaas antes de criar outra.
  paymentStatus = "PENDING";
  const other = await billing.createPlanInvoice({ orgId: org, planId: "essencial", userId: "u" });
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url.includes("pay_ficticio")) && row.status === "cancelled" && other.id !== kept.id);
  // Se a anterior já foi paga no provedor, não gera outra.
  paymentStatus = "RECEIVED";
  await assert.rejects(billing.createPlanInvoice({ orgId: org, planId: "completo", userId: "u" }), /já foi recebido/);
  // Dúvida contratual ou leitura indisponível: nenhuma cobrança sai.
  const n = tables.platform_invoices.length, c0 = calls.length;
  tables.subscription_terms.length = 0;
  tables.subscriptions[0].signup_offer = { at: "2026-12-20", plans: { completo: { price: 10990, promo: 7990, ends: "2020-01-01T00:00:00Z", guarantee: "while_active" } } };
  await assert.rejects(billing.createPlanInvoice({ orgId: org, planId: "completo", userId: "u" }), /Confirmamos o preço/);
  termsFail = true;
  await assert.rejects(billing.createPlanInvoice({ orgId: org, planId: "completo", userId: "u" }), /confirmar o seu preço/);
  termsFail = false;
  assert.deepEqual([tables.platform_invoices.length, calls.length], [n, c0]);

  // Cobrança de locação (locakar-tx:) é ignorada por este webhook.
  const rental = new Request("https://x", { method: "POST", headers: { "asaas-access-token": process.env.PLATFORM_ASAAS_WEBHOOK_TOKEN! }, body: JSON.stringify({ id: "evt_tx", event: "PAYMENT_RECEIVED", payment: { id: "pay_tx", externalReference: "locakar-tx:6f1c1f3e-2b7a-4c1d-9e8f-0a1b2c3d4e5f" } }) });
  assert.equal((await (await webhook(rental)).json()).ignored, true);

  // Sem chave da plataforma: indisponível (não cai no Asaas de locadora nenhuma).
  delete process.env.PLATFORM_ASAAS_API_KEY;
  assert.deepEqual(await billing.billingProviders(), { infinitepay: false, asaas: false });
  await assert.rejects(billing.createPlanInvoice({ orgId: orgs.ok.id as string, planId: "essencial", userId: "u" }), /não configurado/);

  console.log("✓ mensalidade Asaas da plataforma: só Asaas, R$ 79,90, chave da plataforma, link reaproveitado, webhook autenticado, baixa única só após confirmação");
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
