/* eslint-disable @typescript-eslint/no-require-imports -- testes SQL offline: NODE_PATH=<lab> node scripts/sql/subscription-terms.cjs */
// Item 02: um ciclo por baixa, termos imutáveis, backfill comprovável, revisão sem suspensão e concorrência real.
const { startLab, asUser } = require("./lab.cjs");
const assert = require("node:assert/strict");

(async () => {
  const lab = await startLab();
  if (!lab) { process.exitCode = 2; return; }
  try {
    const OLD = "20261222180000_rolling_receipts.sql";
    const { db, open } = await lab.database("termos", { upTo: OLD });
    const q = async (s, p) => (await db.query(s, p)).rows;
    const one = async (s, p) => (await q(s, p))[0];
    const org = async (slug, plan = "completo", extra = "") => { const { id } = await one(`insert into organizations(slug,name,status,created_at) values ($1,$2,'active','2026-12-10') returning id`, [slug, `Loc ${slug}`]); await q(`insert into subscriptions(organization_id,plan_id) values ($1,$2) on conflict (organization_id) do update set plan_id=excluded.plan_id`, [id, plan]); if (extra) await q(extra, [id]); return id; };
    const invoice = async (o, plan, cents, prov = "asaas") => (await one(`insert into platform_invoices(organization_id,plan_id,amount_cents,provider) values ($1,$2,$3,$4) returning id`, [o, plan, cents, prov])).id;
    const pay = async (id, c = db) => (await c.query(`select platform_invoice_paid($1) e`, [id])).rows[0].e;

    // ---------- Base legada: três adesões antigas, criadas pela versão anterior ----------
    const promo = await org("antiga-promo"), tabela = await org("antiga-tabela"), pro = await org("antiga-pro", "profissional"), livre = await org("so-teste", "trial"), estranho = await org("valor-estranho");
    for (const [o, p, c] of [[promo, "completo", 7990], [tabela, "completo", 10990], [pro, "profissional", 7990], [estranho, "completo", 8450]]) await pay(await invoice(o, p, c));
    const oldPaid = await one(`select id, status, period_end::text, paid_at::text from platform_invoices where organization_id=$1`, [promo]);
    const pendingOld = await invoice(promo, "completo", 7990);

    await lab.database("termos", { from: OLD });
    const t = async (o) => one(`select plan_id, price_cents, kind, guarantee, source, version from subscription_terms where organization_id=$1 and status='active'`, [o]);
    assert.deepEqual(await t(promo), { plan_id: "completo", price_cents: 7990, kind: "promo", guarantee: "while_active", source: "backfill", version: 1 });
    assert.deepEqual([(await t(tabela)).guarantee, (await t(pro)).guarantee, (await t(estranho)).guarantee, (await t(estranho)).kind], ["none", "review", "review", "custom"]);
    assert.equal(await t(livre), undefined);
    assert.equal((await one(`select signup_offer->'derived' d from subscriptions where organization_id=$1`, [livre])).d, true);
    assert.deepEqual(await one(`select id, status, period_end::text, paid_at::text from platform_invoices where id=$1`, [oldPaid.id]), oldPaid, "fatura antiga intacta");
    // Fatura pendente da versão antiga (sem ciclo) ainda é baixada.
    assert.ok(await pay(pendingOld));

    // ---------- Um ciclo por baixa ----------
    const novo = await org("nova");
    const key = async (o) => (await one(`select subscription_cycle_key($1) k`, [o])).k;
    const cyc = async (o, cents, k, prov = "asaas", snap = { kind: "promo", guarantee: "while_active", listCents: 10990 }) => (await one(`insert into platform_invoices(organization_id,plan_id,amount_cents,provider,cycle_key,price_snapshot) values ($1,'completo',$2,$3,$4,$5) returning id`, [o, cents, prov, k, snap])).id;
    const k1 = await key(novo);
    assert.equal(k1, "start");
    const i1 = await cyc(novo, 7990, k1);
    await assert.rejects(cyc(novo, 7990, k1, "infinitepay"), /one_open_cycle/, "duas abas ou dois meios: um pagamento em aberto");
    const e1 = await pay(i1);
    assert.ok(e1); assert.equal(await pay(i1), null, "confirmação repetida não estende");
    assert.equal(Math.round((e1 - Date.now()) / 86400000), 30);
    // Pagamento antecipado do ciclo seguinte soma exatamente 30 dias.
    const i2 = await cyc(novo, 7990, await key(novo));
    const e2 = await pay(i2);
    assert.equal(e2 - e1, 30 * 86400000);
    assert.equal((await q(`select 1 from subscription_terms where organization_id=$1`, [novo])).length, 1, "mesma condição: mesma versão");
    // Fatura substituída que o cliente pagou depois: dinheiro registrado, período não estendido.
    const k3 = await key(novo);
    const i3 = await cyc(novo, 7990, k3); await q(`update platform_invoices set status='cancelled' where id=$1`, [i3]);
    const i4 = await cyc(novo, 7990, k3, "infinitepay"); const e4 = await pay(i4);
    assert.equal(await pay(i3), null);
    assert.deepEqual(await one(`select status, applied, exception from platform_invoices where id=$1`, [i3]), { status: "paid", applied: false, exception: "cycle_already_paid" });
    assert.equal((await one(`select current_period_end e from subscriptions where organization_id=$1`, [novo])).e.getTime(), e4.getTime());

    // ---------- Concorrência real: 8 conexões confirmam 2 faturas do mesmo ciclo ----------
    // Repetida: uma disputa só quase nunca mostra bloqueio cruzado.
    const conns = await Promise.all(Array.from({ length: 8 }, open)), broken = [];
    for (let round = 0; round < 25; round++) {
      const corrida = await org(`corrida-${round}`);
      const a = await cyc(corrida, 7990, "start"); await q(`update platform_invoices set status='failed' where id=$1`, [a]);
      const b = await cyc(corrida, 7990, "start", "infinitepay");
      const ends = await Promise.all(conns.map((c, i) => pay((i + round) % 2 ? a : b, c).catch((e) => { broken.push(`${round}: ${e.message}`); return null; })));
      assert.equal(ends.filter(Boolean).length, 1, "só uma baixa vale");
      assert.equal(Math.round(((await one(`select current_period_end e from subscriptions where organization_id=$1`, [corrida])).e - Date.now()) / 86400000), 30);
      assert.equal((await one(`select count(*)::int n from platform_invoices where organization_id=$1 and applied`, [corrida])).n, 1);
    }
    assert.deepEqual(broken, [], "nenhum aviso de pagamento é derrubado por outro");

    // ---------- Imutabilidade ----------
    await assert.rejects(q(`update subscription_terms set price_cents=1 where organization_id=$1`, [novo]), /não pode ser alterada/);
    await assert.rejects(q(`update platform_invoices set amount_cents=1 where id=$1`, [i1]), /retrato/);

    // ---------- Fevereiro e ano bissexto: ciclo é de 30 dias, não de mês civil ----------
    for (const [from, to] of [["2027-01-31 12:00-03", "2027-03-02 12:00-03"], ["2028-01-31 12:00-03", "2028-03-01 12:00-03"]])
      assert.equal((await one(`select ($1::timestamptz + interval '30 days') = $2::timestamptz ok`, [from, to])).ok, true);

    // ---------- Revisão: não suspende por dúvida de preço; suspende quem não tem dúvida ----------
    await q(`update subscriptions set signup_offer = jsonb_set(signup_offer, '{plans}', '{"completo":{"price":10990,"promo":7990,"ends":"2020-01-01T00:00:00Z","guarantee":"while_active"}}') where organization_id=$1`, [livre]);
    const comum = await org("sem-duvida", "trial"); await q(`update subscriptions set signup_offer='{"plans":{}}' where organization_id=$1`, [comum]);
    for (const o of [livre, comum]) { await q(`update organizations set status='trial' where id=$1`, [o]); await q(`update subscriptions set trial_ends_at=now()-interval '40 days', current_period_end=null where organization_id=$1`, [o]); }
    await q(`select expire_trials()`); await q(`select expire_trials()`);
    const st = async (o) => (await one(`select status from organizations where id=$1`, [o])).status;
    assert.deepEqual([await st(livre), await st(comum)], ["past_due", "suspended"]);

    // ---------- Decisão auditada e isolamento ----------
    const user = async (o, role) => { const { id } = await one(`insert into auth.users(email) values ($1) returning id`, [`${role}-${Math.random()}@x.test`]); if (o) await q(`insert into memberships(organization_id,user_id,role) values ($1,$2,$3)`, [o, id, role]); return id; };
    const dono = await user(livre, "owner"), fora = await user(novo, "owner"), admin = await user(null, "admin"); await q(`insert into platform_admins(user_id) values ($1)`, [admin]);
    await assert.rejects(q(`select decide_subscription_terms($1,$2,'completo',7990,'while_active','Oferta vista no cadastro')`, [livre, dono]), /Super Admin/);
    await assert.rejects(q(`select decide_subscription_terms($1,$2,'completo',7990,'while_active','curto')`, [livre, admin]), /Explique/);
    await q(`select decide_subscription_terms($1,$2,'completo',7990,'while_active','Oferta vista no cadastro')`, [livre, admin]);
    assert.deepEqual([(await t(livre)).source, (await one(`select count(*)::int n from platform_audit where action='subscription_terms_decided'`)).n], ["decision", 1]);
    const c = await open();
    await asUser(c, dono, async () => { assert.equal((await c.query(`select * from subscription_terms`)).rows.length, 1); await assert.rejects(c.query(`insert into subscription_terms(organization_id,version,plan_id,price_cents,kind,guarantee,accepted_at,source) values ($1,9,'completo',1,'list','none',now(),'decision')`, [livre]), /permission denied/); });
    await asUser(c, fora, async () => assert.ok((await c.query(`select organization_id from subscription_terms`)).rows.every((r) => r.organization_id === novo)));
    console.log("✓ subscription-terms (Postgres real): backfill, um ciclo por baixa, 8 conexões, exceção, imutabilidade, revisão e isolamento");
  } finally { await lab.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
