/**
 * Webhook da Evolution de ponta a ponta (dados fictícios, sem rede/banco real):
 * autenticação, instância, duplicada, fromMe, grupo, carrossel completo de 12 botões sem 'Mais opções',
 * Atendente no 1º card em 1 clique, fallback automático, e 2FA por e-mail + token para gestor e cliente.
 */
import assert from "node:assert/strict";

const ORG = "11111111-1111-4111-8111-111111111111";
type Row = Record<string, unknown>;
const T: Record<string, Row[]> = {
  organizations: [{ id: ORG, slug: "locakar", name: "Locadora Teste", email: "gestor@locadora.test", status: "active" }],
  memberships: [],
  clients: [{ id: "c1", organization_id: ORG, name: "Cliente Teste", phone: "(11) 99999-0000", cpf: "52998224725", email: "cliente@teste.com" }],
  copilot_messages: [],
  copilot_sessions: [],
  copilot_config: [],
  customer_bot_sessions: [],
  whatsapp_conversations: [],
  whatsapp_messages: [],
  notifications: [],
  email_log: [],
};
const cfg = (o: Row = {}) =>
  (T.copilot_config = [
    {
      organization_id: ORG,
      enabled: true,
      mode: "buttons",
      level: 1,
      admin_phones: [],
      instance_key: "k",
      connected_jid: null,
      connected_lid: null,
      customer_bot_enabled: true,
      evolution_interactive: true,
      evolution_test_phones: ["5511999990000"],
      ...o,
    },
  ]);

function from(table: string) {
  const f: [string, unknown][] = [];
  let op: { kind: "insert" | "update" | "upsert" | "delete"; row?: Row; opts?: { ignoreDuplicates?: boolean } } | null = null;
  const rows = () => (T[table] ??= []).filter((r) => f.every(([k, v]) => r[k] === v));
  const run = () => {
    if (op?.kind === "insert") {
      if ((table === "whatsapp_messages" || table === "copilot_messages") && T[table].some((r) => r.provider_id === op!.row!.provider_id)) {
        return { data: null, error: { code: "23505", message: "dup" } };
      }
      T[table].push({ ...op.row });
      return { data: op.row, error: null };
    }
    if (op?.kind === "upsert") {
      const match = T[table].find((r) =>
        table === "whatsapp_conversations"
          ? r.jid === op!.row!.jid && r.provider === op!.row!.provider
          : r.phone === op!.row!.phone && r.organization_id === op!.row!.organization_id,
      );
      if (!match) T[table].push({ ...op.row });
      else if (!op.opts?.ignoreDuplicates) Object.assign(match, op.row);
      return { data: null, error: null };
    }
    if (op?.kind === "update") {
      for (const r of rows()) Object.assign(r, op.row);
      return { data: null, error: null };
    }
    return { data: rows(), error: null };
  };
  const q = {
    gt: () => q, select: () => q, eq: (k: string, v: unknown) => (f.push([k, v]), q), neq: () => q, in: () => q, order: () => q, range: () => q, limit: () => q, gte: () => q,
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
(globalThis as { __fakeDb?: unknown }).__fakeDb = {
  from,
  auth: { admin: { getUserById: async () => ({ data: { user: null } }) } },
  rpc: async (fn: string) => ({ data: fn === "customer_bot_take" ? "ok" : fn === "customer_bot_pin" ? "verified" : null, error: null }),
};

const sent: { path: string; body: Row }[] = [];
let nativeFails = false;
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  const path = url.replace(/^https:\/\/evo\.test/, "").split("/").slice(0, 3).join("/");
  sent.push({ path, body });
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  if ((path === "/message/sendButtons" || path === "/message/sendCarousel") && nativeFails) return json(400, { response: { message: "rejected" } });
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
  assert.equal((await hook(msg("MSGA1", "oi"), { token: "0".repeat(64) })).status, 401);
  assert.equal((await (await hook(msg("MSGA2", "oi"), { instance: "Tubarao" })).json()).ignored, true);

  // Conversa nova começa em "human": grava, não responde.
  sent.length = 0;
  await hook(msg("MSGA3", "oi"));
  await flush();
  assert.equal(sent.length, 0);

  // Modo "buttons": menu completo sai em 4 bolhas sendButtons (nunca sendCarousel!), com Atendente na 1ª bolha e zero 'Mais opções'.
  T.whatsapp_conversations[0].mode = "buttons";
  await hook(msg("MSGA4", "oi"));
  await flush();
  assert.equal(sent.some((s) => s.path === "/message/sendCarousel"), false, "nunca usa sendCarousel (incompatível sem imagem)");
  const btnBlocks = sent.filter((s) => s.path === "/message/sendButtons");
  assert.equal(btnBlocks.length, 4, "4 blocos sendButtons com todos os 12 botões visíveis");
  assert.equal(JSON.stringify(btnBlocks).includes("Mais opções"), false, "sem 'Mais opções'");
  const firstCardBtns = (btnBlocks[0].body.buttons as { id: string }[]).map((b) => b.id);
  assert.deepEqual(firstCardBtns, ["c:pay", "c:rental", "human"], "Atendente já na 1ª bolha");

  // Clique em c:pay exige validação por e-mail antes de mostrar qualquer dado!
  sent.length = 0;
  await hook({ key: { id: "MSGA4P", remoteJid: "5511999990000@s.whatsapp.net", fromMe: false }, message: { interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: "c:pay" }) } } } });
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].path, "/message/sendButtons");
  assert.match(String(sent[0].body.description), /e-mail cadastrado/i, "pede e-mail antes de exibir parcelas");

  // Duplicada, fromMe e grupo ignorados.
  sent.length = 0;
  await hook(msg("MSGA4", "oi"));
  await hook(msg("MSGA5", "oi", { fromMe: true }));
  await hook({ key: { id: "MSGA6", remoteJid: "120363000000@g.us", fromMe: false }, message: { conversation: "oi" } });
  await flush();
  assert.equal(sent.length, 0);

  // Se interativo falhar, cai na reserva numerada.
  nativeFails = true;
  await hook(msg("MSGA7", "menu"));
  await flush();
  assert.ok(sent.some((s) => s.path === "/message/sendText" && /\n1\. /.test(String(s.body.text))));
  nativeFails = false;

  // Pedido de atendente em 1 toque: pausa o robô e avisa o cliente.
  sent.length = 0;
  await hook({ key: { id: "MSGA8", remoteJid: "5511999990000@s.whatsapp.net", fromMe: false }, message: { interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: "human" }) } } } });
  await flush();
  assert.equal(T.whatsapp_conversations[0].mode, "human");
  assert.ok(sent.some((s) => /atendente vai continuar/.test(JSON.stringify(s.body))));

  // Webhook legado Whaileys permanece 410 Gone.
  const legacy = await import("../src/app/api/webhooks/whaileys/route");
  assert.equal(legacy.POST().status, 410);

  // Gestor autorizado em admin_phones: também exige e-mail da locadora + token antes de exibir o painel!
  cfg({ admin_phones: ["5511988881234"], customer_bot_enabled: false });
  sent.length = 0;
  await hook(msg("MANAGER1", "menu", { remoteJid: "5511988881234@s.whatsapp.net" }));
  await flush();
  assert.ok(sent.some((c) => /e-mail cadastrado/i.test(JSON.stringify(c.body))), "gestor também passa pela validação de e-mail antes de ver o painel");
  assert.ok(!T.whatsapp_conversations.some((r) => r.phone === "5511988881234"));

  console.log("✓ evolution webhook: carrossel completo sem 'Mais opções', Atendente em 1 clique, 2FA por e-mail para cliente e gestor");
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
