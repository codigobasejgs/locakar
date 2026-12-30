/* eslint-disable @typescript-eslint/no-require-imports -- simulador local dos provedores externos */
/**
 * Provedores simulados numa porta local: e-mail (Resend), WhatsApp (Evolution), Asaas, InfinitePay, push do navegador e do celular.
 * Também Mercado Pago, PagBank, Pagar.me, FIPE e Autentique (assinatura): cada um responde no formato da documentação dele.
 *   sim.pay(referência, centavos, forma) → o "cliente pagou" no provedor; sim.sign(documento, posição) → alguém assinou.
 * no-egress.cjs desvia para cá toda chamada HTTP do site. Nada sai da máquina e tudo que "sairia" fica registrado em `calls`.
 *   sim.rule(fn)  → fn(chamada) devolve { status, body, hang } para mudar a resposta; null segue o padrão.
 *   sim.delivered(canal) → entregas que o provedor aceitou, já sem as repetições com a mesma chave de idempotência.
 */
const http = require("node:http"), crypto = require("node:crypto");
const CHANNEL = [[/^api\.resend\.com$/, "email"], [/^evolution\./, "whatsapp"], [/asaas\.com$/, "asaas"], [/infinitepay\.io$/, "infinitepay"], [/^exp\.host$/, "push-celular"], [/^push\./, "push-navegador"], [/selsyn|rastreame/, "rastreador"], [/^brasilapi\./, "fonte-publica"], [/mercadopago\.com$/, "mercadopago"], [/pagseguro\.com$/, "pagbank"], [/pagar\.me$/, "pagarme"], [/^fipe\./, "fipe"], [/autentique\.com\.br$/, "assinatura"], [/^generativelanguage\./, "ia"]];
const FIPE_NOW = () => { const [y, m] = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }).split("-"); return `${["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"][m - 1]} de ${y}`; };
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

async function startProviders() {
  const calls = [], rules = [], idem = new Map(), pays = new Map(), customers = new Map(), settled = new Map(), links = new Map(), papers = new Map();
  let n = 0;
  const next = (p) => `${p}_sim${String(++n).padStart(6, "0")}`;
  /** Pedido pago de um gateway de link, no formato de cada um. `ref` é a referência que o site mandou. */
  const order = (channel, ref) => {
    const p = settled.get(ref); if (!p) return null; const m = p.method;
    if (channel === "mercadopago") return { id: p.id, status: "approved", transaction_amount: p.cents / 100, payment_method_id: m === "pix" ? "pix" : "visa", payment_type_id: m === "pix" ? "bank_transfer" : "credit_card", installments: 1, external_reference: ref };
    if (channel === "pagbank") return { id: `ORDE_${p.id}AAAA`, reference_id: ref, charges: [{ status: "PAID", amount: { value: p.cents }, payment_method: { type: m === "pix" ? "PIX" : "CREDIT_CARD", installments: 1 } }] };
    return { id: `or_${p.id}aaaaaaaa`, code: ref, status: "paid", charges: [{ status: "paid", amount: p.cents, payment_method: m === "pix" ? "pix" : "credit_card" }] };
  };
  const byId = (channel, id) => [...settled.keys()].map((ref) => order(channel, ref)).find((o) => String(o.id) === id);
  const standard = (c) => {
    const { channel, method, path, body } = c;
    if (channel === "email" && path === "/emails") { const k = c.headers["idempotency-key"]; if (k && idem.has(k)) { c.duplicate = true; return { body: { id: idem.get(k) } }; } const id = next("email"); if (k) idem.set(k, id); c.accepted = true; return { body: { id } }; }
    if (channel === "whatsapp") {
      if (/^\/message\/send/.test(path)) { c.accepted = true; return { status: 201, body: { key: { id: next("wa") }, status: "PENDING" } }; }
      if (/connectionState/.test(path)) return { body: { instance: { state: "open" } } };
      if (/fetchInstances/.test(path)) return { body: [{ name: "org", ownerJid: "5519900000000@s.whatsapp.net", profileName: "Simulado" }] };
      return { body: { ok: true } };
    }
    if (channel === "push-celular") { const list = Array.isArray(body) ? body : [body]; c.accepted = true; return { body: { data: list.map(() => ({ status: "ok", id: next("ticket") })) } }; }
    if (channel === "push-navegador") { c.accepted = true; return { status: 201, body: "" }; }
    if (channel === "infinitepay") return path.endsWith("/links") ? { body: { url: `https://checkout.infinitepay.io/simulado/${next("lk")}`, slug: next("slug") } } : { body: settled.has(body?.order_nsu) ? { success: true, paid: true, amount: settled.get(body.order_nsu).cents, paid_amount: settled.get(body.order_nsu).cents, installments: 1, capture_method: "pix" } : { success: true, paid: false } };
    if (channel === "asaas") {
      const p = path.replace(/^\/v3/, ""), id = p.split("/")[2];
      if (p.startsWith("/customers")) { if (method === "POST") { const x = { id: next("cus"), ...body }; customers.set(x.id, x); return { body: x }; } const doc = c.query.get("cpfCnpj"), ref = c.query.get("externalReference"); return { body: { data: [...customers.values()].filter((x) => (doc ? x.cpfCnpj === doc : ref ? x.externalReference === ref : true)) } }; }
      if (p === "/payments" && method === "POST") { const x = { id: next("pay"), status: "PENDING", deleted: false, invoiceUrl: `https://sandbox.asaas.com/i/simulado-${n + 1}`, ...body }; pays.set(x.id, x); return { body: x }; }
      if (p === "/payments") return { body: { data: [...pays.values()].filter((x) => x.externalReference === c.query.get("externalReference")) } };
      if (p.startsWith("/webhooks")) return { body: { id: id ?? next("wh"), ...body } };
      if (p.startsWith("/sandbox/payment/")) { const x = pays.get(p.split("/")[3]); if (x) Object.assign(x, { status: "RECEIVED", paymentDate: new Date().toISOString().slice(0, 10) }); return { body: x ?? {} }; }
      const pay = pays.get(id);
      if (!pay) return { status: 404, body: { errors: [{ code: "not_found", description: "Cobrança não encontrada (simulado)" }] } };
      if (/pixQrCode$/.test(p)) return { body: { encodedImage: PNG, payload: "00020126SIMULADO6304ABCD", expirationDate: "2030-01-01 00:00:00" } };
      if (/identificationField$/.test(p)) return { body: { identificationField: "00190000090123456789012345678901200000000065000", barCode: "00191000000000650000000001234567890123456789" } };
      if (method === "DELETE") { pay.deleted = true; return { body: { deleted: true, id } }; }
      if (method === "PUT") Object.assign(pay, body);
      return { body: pay };
    }
    if (channel === "mercadopago") {
      if (path === "/users/me") return { body: { id: 1, nickname: "SIMULADO" } };
      if (path === "/checkout/preferences") { const id = next("pref"); links.set(id, body); return { status: 201, body: { id, init_point: `https://www.mercadopago.com.br/simulado/${id}`, sandbox_init_point: `https://sandbox.mercadopago.com.br/simulado/${id}` } }; }
      if (path === "/v1/payments/search") { const o = order(channel, c.query.get("external_reference")); return { body: { results: o ? [o] : [] } }; }
      const o = byId(channel, path.split("/").pop()); return o ? { body: o } : { status: 404, body: { message: "not found" } };
    }
    if (channel === "pagbank") {
      if (path === "/checkouts") { const id = next("CHEC"); links.set(id, body); return { status: 201, body: { id, links: [{ rel: "PAY", href: `https://pagamento.sandbox.pagbank.com.br/simulado/${id}` }] } }; }
      if (path.startsWith("/checkouts/")) { const o = order(channel, links.get(path.split("/")[2])?.reference_id); return { body: { orders: o ? [{ id: o.id }] : [] } }; }
      const o = byId(channel, path.split("/").pop()); return o ? { body: o } : { status: 404, body: { error_messages: [{ description: "not found" }] } };
    }
    if (channel === "pagarme") {
      const p = path.replace("/core/v5", "");
      if (p === "/paymentlinks") { const id = next("pl"); links.set(id, body); return { status: 201, body: { id, url: `https://payment-link.pagar.me/${id}` } }; }
      if (p === "/orders") { const o = order(channel, c.query.get("code")); return { body: { data: o ? [o] : [] } }; }
      const o = byId(channel, p.split("/").pop()); return o ? { body: o } : { status: 404, body: { message: "not found" } };
    }
    if (channel === "fipe") {
      const p = path.replace("/api/v2", ""), item = { vehicleType: 1, brand: "Fiat", model: "MOBI LIKE 1.0 Fire Flex 5p.", modelYear: 2024, fuel: "Flex", fuelAcronym: "F", codeFipe: "001461-3" };
      if (p === "/references") return { body: [{ code: "330", month: FIPE_NOW() }] };
      if (/\/history$/.test(p)) return { body: { ...item, priceHistory: [{ price: "R$ 58.100,00", month: "março de 2026", reference: "321" }, { price: "R$ 57.400,00", month: "abril de 2026", reference: "322" }] } };
      if (/\/years\/[\d-]+$/.test(p)) return { body: { ...item, price: "R$ 56.700,00", referenceMonth: FIPE_NOW() } };
      if (/\/years$/.test(p)) return { body: [{ code: "2024-1", name: "2024 Flex" }, { code: "2023-1", name: "2023 Flex" }] };
      if (/\/models$/.test(p)) return { body: [{ code: "9001", name: "MOBI LIKE 1.0 Fire Flex 5p." }, { code: "9002", name: "ARGO 1.0 6V Flex." }] };
      if (/\/brands$/.test(p)) return { body: [{ code: "21", name: "Fiat" }, { code: "59", name: "VW - VolksWagen" }] };
    }
    if (channel === "assinatura") {
      if (method === "GET") return { body: "%PDF-1.7\n% documento assinado (simulado)\n%%EOF\n" };
      const op = body?.query ? body : JSON.parse(c.raw.toString("utf8").match(/name="operations"\r\n\r\n([\s\S]*?)\r\n--/)?.[1] ?? "{}"), v = op.variables ?? {}, gql = op.query ?? "";
      if (/createDocument/.test(gql)) { const id = crypto.randomUUID(); c.accepted = true; papers.set(id, { id, name: v.document.name, deadline_at: null, files: { signed: null }, signatures: v.signers.map((s) => ({ public_id: next("ass"), name: s.name ?? null, email: s.email ?? null, viewed: null, signed: null, rejected: null })) }); return { body: { data: { createDocument: papers.get(id) } } }; }
      if (/createLinkToSignature/.test(gql)) return { body: { data: { createLinkToSignature: { short_link: `https://assina.ae/${v.id}` } } } };
      if (/resendSignatures/.test(gql)) { c.accepted = true; return { body: { data: { resendSignatures: true } } }; }
      if (/updateDocument/.test(gql)) { papers.get(v.id).deadline_at = v.document.deadline_at; return { body: { data: { updateDocument: { id: v.id } } } }; }
      if (/document\(id/.test(gql)) return papers.has(v.id) ? { body: { data: { document: papers.get(v.id) } } } : { body: { errors: [{ message: "document_not_found" }] } };
      if (/\bme\b/.test(gql)) return { body: { data: { me: { name: "Conta simulada", organization: { id: 1 } } } } };
    }
    return null;
  };
  const server = http.createServer((q, s) => {
    const chunks = [];
    q.on("data", (d) => chunks.push(d)).on("end", async () => {
      const u = new URL(q.url, "http://x"), host = String(q.headers["x-sim-host"] ?? "desconhecido"), raw = Buffer.concat(chunks);
      let body = null; try { body = raw.length ? JSON.parse(raw.toString()) : null; } catch { body = `<${raw.length} bytes>`; }
      // Credencial nunca entra no registro: só se havia uma.
      const c = { n: calls.length + 1, at: Date.now(), host, channel: CHANNEL.find(([re]) => re.test(host))?.[1] ?? null, method: q.method, path: u.pathname, query: u.searchParams, body, headers: { "idempotency-key": q.headers["idempotency-key"], credencial: Boolean(q.headers.authorization || q.headers.apikey || q.headers.access_token) } };
      Object.defineProperty(c, "raw", { value: raw });
      calls.push(c);
      let r = null; for (const f of rules) { r = await f(c); if (r) break; }
      if (r?.hang) { c.hung = true; if (r.accepted) c.accepted = true; return; } // sem resposta: o cliente estoura o tempo
      if (r?.accepted) c.accepted = true;
      r ??= standard(c); if (!r) { c.unknown = true; r = { status: 501, body: { message: `simulador sem resposta para ${host}${u.pathname}` } }; }
      c.status = r.status ?? 200;
      s.writeHead(c.status, { "content-type": "application/json" }); s.end(typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}));
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`, calls, pays, customers, links, papers,
    pay(ref, cents, method = "pix") { const id = 900000 + ++n; settled.set(ref, { id, cents, method }); return id; },
    sign(id, i) { const d = papers.get(id); d.signatures[i].signed = { created_at: new Date().toISOString() }; if (d.signatures.every((s) => s.signed)) d.files.signed = `https://api.autentique.com.br/simulado/${id}.pdf`; },
    rule(f) { rules.unshift(f); return () => rules.splice(rules.indexOf(f), 1); },
    delivered: (channel) => calls.filter((c) => c.accepted && (!channel || c.channel === channel)),
    unknown: () => calls.filter((c) => c.unknown).map((c) => `${c.method} ${c.host}${c.path}`),
    clear() { calls.length = 0; },
    async stop() { server.closeAllConnections?.(); await new Promise((ok) => server.close(ok)); },
  };
}
/** Locadora fictícia que tem o rastreador: o cenário cria a locadora com este id. */
const TRACKED_ORG = "00000000-0000-4000-8000-00000000f0a1";
/** Credenciais FICTÍCIAS, criadas na hora, para o site achar que os provedores estão configurados. */
function fakeKeys() {
  const ec = crypto.createECDH("prime256v1"); ec.generateKeys(); const zero = "ficticia";
  return { RESEND_API_KEY: `re_${zero}`, EMAIL_FROM: "Teste <avisos@simulado.test>", EVOLUTION_API_URL: "https://evolution.simulado.test", EVOLUTION_API_KEY: zero, EVOLUTION_WEBHOOK_SECRET: zero.repeat(5), VAPID_PUBLIC_KEY: ec.getPublicKey("base64url"), VAPID_PRIVATE_KEY: ec.getPrivateKey("base64url").padStart(43, "A"), VAPID_SUBJECT: "mailto:teste@simulado.test", PLATFORM_ASAAS_API_KEY: ["$aact", "hmlg", zero, zero, zero].join("_"), PLATFORM_ASAAS_WEBHOOK_TOKEN: zero.repeat(5), SELSYN_API_KEY: zero, SELSYN_ORGANIZATION_ID: TRACKED_ORG, ...Object.fromEntries(["ASAAS", "SIGNATURE", "CONTRACT_AI", "FIPE_CONFIG", "SELSYN"].map((k) => [`${k}_ENCRYPTION_KEY`, Buffer.alloc(32, 9).toString("base64")])) };
}
/** Desvia fetch e https deste processo para o simulador (também usado pelo --require do site). */
function redirect(sim) {
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/, real = globalThis.fetch, https = require("node:https");
  globalThis.fetch = async (input, init) => {
    const req = typeof input === "object" && "url" in input ? input : null, u = new URL(req ? req.url : String(input));
    if (!/^https?:$/.test(u.protocol) || local.test(u.host)) return real(input, init);
    const headers = new Headers(init?.headers ?? req?.headers); headers.set("x-sim-host", u.host);
    const body = init?.body ?? (req && !["GET", "HEAD"].includes(req.method) ? await req.arrayBuffer() : undefined);
    return real(`${sim}${u.pathname}${u.search}`, { method: init?.method ?? req?.method ?? "GET", headers, body, signal: init?.signal ?? req?.signal, redirect: "manual", cache: "no-store" });
  };
  const target = new URL(sim);
  https.request = (o, cb) => { const p = typeof o === "string" || o instanceof URL ? Object.fromEntries(["hostname", "pathname", "search"].map((k) => [k, new URL(String(o))[k]])) : o; const host = p.hostname ?? p.host; return http.request({ method: p.method ?? "GET", hostname: target.hostname, port: target.port, path: p.path ?? `${p.pathname}${p.search ?? ""}`, headers: { ...p.headers, "x-sim-host": host }, timeout: p.timeout }, cb); };
  return () => { globalThis.fetch = real; };
}
module.exports = { startProviders, fakeKeys, redirect, TRACKED_ORG };
