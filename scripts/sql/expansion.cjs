/* eslint-disable @typescript-eslint/no-require-imports -- teste em Postgres real */
// Itens 25, 27, 28 e 30 no banco + paridade do caixa entre banco e src/lib/finance.ts.
const { startLab, asUser, loadTs } = require("./lab.cjs");
const assert = require("node:assert/strict");

(async () => {
  const lab = await startLab();
  if (!lab) { process.exitCode = 2; return; }
  try {
    const { cashFlow, financeSummary } = await loadTs("lib/finance.ts");
    const { fromRow } = await loadTs("repositories/mapping.ts");
    const { db, open } = await lab.database("expansao");
    const q = async (s, p) => (await db.query(s, p)).rows;
    const one = async (s, p) => (await q(s, p))[0];
    const { org: A, owner, on } = await lab.org(db, "alfa");
    const { owner: ownerB, on: onB } = await lab.org(db, "beta");
    const c = await open();
    const call = (user, sql, args) => asUser(c, user, async () => (await c.query(sql, args)).rows);
    const val = async (...a) => Object.values((await call(...a))[0])[0];
    await on("owners", "closing", "branches", "deposits", "reconciliation", "telemetry_exceptions", "predictive_maintenance", "public_sources"); await onB("owners", "closing");
    const unit = (code) => val(owner, "select save_unit(null,$1)", [JSON.stringify({ code, name: `Loja ${code}` })]);
    const sp = await unit("SP"), rj = await unit("RJ");
    await lab.vehicle(db, A, "v1", { unit_id: sp }); await lab.vehicle(db, A, "v2", { unit_id: rj }); await lab.client(db, A, "ana", "cnpj", { cpf: "12.ABC.345/01DE-35" });
    const rc = (id, due, amount, extra = {}) => ({ id, dueDate: due, amount, paid: false, ...extra });
    const rental = (id, v, receipts) => db.query("insert into rentals(id,organization_id,vehicle_id,client_id,contract_type,weekly_rate,start_date,end_date,status,receipts) values ($1,$2,$3,'ana','Mensal',1000,'2026-09-01','2026-12-31','finished',$4)", [id, A, v, JSON.stringify(receipts)]);
    await rental("R1", "v1", [rc("p1", "2026-10-05", 1000, { paid: true, paidAt: "2026-10-06", amountPaid: 1000 }), rc("p2", "2026-11-05", 1000, { paid: true, paidAt: "2026-11-05", amountPaid: 1000 }), rc("p3", "2026-10-20", 650, { cash: [{ id: "x1", at: "2026-10-20", amount: 200, kind: "payment" }, { id: "x2", at: "2026-11-02", amount: 463, kind: "payment" }], paid: true, paidAt: "2026-11-02", amountPaid: 663 })]);
    await rental("R2", "v2", [rc("z1", "2026-10-10", 0.1, { paid: true, paidAt: "2026-10-10", amountPaid: 0.1 }), rc("z2", "2026-10-12", 300, { paid: true }), rc("z3", "2026-10-15", 50, { cancelled: true })]);
    await db.query("insert into maintenance(id,organization_id,vehicle_id,date,description,amount,status) values ('m1',$1,'v1','2026-10-08','óleo',150.55,'done'),('m2',$1,'v2','2026-10-09','pneu',400,'done')", [A]);
    await db.query("insert into expenses(id,organization_id,date,description,vehicle_id,amount,paid,category,maintenance_id) values ('e1',$1,'2026-10-09','nota pneu','v2',400,true,'maintenance','m2'),('e2',$1,'2026-10-15','aluguel da loja',null,1200.33,true,'recurring',null),('e3',$1,'2026-10-15','a pagar',null,5,false,'misc',null)", [A]);
    await db.query("insert into fines(id,organization_id,vehicle_id,notice_number,infraction_date,description,due_date,amount,payment_date,amount_paid,status,paid_by) values ('f1',$1,'v1','A1','2026-10-01','x','2026-10-30',130,'2026-10-20',104,'paid','company'),('f2',$1,'v1','A2','2026-10-01','x','2026-10-30',130,'2026-10-20',104,'paid','client')", [A]);

    // ================= Paridade banco × aplicativo =================
    const books = async () => Object.fromEntries(await Promise.all(["rentals", "expenses", "maintenance", "fines"].map(async (t) => [t, (await q(`select row_to_json(x) j from ${t} x where organization_id=$1`, [A])).map((r) => fromRow(r.j))])));
    const parity = async (from, to, msg) => {
      const sql = (await q("select event_key k, on_date::text d, cents, principal_cents p, extra_cents e from cash_lines($1,$2,$3)", [A, from, to])).map((r) => `${r.d} ${r.cents}`).sort();
      const data = await books(); assert.deepEqual(sql, cashFlow(data, from, to).map((x) => `${x.date} ${Math.round(x.amount * 100)}`).sort(), msg);
      const s = financeSummary(data, from, to); assert.equal(sql.reduce((a, x) => a + Number(x.split(" ")[1]), 0), Math.round(s.saldo * 100), `${msg}: saldo`);
    };
    await parity("2026-10-01", "2026-10-31", "outubro"); await parity("2026-11-01", "2026-11-30", "novembro"); await parity("2000-01-01", "2100-01-01", "tudo");
    assert.deepEqual(await one("select principal_cents p, extra_cents e from cash_lines($1,'2026-11-02','2026-11-02')", [A]), { p: 45000, e: 1300 }, "encargo separado do principal");

    // ================= 27 Repasses =================
    const own = (name) => val(owner, "select save_owner(null,$1)", [JSON.stringify({ name, email: `${name.split(" ")[0].toLowerCase()}@inv.test` })]);
    const o1 = await own("Otavio Lima"), o2 = await own("Paula Reis"), o3 = await own("Rui Costa");
    const share = (o, v, p, from, to = null, basis = "revenue") => val(owner, "select set_share($1,$2,$3,$4,$5,$6)", [o, v, p, basis, from, to]);
    const s1 = await share(o1, "v1", 70, "2026-10-01");
    await assert.rejects(share(o2, "v1", 40, "2026-12-01"), /passa de 100%/); await assert.rejects(share(o1, "v1", 10, "2026-11-01"), /já tem percentual/);
    const third = ["33.333", "33.333", "33.334"]; for (const [i, o] of [o1, o2, o3].entries()) await share(o, "v2", third[i], "2026-10-01");
    const prev = await call(owner, "select * from payout_preview('2026-10-01')");
    const p1 = prev.filter((l) => l.event_key === "p1:p1:baixa"); assert.deepEqual([p1.length, p1[0].cents], [1, 70000], "70% de R$ 1.000 = R$ 700");
    const cent = prev.filter((l) => l.event_key.startsWith("z1:")); assert.equal(cent.reduce((a, l) => a + l.cents, 0), 10, "rateio fecha nos centavos"); assert.deepEqual(cent.map((l) => l.cents).sort(), [3, 3, 4]);
    const oct = await val(owner, "select approve_payout('2026-10-01')"); assert.equal(await val(owner, "select approve_payout('2026-10-01')"), oct);
    const octTotal = (await one("select total_cents t from payout_periods where id=$1", [oct])).t;
    // Percentual muda em novembro: outubro não recalcula
    await assert.rejects(call(owner, "select end_share($1,'2026-09-30')", [s1]), /já existe repasse/i); await call(owner, "select end_share($1,'2026-10-31')", [s1]); await share(o1, "v1", 50, "2026-11-01");
    const nov = await val(owner, "select approve_payout('2026-11-01')");
    const novLines = await q("select event_key, percent::float p, cents, adjustment a from payout_lines where period_id=$1 order by event_key", [nov]);
    assert.deepEqual(novLines.map((l) => [l.p, l.a]), [[50, false], [70, false]], "cada lançamento com o percentual da sua data-base");
    assert.equal((await one("select total_cents t from payout_periods where id=$1", [oct])).t, octTotal);
    // Estorno tardio de pagamento de outubro: ajuste único, com o percentual original
    await db.query("select receipt_cash($1,'R1','p1',-100000,'2026-12-03',null,'est1','Conciliação')", [A]);
    const dez = await call(owner, "select event_key, percent::float p, cents from payout_preview('2026-12-01')");
    assert.deepEqual(dez.filter((l) => l.cents < 0).map((l) => [l.p, l.cents]), [[70, -70000]]);
    await val(owner, "select approve_payout('2026-12-01')"); assert.equal((await call(owner, "select * from payout_preview('2026-12-01')")).length, 0, "ajuste não se repete");
    await assert.rejects(call(owner, "select mark_payout_paid($1,'2026-11-05','')", [oct]), /comprovante/); await call(owner, "select mark_payout_paid($1,'2026-11-05','TED 123')", [oct]);
    // Portal do proprietário
    const inv = await lab.user(db, "otavio@inv.test"); await db.query("update auth.users set email_confirmed_at=now() where id=$1", [inv]);
    const mine = () => val(inv, "select my_owner_statement()"); assert.deepEqual(await mine(), []);
    await call(owner, "select grant_owner_access($1,'Otavio@inv.test',now()+interval '1 day')", [o1]);
    assert.deepEqual(await mine(), [], "sem convite não abre");
    await call(inv, "select claim_partner_invite($1)", [await val(owner, "select partner_invite('owner',(select id from owner_access where owner_id=$1 and revoked_at is null))", [o1])]);
    const st = await mine(); assert.deepEqual([st.length, st[0].owner, st[0].periods.length], [1, "Otavio Lima", 3]); assert.ok(!/ana|ABC\.345|Paula|Rui/i.test(JSON.stringify(st)), "sem locatário nem outros donos");
    assert.equal((await call(inv, "select * from payout_lines")).length, 0); await db.query("update owner_access set expires_at=now()"); assert.deepEqual(await mine(), [], "vínculo expirado");
    assert.equal((await call(ownerB, "select * from payout_lines")).length, 0);

    // ================= 28 Fechamento =================
    await db.query("insert into deposit_entries(organization_id,rental_id,kind,cents,status,occurred_on) values ($1,'R1','received',100000,'done','2026-10-01')", [A]);
    await call(owner, "select import_movements('asaas',$1)", [JSON.stringify([{ externalId: "t1", grossCents: 100000, feeCents: 199, date: "2026-10-06" }])]);
    const close = (m) => val(owner, "select close_month($1)", [m]);
    const k1 = await close("2026-10-01"); assert.equal(await close("2026-10-01"), k1);
    const per = (id) => one("select totals, sha256 from closing_periods where id=$1", [id]);
    const T = (await per(k1)).totals; const add = (o) => Object.values(o).reduce((a, b) => a + b, 0);
    assert.deepEqual([add(T.byUnit), add(T.byCategory)], [T.cents, T.cents], "filiais somam o consolidado"); assert.deepEqual([T.byCategory.rent, T.byCategory.deposit_in, T.byCategory.provider_fee, T.estimated], [100000 + 20000 + 10 + 30000, 100000, -199, 1]);
    // Transferir o carro depois não muda o mês fechado; alteração posterior vira ajuste rastreável
    const before = await per(k1); await db.query("update vehicles set unit_id=$1 where id='v1'", [rj]); await db.query("update expenses set amount=1300.33 where id='e2'"); await db.query("delete from fines where id='f1'");
    assert.deepEqual(await per(k1), before); await assert.rejects(db.query("update closing_lines set cents=1"), /histórico/);
    await assert.rejects(close("2026-09-01"), /posterior/); const k2 = await close("2026-11-01");
    const adj = await q("select event_key k, cents c, on_date::text d, unit_id u from closing_lines where period_id=$1 and adjustment order by event_key", [k2]);
    assert.deepEqual(adj.map((a) => [a.k, a.c, a.d]), [["expense:e2", -10000, "2026-10-15"], ["fine:f1", 10400, "2026-10-20"]]); assert.equal(adj[1].u, sp, "unidade do evento preservada");
    await assert.rejects(close("2026-12-01"), /não terminou/); assert.equal((await call(owner, "select * from closing_preview('2026-11-01')")).length, 0, "reproduzível");
    await assert.rejects(call(owner, "select closing_admin('validate',$1)", [JSON.stringify({ id: k1, name: "x" })]), /quem conferiu/);

    // ================= 25 Telemetria =================
    const tel = (p) => one("select save_telemetry($1,'v1',$2) x", [A, JSON.stringify(p)]).then((r) => r.x), ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
    assert.equal(await tel({ readAt: ago(1), km: 5000 }), "ok"); assert.equal((await one("select odometer o from vehicles where id='v1'")).o, 5000);
    await tel({ readAt: ago(72), km: 9000 }); assert.deepEqual(await one("select km from telemetry_snapshots where vehicle_id='v1'"), { km: 5000 }, "leitura atrasada não substitui a atual");
    assert.equal((await one("select odometer o from vehicles where id='v1'")).o, 5000); assert.equal(await tel({ km: 6000 }), "incomplete"); assert.equal(await tel({ error: "fora do ar" }), "unavailable");

    // ================= 30 Combustível =================
    const fuel = (rows) => val(owner, "select import_fuel_prices('anp.csv',$1)", [JSON.stringify(rows)]); const f = { week: "2026-12-14", state: "SP", city: "Campinas", product: "Gasolina comum", unit: "R$/l", average: 6.12, samples: 20 };
    assert.equal((await fuel([f, f])).changed, 1); assert.equal((await fuel([f])).changed, 0, "importação repetida"); assert.equal((await fuel([{ ...f, average: 6.2 }])).changed, 1);

    // ================= Exclusão definitiva arquiva os dados dos módulos =================
    await db.query("select delete_rental_permanently($1,$2,'R1',(select updated_at from rentals where id='R1'),true)", [A, owner]);
    assert.equal((await one("select jsonb_array_length(snapshot->'modules'->'deposits') n from deleted_rentals where rental_id='R1'")).n, 1);
    console.log("✓ caixa, repasses, fechamento, telemetria e combustível ok");
  } finally { await lab.stop(); }
})().catch((e) => { console.error(e.message, e.stack?.split("\n").filter((l) => l.includes("expansion.cjs")).join(" ") ?? "", e.detail ?? "", e.where?.slice(0, 400) ?? ""); process.exitCode = 1; });
