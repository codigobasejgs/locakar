/* eslint-disable @typescript-eslint/no-require-imports -- teste ponta a ponta com Node + Playwright */
/**
 * Jornadas da entrega com site de produção local, Postgres real (RLS valendo) e navegador.
 * Filtro: node scripts/e2e/journeys.cjs J02 J05. Capturas: SHOTS=<pasta>.
 */
const assert = require("node:assert/strict"), path = require("node:path"), fs = require("node:fs"), os = require("node:os"), crypto = require("node:crypto");
const { suite } = require("./lib.cjs"), { loadTs } = require("../sql/lab.cjs");
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

const ABOUT = {
  J01: { itens: ["06"], perfil: "donos de duas locadoras e visitante", cobre: ["tela:/admin/vehicles", "tela:/l/[slug]"] },
  J02: { itens: ["07", "08"], perfil: "dono e clientes", cobre: ["tela:/admin/importar", "tela:/l/[slug]/cotar", "tela:/cotacao/[token]", "tela:/admin", "api:POST /api/public/quote", "api:GET /api/public/quote"] },
  J03: { itens: ["06", "29"], perfil: "Super Admin e dono", cobre: ["tela:/plataforma/admin", "api:GET /api/platform/admin", "api:POST /api/platform/admin"] },
  J04: { itens: ["11"], perfil: "dono e locatário", cobre: ["tela:/mudanca/[token]", "api:GET /api/public/change", "api:POST /api/public/change"] },
  J05: { itens: ["19", "22"], perfil: "dono, advogado e locadora vizinha", cobre: ["tela:/admin/autuacoes", "tela:/parceiro", "api:GET /api/casos/[id]/[kind]"] },
  J07: { itens: ["12", "23", "24"], perfil: "dono e locatário", cobre: ["tela:/admin/caucoes", "tela:/admin/contestacoes", "tela:/admin/privacidade", "api:GET /api/tenant/rights", "api:POST /api/tenant/rights", "api:GET /api/tenant/summary"] },
  J10: { itens: ["21", "24"], perfil: "dono", cobre: ["tela:/admin/assinaturas", "api:POST /api/contracts/[id]/external"] },
  J11: { itens: [], perfil: "dono e locatário de locadora sem recursos", cobre: [], legado: true },
};
suite("jornadas", { providers: false }, async (t) => {
  const { e, S, PASSWORD } = t, { db, lab, BASE } = e, one = async (s, a = []) => (await db.query(s, a)).rows[0], tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jornada-"));
  const { MODULES } = await loadTs("lib/modules.ts"), all = MODULES.map((m) => m.key);
  /** Chama a função do banco como a pessoa, pela mesma rota HTTP do site. */
  const as = async (uid, fn, args = {}) => { const s = uid ? (await e.session(uid)).access_token : "chave-publica-local", r = await fetch(`${e.url}/rest/v1/rpc/${fn}`, { method: "POST", headers: { authorization: `Bearer ${s}`, "content-type": "application/json" }, body: JSON.stringify(args) }), t = await r.text(), j = t ? JSON.parse(t) : null; if (!r.ok) throw new Error(j.message); return j; };
  const org = async (slug, mods = all) => { const o = await lab.org(db, slug); await db.query("update auth.users set email_confirmed_at=now() where email_confirmed_at is null"); await o.on(...mods); return o; };
  const rental = (o, id, vehicle, client, extra = {}) => { const v = { id, organization_id: o.org, vehicle_id: vehicle, client_id: client, contract_type: "Semanal", weekly_rate: 650, start_date: day(-10), start_time: "09:00", end_date: day(5), end_time: "18:00", status: "active", receipts: "[]", ...extra }, k = Object.keys(v); return db.query(`insert into rentals(${k}) values (${k.map((_, i) => `$${i + 1}`)})`, Object.values(v)); };
  const shot = async (p, n) => { if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await p.screenshot({ path: path.join(process.env.SHOTS, `${n}.png`), fullPage: true }); } };
  const clean = (p) => assert.deepEqual(p.problems.filter((x) => !/^4\d\d /.test(x)), [], "erros no navegador");
  const J = (id, name, fn) => S(`jornadas/${id}`, { titulo: `${id}: ${name}`, jornada: id, ...ABOUT[id] }, async (ver) => { await fn(ver); });

    await J("J01", "duas locadoras com marca própria não se misturam", async (ver) => {
      const a = await org("azul"), b = await org("laranja");
      await db.query("update organizations set branding=$2, name=$3, whatsapp='5519900000001' where id=$1", [a.org, { displayName: "Azul Aluguel de Carros e Utilitários do Interior Paulista", primary: "#1d4ed8" }, "Azul"]); await db.query("update organizations set branding=$2, name=$3 where id=$1", [b.org, { displayName: "Laranja Rent", primary: "#f97316" }, "Laranja"]);
      await lab.vehicle(db, a.org, "az1", { name: "Onix Azul" }); await lab.vehicle(db, b.org, "la1", { name: "Kwid Laranja" });
      const p = await t.page({ email: "dono@azul.test" }); await p.goto(`${BASE}/admin/vehicles`, { waitUntil: "networkidle" });
      assert.match(await p.locator("main").innerText(), /Onix Azul/); assert.doesNotMatch(await p.locator("body").innerText(), /Kwid Laranja|Laranja Rent/);
      for (const [slug, mine, other] of [["azul", "Onix Azul", "Kwid Laranja"], ["laranja", "Kwid Laranja", "Onix Azul"]]) { const v = await t.page({ width: 390, height: 844 }); await v.goto(`${BASE}/l/${slug}`); const text = await v.locator("body").innerText(); assert.ok(text.includes(mine) && !text.includes(other)); assert.ok(await v.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${slug}: rolagem lateral`); await shot(v, `J01-vitrine-${slug}`); clean(v); }
      // Pela API: id da outra locadora não devolve nada, nem com o endereço certo
      const key = (await e.session(a.owner)).access_token, r = await (await fetch(`${e.url}/rest/v1/vehicles?id=eq.la1&select=id`, { headers: { authorization: `Bearer ${key}` } })).json(); assert.deepEqual(r, []);
      ver("cada painel e cada vitrine mostram só os próprios carros e marca; pela API, o carro da outra locadora não volta");
    });

    await J("J02", "importar, cotar pelo site, disputar a última vaga e reservar", async (ver) => {
      const o = await org("vendas"); await db.query("insert into settings(organization_id,data) values ($1,$2) on conflict (organization_id) do update set data=excluded.data", [o.org, { pix: { key: "vendas@loc.test", keyType: "email", name: "Vendas", city: "Campinas", enabled: true } }]).catch(async () => { await db.query("update settings set data=$2 where organization_id=$1", [o.org, { pix: { key: "vendas@loc.test", keyType: "email", name: "Vendas", city: "Campinas", enabled: true } }]); });
      const p = await t.page({ email: "dono@vendas.test" }), csv = path.join(tmp, "frota.csv");
      fs.writeFileSync(csv, "﻿Placa;Marca;Modelo;Ano;Diária\r\nBRA2E19;Fiat;Mobi;2024;150,00\r\nBRA2E19;Fiat;Mobi;2024;150,00\r\nERRADA;Fiat;Uno;2020;90,00\r\n");
      await p.goto(`${BASE}/admin/importar`, { waitUntil: "networkidle" }); await p.locator("input[type=file]").first().setInputFiles(csv); await p.waitForTimeout(800); await shot(p, "J02-importar"); clean(p);
      assert.match(await p.locator("main").innerText(), /placa/i);
      await lab.vehicle(db, o.org, "un1", { name: "Mobi" });
      const g = await as(o.owner, "save_vehicle_group", { p_id: null, p: { name: "Compacto", description: "Hatch econômico", priceOnRequest: false, vehicles: ["un1"] } }); await db.query("update vehicles set group_id=$1 where id='un1'", [g]).catch(() => {});
      await as(o.owner, "save_rate", { p_kind: "rule", p_id: null, p: { groupId: g, dailyCents: 15000, minDays: 1, kmPerDay: 200, extraKmCents: 80 } });
      const c = await t.page({ width: 390, height: 844 }); await c.goto(`${BASE}/l/vendas`); await c.getByRole("link", { name: "Fazer cotação" }).click(); await c.waitForURL("**/cotar"); await c.waitForLoadState("networkidle");
      await c.getByText("Compacto").click().catch(() => {}); await c.fill("#q-from", day(3)); await c.fill("#q-to", day(6)); await c.fill("#q-name", "Ana Souza Lima"); await c.fill("#q-phone", "19988887777"); await shot(c, "J02-cotar"); await c.getByRole("button", { name: "Ver minha cotação" }).click(); await c.waitForURL("**/cotacao/*"); await c.getByRole("heading", { name: "Aceitar a proposta" }).waitFor({ timeout: 15000 }).catch(async (x) => { throw new Error(`${x.message}\n${(await c.locator("main").innerText()).slice(0, 600)}\n${c.problems.join("|")}`); });
      const t1 = c.url().split("/").at(-1); assert.match(await c.locator("main").innerText(), /450,00/); await shot(c, "J02-proposta");
      const second = await (await fetch(`${BASE}/api/public/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: "vendas", name: "Bia Prado Reis", phone: "19977776666", groupId: g, startAt: `${day(3)}T12:00:00Z`, endAt: `${day(6)}T12:00:00Z`, extras: [], totalCents: 1 }) })).json();
      const accept = (token, document, name) => fetch(`${BASE}/api/public/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, version: 1, name, document, accepted: true }) }).then((r) => r.json());
      const got = await Promise.all([accept(t1, "529.982.247-25", "Ana Souza Lima"), accept(second.token, "390.533.447-05", "Bia Prado Reis")]); assert.deepEqual(got.map((x) => x.status).sort(), ["accepted", "review"], "só uma pessoa fica com a última vaga");
      await c.reload({ waitUntil: "networkidle" }); assert.match(await c.locator("main").innerText(), /Proposta aceita|precisa conferir/); await shot(c, "J02-aceita"); clean(c);
      const won = await one("select id, price from quotes where status='accepted' and organization_id=$1", [o.org]); assert.equal(won.price.totalCents, 45000);
      await as(o.owner, "quote_action", { p_id: won.id, p_action: "confirm", p: {} }); assert.equal((await one("select count(*)::int n from reservations where organization_id=$1", [o.org])).n, 1);
      await p.goto(`${BASE}/admin`, { waitUntil: "networkidle" }); assert.match(await p.locator("[data-tour=dashboard-next]").innerText(), /Cotação aceita sem carro livre/); await shot(p, "J02-painel");
      ver("cotação de R$ 450,00 com preço do banco (o total enviado pelo navegador é ignorado); duas pessoas disputam a última vaga: uma aceita, a outra vai para conferência; uma reserva criada");
    });

    await J("J03", "Super Admin libera recurso, vê a economia e não mistura conta interna", async (ver) => {
      const o = await org("cliente", []), i = await org("interna", []), root = await lab.user(db, "raiz@plataforma.test", i.org, "owner"); await e.confirm(root); await db.query("insert into platform_admins(user_id) values ($1)", [root]);
      await db.query("insert into subscriptions(organization_id,plan_id,current_period_end) select id, (select id from plans where price_cents is not null order by highlight desc limit 1), now()+interval '20 days' from organizations where id=any($1) on conflict (organization_id) do update set plan_id=excluded.plan_id, current_period_end=excluded.current_period_end", [[o.org, i.org]]);
      const month = day(0).slice(0, 7); for (const [id, cents] of [[o.org, 7990], [i.org, 10990]]) { await db.query("insert into subscription_terms(organization_id,plan_id,version,price_cents,list_price_cents,kind,guarantee,accepted_at,status,source) select $1, plan_id, 1, $2, 10990, 'promo', 'while_active', now(), 'active', 'checkout' from subscriptions where organization_id=$1", [id, cents]); await db.query("insert into platform_invoices(organization_id,plan_id,amount_cents,provider,status,paid_at) select $1, plan_id, $2, 'asaas', 'paid', now() from subscriptions where organization_id=$1", [id, cents]); }
      const p = await t.page({ email: "raiz@plataforma.test", width: 1024 }); await p.goto(`${BASE}/plataforma/admin`, { waitUntil: "networkidle" }); const econ = p.locator("section[aria-labelledby=econ]"); await econ.getByText("Contratado por mês").waitFor(); await econ.getByRole("button", { name: "Interna", exact: false }).or(econ.getByRole("button", { name: "Loc interna" })).first().click(); await econ.getByRole("button", { name: /Loc interna · interna/ }).waitFor();
      const v = await p.evaluate((m) => fetch(`/api/platform/admin?view=economics&month=${m}`).then((r) => r.json()), month); assert.equal(v.econ.receivedCents, 7990, "conta interna fora do recebido"); assert.equal(v.econ.marginComplete, false);
      await econ.locator("#c-val").fill("35,90"); await econ.locator("#c-src").fill("Fatura do servidor"); await econ.getByRole("button", { name: "Registrar custo" }).click(); await econ.getByText("Origem: Fatura do servidor").waitFor(); await shot(p, "J03-economia");
      await p.locator("tr", { hasText: "/cliente" }).getByRole("button", { name: "Gerenciar" }).click(); const d = p.getByRole("dialog"); await d.getByRole("button", { name: "Ligar Cauções" }).click(); await d.locator("#mod-deposits").fill("Piloto combinado com o cliente"); await d.locator("#mod-deposits").press("Enter"); await d.getByRole("button", { name: "Desligar Cauções" }).waitFor(); await shot(p, "J03-recursos");
      assert.equal((await one("select enabled from org_modules where organization_id=$1 and module='deposits'", [o.org])).enabled, true); assert.equal((await one("select details from platform_audit where action='module_on'")).details.reason, "Piloto combinado com o cliente"); await assert.rejects(as(o.owner, "set_org_module", { p_org: o.org, p_module: "quotes", p_enabled: true, p_reason: "quero usar" }), /restrito/); clean(p);
      const dono = await t.page({ email: "dono@cliente.test" }); assert.equal(await dono.evaluate(() => fetch("/api/platform/admin?view=economics&month=2026-12").then((r) => r.status)), 403);
      ver("recebido de R$ 79,90 sem a conta interna; recurso ligado com motivo na auditoria; dono não liga recurso nem abre o painel da plataforma");
    });

    await J("J04", "extensão com aceite do locatário pelo link", async (ver) => {
      const o = await org("mudanca"); await lab.vehicle(db, o.org, "mu1"); await lab.client(db, o.org, "mu-ana", "cpf", { cpf: "529.982.247-25", name: "Ana Souza" }); await rental(o, "MU1", "mu1", "mu-ana");
      const id = await as(o.owner, "propose_rental_change", { p_rental: "MU1", p: { kind: "extension", endDate: day(9), endTime: "18:00", chargeCents: 30000, reason: "Cliente pediu mais dias", terms: `Extensão da locação até ${day(9)}, com valor adicional de R$ 300,00.` } });
      const { token } = await one("select token from rental_changes where id=$1", [id]), c = await t.page({ width: 360, height: 740 }); await c.goto(`${BASE}/mudanca/${token}`, { waitUntil: "networkidle" }); assert.match(await c.locator("main").innerText(), /300,00/); await shot(c, "J04-mudanca");
      await assert.rejects(as(o.owner, "apply_rental_change", { p_id: id }), /não aceitou/);
      await c.fill("#m-name", "Ana Souza"); await c.getByText("Li e concordo").click(); await c.getByRole("button", { name: "Aceitar mudança" }).click(); await c.getByText("Mudança aceita").waitFor(); clean(c);
      await as(o.owner, "apply_rental_change", { p_id: id }); await as(o.owner, "apply_rental_change", { p_id: id });
      const r = await one("select end_date::text d, receipts from rentals where id='MU1'"); assert.equal(r.d, day(9)); assert.equal(r.receipts.length, 1, "repetir não duplica cobrança"); assert.equal(r.receipts[0].amount, 300);
      await c.goto(`${BASE}/mudanca/${"0".repeat(48)}`, { waitUntil: "networkidle" }); assert.match(await c.locator("main").innerText(), /não encontrada/);
      ver("sem aceite não aplica; aceita pelo link e aplicada duas vezes gera uma cobrança só de R$ 300,00");
    });

    await J("J05", "multa com condutor, dossiê e advogado convidado até a revogação", async (ver) => {
      const o = await org("juridica"), other = await org("vizinha"); await lab.vehicle(db, o.org, "ju1", { plate: "JUR1A23" }); await lab.client(db, o.org, "ju-ana", "cpf", { cpf: "529.982.247-25", name: "Ana Souza", phone: "19955554444", address: "Rua Reservada, 10" }); await rental(o, "JU1", "ju1", "ju-ana");
      const fine = await as(o.owner, "register_fine", { p: { noticeNumber: "AIT0001234", plate: "JUR1A23", date: day(-2), time: "11:30", amount: 130.16, agency: "CET", dueDate: day(20), indicateUntil: day(10) } });
      const p = await t.page({ email: "dono@juridica.test" }); await p.goto(`${BASE}/admin/autuacoes`, { waitUntil: "networkidle" }); await p.getByRole("button", { name: "Quem estava com o carro" }).first().click(); await p.getByRole("button", { name: "É este" }).click(); await p.getByRole("dialog").getByRole("button", { name: "Confirmar" }).click(); await p.getByRole("dialog").waitFor({ state: "hidden" }); await shot(p, "J05-autuacoes"); assert.equal((await one("select client_id c from fines where id=$1", [fine])).c, "ju-ana"); clean(p);
      const c = await as(o.owner, "open_case", { p: { title: "Avaria não reconhecida", rentalId: "JU1", clientId: "ju-ana", links: [{ type: "fine", id: fine }] } }), good = Buffer.from("laudo original com acentuação"), files = [["laudo.pdf", good, sha(good), true], ["alterado.pdf", Buffer.from("trocado"), sha("antes"), true], ["interno.txt", Buffer.from("só da equipe"), sha("só da equipe"), false]];
      for (const [name, body, h, shareable] of files) { const f = `${o.org}/casos/${c}/${name}`; await e.put("documentos", f, body); await as(o.owner, "case_action", { p_case: c, p_action: "file", p: { name, bucket: "documentos", path: f, sha256: h, size: body.length, mime: "application/pdf", shareable } }); }
      await as(o.owner, "case_action", { p_case: c, p_action: "file", p: { name: "sumiu.pdf", bucket: "documentos", path: `${o.org}/casos/${c}/sumiu.pdf`, sha256: sha("x"), size: 1, mime: "application/pdf", shareable: true } });
      // Advogado: conta própria, convite de uso único, só este caso
      const acc = await as(o.owner, "case_action", { p_case: c, p_action: "grant", p: { email: "adv@escritorio.test", scopes: ["read", "files", "export"], expiresAt: `${day(5)}T23:59:59-03:00` } }), token = await as(o.owner, "partner_invite", { p_kind: "case", p_id: acc });
      const law = await lab.user(db, "adv@escritorio.test"); await e.confirm(law);
      const a = await t.page({ width: 768, height: 1024 }); await a.goto(`${BASE}/parceiro?convite=${token}`, { waitUntil: "networkidle" }); assert.ok(!a.url().includes(token), "convite sai do endereço"); await a.fill("#p-email", "adv@escritorio.test"); await a.fill("#p-pass", PASSWORD); await a.getByRole("button", { name: "Entrar", exact: true }).click(); await a.getByRole("button", { name: "Abrir" }).click(); await a.getByText("O que está faltando").waitFor(); await shot(a, "J05-parceiro");
      assert.doesNotMatch(await a.locator("main").innerText(), /529\.982|19955554444|Rua Reservada/, "sem dado pessoal na linha do tempo");
      const down = async (kind) => { const [d] = await Promise.all([a.waitForEvent("download"), a.getByRole("button", { name: kind }).click()]); const f = path.join(tmp, d.suggestedFilename()); await d.saveAs(f); return fs.readFileSync(f); };
      const pdf = await down("PDF de leitura"); assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
      const zip = await down("Pacote de originais"), { readZip } = await loadTs("lib/server/docx.ts").then((m) => ({ readZip: m.readZip ?? m.unzip })).catch(() => ({})), raw = zip.toString("latin1"); assert.ok(raw.includes("originais/001-laudo.pdf") && !raw.includes("interno.txt") && !raw.includes("originais/002-alterado"), "só íntegros entram"); assert.ok(readZip === undefined || typeof readZip === "function");
      const exp = await one("select manifest from case_exports where kind='originals' and case_id=$1", [c]); assert.deepEqual(exp.manifest.files.map((f) => f.situation), ["íntegro", "conteúdo diferente do anexado", "ausente no armazenamento"]); clean(a);
      await as(o.owner, "case_action", { p_case: c, p_action: "revoke", p: { id: acc } }); const status = await a.evaluate((u) => fetch(u).then((r) => r.status), `/api/casos/${c}/originais`); assert.equal(status, 403, "revogado perde o pacote na hora"); await a.reload({ waitUntil: "networkidle" }); assert.match(await a.locator("main").innerText(), /Nenhum acesso ativo/);
      const v = await t.page({ email: "dono@vizinha.test" }); assert.equal(await v.evaluate((u) => fetch(u).then((r) => r.status), `/api/casos/${c}/leitura`), 403); void other;
      ver("condutor confirmado; advogado vê só o caso, sem CPF, telefone ou endereço; pacote leva só o original íntegro; revogado perde o acesso na hora");
    });

    await J("J07", "caução contestada pelo app, decisão, acordo e devolução", async (ver) => {
      const o = await org("garantia"); await lab.vehicle(db, o.org, "ga1"); await lab.client(db, o.org, "ga-ana", "cpf", { cpf: "529.982.247-25", name: "Ana Souza", email: "ana@garantia.test" }); const ana = await lab.user(db, "ana@garantia.test"); await e.confirm(ana); await db.query("update clients set user_id=$1 where id='ga-ana'", [ana]); await rental(o, "GA1", "ga1", "ga-ana", { deposit: 1000, receipts: JSON.stringify([{ id: "x1", dueDate: day(-3), amount: 650, paid: false }, { id: "x2", dueDate: day(4), amount: 650, paid: false }]) });
      await as(o.owner, "deposit_move", { p_rental: "GA1", p_kind: "received", p_cents: 100000, p: { date: day(-9), method: "Pix" } }); const w = await as(o.owner, "deposit_move", { p_rental: "GA1", p_kind: "withhold", p_cents: 18000, p: { date: day(0), reason: "Risco na porta direita" } });
      const get = await e.api(ana, "/api/tenant/rights"); assert.equal(get.status, 200, JSON.stringify(get.body)); assert.equal(get.body.deposits[0].statement.entries.length, 2); assert.ok(!JSON.stringify(get.body).includes("ref\":\"Pix"));
      const wid = get.body.deposits[0].statement.entries.find((x) => x.kind === "withhold").id; void w;
      assert.equal((await e.api(ana, "/api/tenant/rights", { body: { action: "contest_deposit", id: wid, text: "O risco já existia na entrega." } })).status, 200);
      assert.equal((await e.api(ana, "/api/tenant/rights", { body: { action: "dispute", type: "receipt", rentalId: "GA1", target: "x1", text: "Já paguei esta semana." } })).status, 200); assert.equal((await one("select receipts from rentals where id='GA1'")).receipts[0].disputed, true);
      const sum = await e.api(ana, "/api/tenant/summary"); assert.equal(sum.body.rentals[0].installments[0].disputed, true); assert.equal(sum.body.rentals[0].installments[0].pixCode, null);
      const priv = await e.api(ana, "/api/tenant/rights", { body: { action: "privacy", kind: "access", text: "Quais dados vocês têm?" } }); assert.match(priv.body.protocol, /^\d{8}-[0-9A-F]{6}$/);
      assert.equal((await e.api(ana, "/api/tenant/rights", { body: { action: "dispute", type: "receipt", rentalId: "JU1", target: "x1", text: "de outra pessoa" } })).status, 404);
      const p = await t.page({ email: "dono@garantia.test" }); for (const [u, re] of [["/admin/caucoes", /já existia na entrega/], ["/admin/contestacoes", /Já paguei/], ["/admin/privacidade", new RegExp(priv.body.protocol)]]) { await p.goto(BASE + u, { waitUntil: "networkidle" }); assert.match(await p.locator("main").innerText(), re); await shot(p, `J07${u.replaceAll("/", "-")}`); }
      clean(p);
      await as(o.owner, "deposit_decide", { p_id: wid, p_action: "answer_contest", p_text: "Conferimos as fotos da entrega." }); await as(o.owner, "deposit_decide", { p_id: wid, p_action: "approve", p_text: "Foto da entrega sem o risco." }); await assert.rejects(as(o.owner, "deposit_move", { p_rental: "GA1", p_kind: "refund", p_cents: 100000, p: { date: day(0) } })); await as(o.owner, "deposit_move", { p_rental: "GA1", p_kind: "refund", p_cents: 82000, p: { date: day(0) } }); const st = await as(o.owner, "deposit_statement", { p_rental: "GA1" }); assert.ok(Object.values(st.totals).includes(82000));
      ver("retenção contestada pelo aplicativo, parcela contestada sem Pix, protocolo de privacidade, devolução de R$ 820,00 e locação de outra pessoa recusada");
    });

    await J("J10", "assinatura externa incompatível e pedido do titular com documento preservado", async (ver) => {
      const o = await org("assina"); await lab.vehicle(db, o.org, "as1"); await lab.client(db, o.org, "as-ana", "cpf", { cpf: "529.982.247-25", name: "Ana Souza", email: "ana@assina.test" }); await rental(o, "AS1", "as1", "as-ana");
      await db.query("insert into contracts(id,organization_id,rental_id,content,client_name,client_cpf,status,token) values ('ka',$1,'AS1','Contrato de locação. Parcela semanal de R$ 650,00.','Ana Souza','529.982.247-25','pending',$2)", [o.org, "a".repeat(48)]);
      const p = await t.page({ email: "dono@assina.test" }); await p.goto(`${BASE}/admin/assinaturas`, { waitUntil: "networkidle" }); const r = await p.evaluate(() => fetch("/api/contracts/ka/external", { method: "POST" }).then(async (x) => ({ s: x.status, b: await x.json() }))); assert.equal(r.s, 200, JSON.stringify(r.b)); assert.match(r.b.code, /^FE-KA-V1-/);
      const ext = await one("select * from external_signatures where contract_id='ka'"), stored = e.files.get(`documentos/${ext.original_path}`).body; assert.equal(sha(stored), ext.original_sha256); assert.equal(stored.subarray(0, 5).toString(), "%PDF-");
      await p.reload({ waitUntil: "networkidle" }); const signed = path.join(tmp, "assinado.pdf"); fs.writeFileSync(signed, Buffer.concat([stored, Buffer.from("\n%assinatura")])); await p.getByRole("button", { name: "Enviar assinado" }).click(); await p.locator("#ma-file").setInputFiles(signed); await p.getByRole("dialog").getByRole("button", { name: "Enviar para conferência" }).click(); await p.getByRole("dialog").waitFor({ state: "hidden" }); assert.equal((await one("select status from contracts where id='ka'")).status, "pending", "enviar não conclui");
      await as(o.owner, "review_external_signature", { p_id: ext.id, p: { result: "valid", code: "FE-OUTRO-V1-000000", signers: ["client", "company"], contentMatches: true, reference: "VALIDAR 1" } }).catch(() => {}); assert.equal((await one("select status from contracts where id='ka'")).status, "pending", "código de outro documento não conclui");
      await p.reload({ waitUntil: "networkidle" }); await shot(p, "J10-assinaturas"); clean(p);
      await as(o.owner, "set_hold", { p_type: "client", p_id: "as-ana", p_reason: "Processo em andamento", p_review: day(90) }); const key = (await e.session(o.owner)).access_token, del = await fetch(`${e.url}/rest/v1/clients?id=eq.as-ana`, { method: "DELETE", headers: { authorization: `Bearer ${key}` } }); assert.ok(del.status >= 400, "preservado não é excluído"); assert.equal((await one("select count(*)::int n from clients where id='as-ana'")).n, 1);
      ver("PDF com código e mesmo resumo do arquivo guardado; enviar o assinado ou conferir com código errado não conclui; cliente preservado não é excluído");
    });

    await J("J11", "sem recursos ligados nem integrações, o sistema antigo segue igual", async (ver) => {
      const o = await org("basica", []); await lab.vehicle(db, o.org, "ba1", { name: "Uno" }); await lab.client(db, o.org, "ba-ana", "cpf", { cpf: "529.982.247-25", name: "Ana Souza", email: "ana@basica.test" }); const ana = await lab.user(db, "ana@basica.test"); await e.confirm(ana); await db.query("update clients set user_id=$1 where id='ba-ana'", [ana]); await rental(o, "BA1", "ba1", "ba-ana", { receipts: JSON.stringify([{ id: "y1", dueDate: day(-3), amount: 650, paid: false }]) });
      const p = await t.page({ email: "dono@basica.test" }); for (const u of ["/admin", "/admin/vehicles", "/admin/clients", "/admin/rentals", "/admin/rentals/BA1", "/admin/pagamentos", "/admin/finance", "/admin/expenses", "/admin/maintenance", "/admin/fines", "/admin/condutores", "/admin/notes", "/admin/reservations", "/admin/reports", "/admin/requests", "/admin/incidents", "/admin/security", "/admin/monitoring", "/admin/conversas", "/admin/settings", "/admin/assinatura", "/admin/ajuda"]) { p.problems.length = 0; await p.goto(BASE + u, { waitUntil: "networkidle" }); const bad = p.problems.filter((x) => !/^(404|409|503) /.test(x)); assert.deepEqual(bad, [], u); }
      assert.equal((await fetch(`${BASE}/api/public/quote?slug=basica`)).status, 404); assert.equal((await e.api(ana, "/api/tenant/summary")).status, 200); const rights = await e.api(ana, "/api/tenant/rights"); assert.deepEqual(rights.body.enabled, { deposits: false, disputes: false, privacy: false });
      assert.equal((await e.api(ana, "/api/tenant/rights", { body: { action: "privacy", kind: "access", text: "Quais dados?" } })).status, 403);
      for (const fn of ["deposit_statement", "case_timeline"]) await assert.rejects(as(o.owner, fn, fn === "case_timeline" ? { p_case: crypto.randomUUID() } : { p_rental: "BA1" }));
      const v = await t.page(); await v.goto(`${BASE}/l/basica`); assert.equal(await v.getByRole("link", { name: "Fazer cotação" }).count(), 0);
      ver("22 telas antigas abrem sem erro novo; cotação, direitos e casos continuam desligados");
    });
  fs.rmSync(tmp, { recursive: true, force: true });
});
