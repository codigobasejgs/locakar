/* eslint-disable @typescript-eslint/no-require-imports -- comparação entre versões: NODE_PATH=<lab> node scripts/sql/renewal.cjs */
/**
 * Renovação da mensalidade: versão publicada × publicada com trava × publicada com a proteção isolada × versão nova.
 * Roda o código REAL de cada versão contra Postgres real e provedores simulados, com o relógio antes, no limite e depois de 31/12/2026 (Brasília).
 */
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), { execFileSync } = require("node:child_process"), assert = require("node:assert/strict");
const ROOT = path.resolve(__dirname, "../.."), PUBLISHED = "3439ac4", OLD = "20261222180000_rolling_receipts.sql", TERMS = "20261228100000_subscription_terms.sql", GUARD = "20261229100000_price_guard.sql", PATCH = path.join(ROOT, "docs/entrega-frota-easy/protecao-renovacao/versao-publicada.patch");
const git = (args, opts = {}) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd: ROOT, maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "pipe"], ...opts });
const RealDate = Date, at = (iso) => RealDate.parse(iso);
/** Só o relógio do servidor muda; o do banco segue real. */
const clock = (ms) => { if (ms == null) { globalThis.Date = RealDate; return; } const shift = ms - RealDate.now(); globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + shift); } static now() { return RealDate.now() + shift; } }; };
const LIMIT = at("2026-12-31T23:59:59-03:00"), WHEN = { antes: LIMIT - 5000, limite: LIMIT, depois: LIMIT + 5000, janeiro: at("2027-01-15T12:00:00-03:00") };

(async () => {
  try { git(["cat-file", "-e", `${PUBLISHED}^{commit}`]); } catch { console.log(`• Versão publicada ${PUBLISHED} ausente neste clone: NÃO EXECUTADO`); process.exitCode = 2; return; }
  const { startSupabase, SERVICE, ANON } = require("../e2e/supabase-lab.cjs"), { startProviders, fakeKeys, redirect } = require("../e2e/providers.cjs"), { createJiti } = require("jiti");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "renovacao-")), sim = await startProviders(), undo = redirect(sim.url), table = [];
  const tree = (name, patch) => { const dir = path.join(tmp, name); fs.mkdirSync(dir); execFileSync("tar", ["-x", "-C", dir.replace(/\\/g, "/"), "--force-local"], { input: git(["archive", PUBLISHED, "src"]) }); if (patch) { const f = path.join(tmp, "p.patch"); fs.writeFileSync(f, fs.readFileSync(PATCH, "utf8").replaceAll("\r\n", "\n")); execFileSync("git", ["apply", "--ignore-whitespace", f], { cwd: dir, env: { ...process.env, GIT_DIR: path.join(tmp, "sem-git") } }); } return path.join(dir, "src"); };
  const load = (src, file) => createJiti(path.join(ROOT, "scripts/x.cjs"), { moduleCache: false, fsCache: false, alias: { "server-only": path.join(ROOT, "node_modules/server-only/empty.js"), "@supabase/supabase-js": require.resolve("@supabase/supabase-js", { paths: [ROOT] }), "@/": src.replace(/\\/g, "/") + "/" } }).import(path.join(src, file));
  Object.assign(process.env, fakeKeys(), { SUPABASE_SECRET_KEY: SERVICE, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: ANON, NEXT_PUBLIC_SITE_URL: "http://localhost:3198", ASAAS_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"), APP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") });
  try { fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(tmp, "node_modules"), "junction"); } catch { /* já existe */ }
  const VERSIONS = { publicada: { src: tree("publicada"), also: [] }, "publicada + trava": { src: tree("trava"), also: [TERMS, GUARD] }, "publicada + proteção isolada": { src: tree("isolada", true), also: [TERMS, GUARD] }, nova: { src: path.join(ROOT, "src"), all: true } };
  try {
    for (const [name, v] of Object.entries(VERSIONS)) {
      const legacy = !v.all, supa = await startSupabase({ port: 0, name: "renova", db: { upTo: OLD } });
      if (!supa) { process.exitCode = 2; return; }
      try {
        process.env.NEXT_PUBLIC_SUPABASE_URL = supa.url;
        const { db } = supa, one = async (s, p) => (await db.query(s, p)).rows[0], q = (s, p) => db.query(s, p);
        const base = await one("insert into organizations(slug,name,status) values ('plataforma','Plataforma','active') returning id"); await q("update platform_config set default_organization_id=$1 where id=1", [base.id]).then((r) => r.rowCount || q("insert into platform_config(id,default_organization_id) values (1,$1)", [base.id]));
        const user = (await one("insert into auth.users(id,email) values (gen_random_uuid(),'dono@renova.test') returning id")).id;
        const org = async (slug, { plan = "completo", status = "active", created = "2026-12-10" } = {}) => { const { id } = await one("insert into organizations(slug,name,legal_name,document,email,status,created_at) values ($1,$1,$1,'11.222.333/0001-81','a@b.test',$2,$3) returning id", [slug, status, created]); await q("insert into subscriptions(organization_id,plan_id) values ($1,$2) on conflict (organization_id) do update set plan_id=excluded.plan_id", [id, plan]); return id; };
        const paid = async (id, plan, cents) => { const i = await one("insert into platform_invoices(organization_id,plan_id,amount_cents,provider) values ($1,$2,$3,'asaas') returning id", [id, plan, cents]); await q("select platform_invoice_paid($1)", [i.id]); };
        // Adesões feitas em dezembro pela versão publicada, ANTES de qualquer migração nova.
        const garantida = await org("garantida"); await paid(garantida, "completo", 7990);
        const carencia = await org("carencia"); await paid(carencia, "completo", 7990);
        const troca = await org("troca"); await paid(troca, "completo", 7990);
        const cancelada = await org("cancelada"); await paid(cancelada, "completo", 7990);
        const ambigua = await org("ambigua", { plan: "profissional" }); await paid(ambigua, "profissional", 7990);
        const teste = await org("teste", { plan: "trial", status: "trial" });
        if (v.all) await supa.lab.database("renova", { from: OLD }); else for (const f of v.also) await q(fs.readFileSync(path.join(ROOT, "supabase/migrations", f), "utf8"));
        const tardia = await org("tardia", { created: "2027-01-10", plan: "trial" }); if (v.also?.length || v.all) await q(`update subscriptions set signup_offer='{"plans":{}}' where organization_id=$1`, [tardia]);
        await q("update organizations set status='suspended' where id=$1", [carencia]); await q("update organizations set status='cancelled' where id=$1", [cancelada]);
        if (legacy) { const c = await load(v.src, "lib/server/asaas-crypto.ts"); await q("insert into asaas_config(organization_id,enabled,environment,sandbox_key_enc,sandbox_key_last4,sandbox_verified_at,sandbox_webhook_hash) values ($1,true,'sandbox',$2,'0000',now(),'x') on conflict (organization_id) do update set enabled=true, sandbox_key_enc=excluded.sandbox_key_enc, sandbox_verified_at=now(), sandbox_webhook_hash='x'", [base.id, c.encryptSecret(process.env.PLATFORM_ASAAS_API_KEY)]); }
        const b = await load(v.src, "lib/server/platform-billing.ts");
        const buy = async (orgId, planId, when) => { clock(WHEN[when]); const before = sim.calls.filter((c) => c.method === "POST" && c.path.endsWith("/payments")).length; let r; try { r = (await b.createPlanInvoice({ orgId, planId, provider: "asaas", userId: user })).amountCents; } catch (x) { r = `recusada (${x.status ?? "?"})`; } finally { clock(null); } const charged = sim.calls.filter((c) => c.method === "POST" && c.path.endsWith("/payments")).slice(before); if (typeof r === "number" && charged.length) assert.equal(Math.round(charged[0].body.value * 100), r, "o provedor recebeu o mesmo valor"); if (typeof r === "string") assert.equal(charged.length, 0, `${name}: recusa não pode criar cobrança`); await q("update platform_invoices set status='cancelled' where organization_id=$1 and status='pending'", [orgId]); return r; };
        const row = { versao: name };
        for (const w of Object.keys(WHEN)) row[`adesão com garantia, ${w}`] = await buy(garantida, "completo", w);
        for (const w of Object.keys(WHEN)) row[`cliente novo, ${w}`] = await buy(tardia, "completo", w);
        row["teste iniciado na oferta, antes"] = await buy(teste, "completo", "antes"); row["teste iniciado na oferta, janeiro"] = await buy(teste, "completo", "janeiro");
        row["carência ou suspensa, janeiro"] = await buy(carencia, "completo", "janeiro"); row["garantia ambígua, janeiro"] = await buy(ambigua, "profissional", "janeiro");
        row["troca de plano, janeiro"] = await buy(troca, "profissional", "janeiro"); row["reativação, janeiro"] = await buy(cancelada, "completo", "janeiro");
        table.push(row);
        assert.deepEqual((await q("select status from organizations where id = any($1)", [[garantida, teste, ambigua]])).rows.map((r) => r.status).sort(), ["active", "active", "trial"], "decisão de preço não suspende ninguém");

        if (v.all) {
          // Duas abas ao mesmo tempo: um pagamento só. Depois, link reaproveitado, confirmação repetida e outra aba atrasada.
          clock(WHEN.janeiro); const posts = () => sim.calls.filter((c) => c.method === "POST" && c.path.endsWith("/payments")).length, n = posts();
          const abas = await Promise.allSettled([1, 2].map(() => b.createPlanInvoice({ orgId: garantida, planId: "completo", userId: user }))); clock(null);
          assert.equal(posts() - n, 1, "duas abas: uma cobrança no provedor"); assert.equal(new Set(abas.filter((x) => x.status === "fulfilled").map((x) => x.value.id)).size, 1); for (const x of abas) if (x.status === "rejected") assert.equal(x.reason.status, 409, "a outra aba recebe aviso, não erro"); assert.equal((await one("select count(*)::int n from platform_invoices where organization_id=$1 and status='pending'", [garantida])).n, 1);
          const inv = abas.find((x) => x.status === "fulfilled").value; assert.equal(inv.amountCents, 7990); assert.equal((await b.createPlanInvoice({ orgId: garantida, planId: "completo", userId: user })).id, inv.id, "mesma escolha reaproveita o link");
          const pay = [...sim.pays.values()].find((p) => p.externalReference === `frotaeasy-inv:${inv.id}`), snap = { id: pay.id, status: "RECEIVED", value: 79.9 }, end = async () => (await one("select current_period_end e from subscriptions where organization_id=$1", [garantida])).e.getTime(), e0 = await end();
          assert.equal(await b.reconcileAsaasInvoice(inv.id, snap), "pending", "sem confirmação no provedor não há baixa"); assert.equal(await end(), e0);
          pay.status = "RECEIVED"; const many = await Promise.all([1, 2, 3, 4].map(() => b.reconcileAsaasInvoice(inv.id, snap))); assert.equal(many.filter((x) => x === "paid").length, 1, `confirmação repetida: ${many}`); assert.equal(await end() - e0, 30 * 864e5, "30 dias, uma vez");
          assert.equal((await one("select price_cents p from subscription_terms where organization_id=$1 and status='active'", [garantida])).p, 7990, "a condição continua a mesma depois de renovar");
        }
        if (name === "publicada + trava") {
          // Volta de versão depois de a garantia estar registrada: a versão antiga não consegue cobrar a mais, nem por acesso direto ao banco.
          await assert.rejects(q("insert into platform_invoices(organization_id,plan_id,amount_cents,provider) values ($1,'completo',10990,'asaas')", [garantida]), /Preço contratado/);
          await q("insert into platform_invoices(organization_id,plan_id,amount_cents,provider,status) values ($1,'completo',7990,'asaas','cancelled')", [garantida]);
          await assert.rejects(q("insert into platform_invoices(organization_id,plan_id,amount_cents,provider) values ($1,'completo',10990,'asaas')", [teste]).then(async (r) => { const o = (await one("select signup_offer->'plans'->'completo' o from subscriptions where organization_id=$1", [teste])).o; if (o?.guarantee === "while_active") return r; throw new Error("precisa de decisão"); }), /precisa de decisão/);
        }
        assert.deepEqual(supa.log, []);
      } finally { await supa.stop(); }
    }
    const by = Object.fromEntries(table.map((r) => [r.versao, r])), refused = /^recusada/;
    const old = by.publicada; assert.deepEqual(["antes", "limite", "depois", "janeiro"].map((w) => old[`adesão com garantia, ${w}`]), [7990, 10990, 10990, 10990], "RISCO CONFIRMADO: a versão publicada recalcula pela tabela depois do limite");
    const lock = by["publicada + trava"]; assert.equal(lock["adesão com garantia, antes"], 7990); assert.match(lock["adesão com garantia, janeiro"], refused); assert.match(lock["carência ou suspensa, janeiro"], refused); assert.match(lock["garantia ambígua, janeiro"], refused); assert.match(lock["teste iniciado na oferta, janeiro"], refused); assert.equal(lock["cliente novo, janeiro"], 10990);
    for (const k of ["publicada + proteção isolada", "nova"]) { const r = by[k]; for (const w of Object.keys(WHEN)) { assert.equal(r[`adesão com garantia, ${w}`], 7990, `${k} ${w}`); assert.equal(r[`cliente novo, ${w}`], w === "antes" ? 7990 : 10990, `${k} novo ${w}`); } assert.equal(r["teste iniciado na oferta, antes"], 7990); assert.match(r["teste iniciado na oferta, janeiro"], refused, "caso sem aceite vai para decisão"); assert.equal(r["carência ou suspensa, janeiro"], 7990); assert.equal(r["garantia ambígua, janeiro"], 7990); assert.equal(r["troca de plano, janeiro"], 9990); }
    for (const r of table) assert.match(r["reativação, janeiro"], refused, "cancelada não é cobrada sozinha");
    if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(table, null, 1));
    for (const k of Object.keys(table[0]).slice(1)) console.log(`${k.padEnd(38)} ${table.map((r) => String(r[k]).padEnd(16)).join(" ")}`);
    console.log(`(colunas: ${table.map((r) => r.versao).join(" | ")})\n✓ renovação: risco da versão publicada reproduzido; trava, proteção isolada e versão nova não cobram a mais`);
  } catch (e) { clock(null); console.error(e); console.error(JSON.stringify(table, null, 1)); process.exitCode = 1; } finally { undo(); await sim.stop(); fs.rmSync(path.join(tmp, "node_modules"), { force: true, recursive: false }); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); }
})();
