/**
 * Webhook da Evolution de ponta a ponta (dados fictícios, sem rede/banco real): autenticação, instância,
 * duplicada, fromMe, grupo, e botões nativos SÓ na conversa de teste com reserva numerada.
 * Rodar: node scripts/check-evolution-webhook.cjs
 */
import assert from "node:assert/strict";

const ORG = "11111111-1111-4111-8111-111111111111";
type Row = Record<string, unknown>;
const T: Record<string, Row[]> = {
  organizations: [{ id: ORG, slug: "locakar", name: "Locadora Teste", status: "active" }],
  copilot_config: [],
  customer_bot_sessions: [],
  whatsapp_conversations: [],
  whatsapp_messages: [],
  notifications: [],
};
const cfg = (o: Row = {}) => (T.copilot_config = [{ organization_id: ORG, enabled: true, mode: "buttons", level: 1, admin_phones: [], instance_key: "k", connected_jid: null, connected_lid: null, customer_bot_enabled: true, evolution_interactive: true, evolution_test_phones: ["5511999990000"], ...o }]);

/** Supabase mínimo: filtros eq, insert com unique por provider_id, upsert ignoreDuplicates, update. */
function from(table: string) {
  const f: [string, unknown][] = [];
  let op: { kind: "insert" | "update" | "upsert" | "delete"; row?: Row; opts?: { ignoreDuplicates?: boolean } } | null = null;
  const rows = () => (T[table] ??= []).filter((r) => f.every(([k, v]) => r[k] === v));
  const run = () => {
    if (op?.kind === "insert") {
      if (table === "whatsapp_messages" && T[table].some((r) => r.provider_id === op!.row!.provider_id)) return { data: null, error: { code: "23505", message: "dup" } };
      T[table].push({ ...op.row });
      return { data: op.row, error: null };
    }
    if (op?.kind === "upsert") {
      const exists = T[table].some((r) => r.jid === op!.row!.jid && r.provider === op!.row!.provider);
      if (!exists) T[table].push({ ...op.row });
      return { data: null, error: null };
    }
    if (op?.kind === "update") {
      for (const r of rows()) Object.assign(r, op.row);
      return { data: null, error: null };
    }
    return { data: rows(), error: null };
  };
    const q = {
    select: () => q, eq: (k: string, v: unknown) => (f.push([k, v]), q), neq: () => q, in: () => q, order: () => q, range: () => q, limit: () => q, gte: () => q,
    insert: (r: Row) => ((op = { kind: "insert", row: r }), q),
    update: (r: Row) => ((op = { kind: "update", row: r }), q),
    upsert: (r: Row, o?: { ignoreDuplicates?: boolean }) => ((op = { kind: "upsert", row: r, opts: o }), q),
    delete: () => ((op = { kind: "delete" }), q),
    maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
    single: async () => ({ data: rows()[0] ?? null, error: null }),
    then: (res: (v: unknown) => void, rej?: (e: unknown) => void) => Promise.resolve(run()).then(res, rej),
  };
  return q;
}
(globalThis as { __fakeDb?: unknown }).__fakeDb = { from, rpc: async (fn: string) => ({ data: fn === "customer_bot_take" ? "ok" : null, error: null }) };

// Evolution simulada.
const sent: { path: string; body: Row }[] = [];
let nativeFails = false;
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  const path = url.replace(/^https:\/\/evo\.test/, "").split("/").slice(0, 3).join("/");
  sent.push({ path, body });
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  if ((path === "/message/sendButtons" || path === "/message/sendList") && nativeFails) return json(400, { response: { message: "TypeError: this.isZero is not a function" } });
  if (path.startsWith("/message/")) return json(201, { key: { id: `OUT${sent.length}` }, status: "DELIVERY_ACK" });
  return json(404, {});
}) as typeof fetch;

process.env.EVOLUTION_API_URL = "https://evo.test";
process.env.EVOLUTION_API_KEY = "chave-global-ficticia";
process.env.EVOLUTION_INSTANCE = "locakar";
process.env.SUPABASE_SECRET_KEY = "sb_secret_ficticia";
process.env.NEXT_PUBLIC_SITE_URL = "https://frota.test";

(async () => {
  const { evolutionHookToken } = await import("../src/lib/server/whatsapp-inbox");
  const { POST } = await import("../src/app/api/webhooks/evolution/route");
  const hook = (data: Row | Row[], o: { token?: string; instance?: string } = {}) =>
    POST(new Request(`https://frota.test/api/webhooks/evolution?org=${ORG}&token=${o.token ?? evolutionHookToken(ORG)}`, { method: "POST", body: JSON.stringify({ event: "messages.upsert", instance: o.instance ?? "locakar", data }) }));
  const msg = (id: string, text: string, o: Row = {}) => ({ key: { id, remoteJid: "5511999990000@s.whatsapp.net", fromMe: false, ...o }, pushName: "Cliente Teste", message: { conversation: text } });
  const flush = () => new Promise((r) => setTimeout(r, 4500));

  cfg();
  // Autenticação.
  assert.equal((await hook(msg("MSGA1", "oi"), { token: "0".repeat(64) })).status, 401, "token errado");
  assert.equal((await hook(msg("MSGA1", "oi"), { token: "curto" })).status, 401);
  // Instância de outro sistema: ignorada.
  assert.equal((await (await hook(msg("MSGA2", "oi"), { instance: "Tubarao" })).json()).ignored, true);
  // Conversa nova da Evolution começa em "human": grava, não responde.
  sent.length = 0;
  await hook(msg("MSGA3", "oi"));
  await flush();
  assert.equal(sent.length, 0, "conversa em modo humano: robô não responde");
  // Equipe põe a conversa em "botões": sempre sendButtons (nunca sendList), sem lista numerada no corpo.
  T.whatsapp_conversations[0].mode = "buttons";
  await hook(msg("MSGA4", "oi"));
  await flush();
  assert.ok(sent.some((s) => s.path === "/message/sendButtons"), "número de teste recebe sendButtons");
  assert.ok(!sent.some((s) => s.path === "/message/sendList"), "nunca envia lista (sendList)");
  assert.ok(!sent.some((s) => s.path === "/message/sendText"), "sem texto duplicado quando o botão funciona");
  const firstBtn = sent.find((s) => s.path === "/message/sendButtons")!;
  assert.equal(/\n1\. /.test(String(firstBtn.body.description)), false, "corpo do botão limpo, sem lista 1..N");
  assert.ok(JSON.stringify(firstBtn.body.buttons).includes("\"id\":\"evo_more:2\""), "pagina em 3 botões com 'Mais opções'");
  // Clique em "Mais opções" (evo_more:2): abre a 2ª página de botões com "Atendente".
  sent.length = 0;
  await hook({ key: { id: "MSGA4M", remoteJid: "5511999990000@s.whatsapp.net", fromMe: false }, message: { interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: "evo_more:2" }) } } } });
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].path, "/message/sendButtons");
  assert.ok(JSON.stringify(sent[0].body.buttons).includes("\"id\":\"human\""), "página seguinte traz botão Atendente");
  // Mesma mensagem de novo: nada.
  sent.length = 0;
  await hook(msg("MSGA4", "oi"));
  await flush();
  assert.equal(sent.length, 0, "duplicada não responde de novo");
  // Própria mensagem e grupo: ignorados.
  await hook(msg("MSGA5", "oi", { fromMe: true }));
  await hook({ key: { id: "MSGA6", remoteJid: "120363000000@g.us", fromMe: false }, message: { conversation: "oi" } });
  await flush();
  assert.equal(sent.length, 0, "fromMe e grupo ignorados");
  // Evolution 2.3.7 recusa o botão: vai o menu numerado (uma vez).
  nativeFails = true;
  await hook(msg("MSGA7", "menu"));
  await flush();
  assert.ok(sent.some((s) => s.path === "/message/sendText" && /\n1\. /.test(String(s.body.text))), "reserva: menu numerado");
  nativeFails = false;
  // Pedido de atendente: conversa vira humano e equipe é avisada.
  sent.length = 0;
  await hook({ key: { id: "MSGA8", remoteJid: "5511999990000@s.whatsapp.net", fromMe: false }, message: { listResponseMessage: { singleSelectReply: { selectedRowId: "human" } } } });
  await flush();
  assert.equal(T.whatsapp_conversations[0].mode, "human", "robô pausado");
  assert.ok(sent.some((s) => /atendente vai continuar/.test(JSON.stringify(s.body))), "cliente avisado");
  // Fora do teste: outro número recebe só o menu numerado de sempre.
  T.whatsapp_conversations.push({ organization_id: ORG, provider: "evolution", jid: "5511888880000@s.whatsapp.net", phone: "5511888880000", mode: "buttons" });
  sent.length = 0;
  await hook({ key: { id: "MSGB1", remoteJid: "5511888880000@s.whatsapp.net", fromMe: false }, pushName: "Outro", message: { conversation: "oi" } });
  await flush();
  assert.ok(sent.length > 0 && sent.every((s) => s.path === "/message/sendText"), "fora do teste: só texto, comportamento antigo");
  // Reversão: chave desligada, nem o número de teste recebe botão.
  cfg({ evolution_interactive: false });
  T.whatsapp_conversations[0].mode = "buttons";
  sent.length = 0;
  await hook(msg("MSGA9", "oi"));
  await flush();
  assert.ok(sent.length > 0 && sent.every((s) => s.path === "/message/sendText"), "teste desligado: volta ao menu numerado");

  console.log("✓ evolution webhook: 401 sem token, instância alheia ignorada, humano pausa, duplicada/fromMe/grupo ignorados, botão só no teste, reserva numerada, atendente, reversão");
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
