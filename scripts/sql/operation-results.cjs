/* eslint-disable @typescript-eslint/no-require-imports -- teste em Postgres real */
// Itens 13 a 17 no banco: conciliação dos cinco provedores, Pix Automático, atendimento, hodômetro e vistoria.
const { startLab, asUser } = require("./lab.cjs");
const assert = require("node:assert/strict");

(async () => {
  const lab = await startLab();
  if (!lab) { process.exitCode = 2; return; }
  try {
    const { db, open } = await lab.database("operacao");
    const q = async (s, p) => (await db.query(s, p)).rows;
    const one = async (s, p) => (await q(s, p))[0];
    const { org: A, owner, on } = await lab.org(db, "alfa");
    const { org: B, owner: ownerB, on: onB } = await lab.org(db, "beta");
    const c = await open(), c2 = await open();
    const call = (user, sql, args, conn = c) => asUser(conn, user, async () => (await conn.query(sql, args)).rows);
    const val = async (...a) => Object.values((await call(...a))[0])[0];
    await on("reconciliation", "auto_pix", "team_inbox", "predictive_maintenance", "guided_inspection", "scheduling"); await onB("reconciliation", "team_inbox");
    await lab.vehicle(db, A, "v1"); await lab.vehicle(db, A, "v2");
    await lab.client(db, A, "ana", "cpf", { cpf: "529.982.247-25" });
    const rc = (id, extra = {}) => ({ id, dueDate: "2026-11-30", amount: 650, paid: false, ...extra });
    const rental = (id, receipts, extra = {}) => { const v = { id, organization_id: A, vehicle_id: "v1", client_id: "ana", contract_type: "Semanal", weekly_rate: 650, start_date: "2026-11-01", end_date: "2026-12-31", status: "finished", receipts: JSON.stringify(receipts), ...extra }, k = Object.keys(v); return db.query(`insert into rentals(${k}) values (${k.map((_, i) => `$${i + 1}`)})`, Object.values(v)); };
    const PROVIDERS = ["asaas", "infinitepay", "mercadopago", "pagbank", "pagarme"];
    await rental("R1", [...PROVIDERS.map((p) => rc(`p-${p}`, { paid: true, paidAt: "2026-12-02", amountPaid: 663 })), rc("dup"), rc("pix"), rc("aberta"), rc("parcial")]);
    const receipt = async (id, r = "R1") => (await one("select e x from rentals r, jsonb_array_elements(r.receipts) e where r.id=$1 and e->>'id'=$2", [r, id])).x;
    const tx = async (provider, rec, extra = {}) => { const v = { organization_id: A, provider, flow: "checkout", rental_id: "R1", receipt_id: rec, client_id: "ana", amount_cents: 66300, status: "started", ...extra }, k = Object.keys(v); return (await one(`insert into payment_transactions(${k}) values (${k.map((_, i) => `$${i + 1}`)}) returning id`, Object.values(v))).id; };

    // ================= 13 Conciliação: cinco provedores, avisos repetidos, fora de ordem, extrato =================
    const idCol = (p) => (p === "infinitepay" ? "transaction_nsu" : "provider_payment_id");
    for (const p of PROVIDERS) {
      const id = await tx(p, `p-${p}`, { [idCol(p)]: `ext-${p}` });
      await db.query("update payment_transactions set status='paid', paid_amount_cents=66300, paid_at=now() where id=$1", [id]);
      await db.query("update payment_transactions set status='paid', paid_amount_cents=66300, updated_at=now() where id=$1", [id]);
    }
    let mv = await q("select provider, status, fee_cents from provider_movements order by provider");
    assert.deepEqual(mv.map((m) => m.status), Array(5).fill("matched"), "cada provedor concilia sozinho, uma vez");
    const imp = (p, rows, u = owner) => val(u, "select import_movements($1,$2)", [p, JSON.stringify(rows)]);
    const line = (externalId, grossCents, extra = {}) => ({ externalId, grossCents, date: "2026-12-02", ...extra });
    for (const p of PROVIDERS) assert.deepEqual(await imp(p, [line(`ext-${p}`, 66300, { feeCents: 199 })]), { created: 0, duplicates: 1, errors: [] });
    mv = await q("select fee_cents f, net_cents n from provider_movements");
    assert.ok(mv.every((m) => m.f === 199 && m.n === 66101) && mv.length === 5, "extrato completa tarifa e líquido sem duplicar");
    // Valor diferente, extrato antes do aviso, estorno e excedente por dois canais
    await tx("asaas", "aberta", { provider_payment_id: "ext-antes", amount_cents: 65000 });
    await imp("asaas", [line("ext-antes", 65000), line("ext-desconhecido", 100), { externalId: "x" }]);
    const st = async (e, k = "payment") => one("select id, status, reason, diff_cents from provider_movements where external_id=$1 and kind=$2", [e, k]);
    assert.match((await st("ext-antes")).reason, /em aberto no sistema/);
    assert.equal((await st("ext-desconhecido")).status, "pending");
    await tx("pagbank", "p-pagbank", { provider_payment_id: "outro" }); await imp("pagbank", [line("outro", 66300)]);
    assert.equal((await st("outro")).status, "excess", "segundo pagamento da mesma parcela vira exceção");
    await imp("mercadopago", [line("ext-mercadopago", 66300, { kind: "refund" })]);
    assert.match((await st("ext-mercadopago", "refund")).reason, /ainda paga/);
    const resolve = (id, a, r = null, k = null, n = null, u = owner) => val(u, "select resolve_movement($1,$2,$3,$4,$5)", [id, a, r, k, n]);
    assert.equal(await resolve((await st("ext-mercadopago", "refund")).id, "refund"), "matched");
    const back = await receipt("p-mercadopago");
    assert.deepEqual([back.paid, back.cash.map((x) => Number(x.amount))], [false, [663, -663]], "estorno vira saída na data dele");
    // Pix de chave fixa: nunca baixa sozinho
    await imp("pix", [line("E123", 65000, { payer: "ANA" }), line("E124", 20000), line("E125", 90000)]);
    assert.equal((await st("E123")).status, "pending"); assert.equal((await receipt("pix")).paid, false);
    assert.equal(await resolve((await st("E123")).id, "settle", "R1", "pix"), "matched");
    assert.equal(await resolve((await st("E123")).id, "settle", "R1", "pix"), "matched", "reenvio não baixa de novo");
    assert.equal((await receipt("pix")).cash.length, 1);
    await resolve((await st("E124")).id, "settle", "R1", "parcial");
    let part = await receipt("parcial"); assert.deepEqual([part.paid, Number(part.cash[0].amount)], [false, 200], "parcial mantém o resto em aberto");
    assert.equal(await resolve((await st("E125")).id, "settle", "R1", "pix"), "excess", "excedente não altera a parcela paga");
    assert.equal((await receipt("pix")).amountPaid, 650);
    await assert.rejects(resolve((await st("E125")).id, "ignore"), /motivo/);
    await assert.rejects(resolve((await st("ext-desconhecido")).id, "ignore", null, null, "teste de isolamento", ownerB), /não encontrado/);
    const op = await lab.user(db, "op@alfa.test", A, "operator");
    await assert.rejects(imp("pix", [line("Z", 1)], op), /perfil/);
    // Mesmo pagamento conciliado e mensalidade da plataforma nunca se misturam
    assert.equal((await one("select count(*)::int n from provider_movements where provider='platform'")).n, 0);

    // ================= 14 Pix Automático =================
    await rental("R2", [rc("a1", { dueDate: "2027-01-05" }), rc("a2", { dueDate: "2027-01-12" }), rc("a3", { dueDate: "2027-01-19" }), rc("pg", { paid: true, paidAt: "2026-12-01", amountPaid: 650 })], { vehicle_id: "v2", status: "active", end_date: null, billing: JSON.stringify({ period: "weekly", amount: 650, firstDue: "2027-01-05", lateFeePercent: 0, interestPercent: 0, interestPeriod: "daily", graceDays: 0, autoSend: false, remindDaysBefore: 1 }) });
    const consent = "Autorizo débitos por Pix Automático de até R$ 700,00 por parcela desta locação. Posso cancelar a qualquer momento.";
    const ask = (r, max = 70000) => val(owner, "select auto_pix_request($1,$2,'2027-06-30',$3)", [r, max, consent]);
    await assert.rejects(ask("R1"), /não está em andamento/, "locação inelegível");
    const m1 = await ask("R2");
    await assert.rejects(ask("R2"), /já tem uma autorização/);
    const plan = (rec) => val(owner, "select auto_pix_schedule($1,$2,'2027-01-05')", [m1, rec]);
    await assert.rejects(plan("a1"), /não está ativa/, "adesão pendente não agenda");
    const ev = (id, k, p = {}) => one("select auto_pix_event($1,$2,$3,$4) x", [id, k, m1, JSON.stringify(p)]).then((r) => r.x);
    assert.deepEqual([await ev("e1", "authorized"), await ev("e1", "authorized")], ["active", "duplicate"]);
    await assert.rejects(plan("pg"), /não está em aberto/);
    const ch1 = await plan("a1"), ch2 = await plan("a2"), ch3 = await plan("a3");
    assert.equal(await plan("a1"), ch1, "agendar de novo devolve o mesmo");
    const claim = (id) => one("select auto_pix_claim($1) x", [id]).then((r) => r.x);
    assert.deepEqual([await claim(ch1), await claim(ch1)], [true, false], "um envio por cobrança");
    assert.equal(await ev("e2", "charge_paid", { receiptId: "a1", cents: 65000, date: "2027-01-05" }), "settled");
    assert.equal(await ev("e3", "charge_paid", { receiptId: "a1", cents: 65000 }), "ignored");
    assert.equal((await receipt("a1", "R2")).cash.length, 1);
    // Pago por fora entre agendar e enviar
    await db.query("select receipt_cash($1,'R2','a3',65000,'2027-01-10','Dinheiro',null,'Equipe')", [A]);
    assert.equal(await claim(ch3), false);
    // Revogação entre agendamento e envio
    await val(owner, "select auto_pix_revoke($1,'cliente pediu')", [m1]);
    assert.equal(await claim(ch2), false, "revogada antes do envio não cobra");
    assert.equal(await ev("e4", "authorized"), "ignored", "aviso atrasado não reativa");
    assert.equal((await one("select status s from auto_pix_charges where id=$1", [ch2])).s, "cancelled");

    // ================= 15 Atendimento e tarefas =================
    await db.query("insert into whatsapp_conversations(organization_id,provider,jid,mode) values ($1,'evolution','5511999990000@s.whatsapp.net','ai')", [A]);
    const may = (conn = db) => conn.query("select bot_may_reply($1,'evolution','5511999990000@s.whatsapp.net') x", [A]).then((r) => r.rows[0].x);
    assert.equal(await may(), true);
    const take = (u, a) => val(u, "select take_conversation('evolution','5511999990000@s.whatsapp.net',$1)", [a]);
    assert.equal(await take(op, "take"), "human");
    assert.equal(await may(), false, "robô para no instante em que alguém assume");
    const fin = await lab.user(db, "fin@alfa.test", A, "finance"), op2 = await lab.user(db, "op2@alfa.test", A, "operator");
    await assert.rejects(take(op2, "take"), /Outra pessoa/);
    assert.equal(await take(op, "release"), "ai");
    // Corrida: assumir e responder ao mesmo tempo — depois de assumida, nenhuma resposta passa
    await c2.query("begin"); await c2.query("select mode from whatsapp_conversations where jid='5511999990000@s.whatsapp.net' for update"); await c2.query("update whatsapp_conversations set mode='human' where jid='5511999990000@s.whatsapp.net'");
    const waiting = may(c); await new Promise((r) => setTimeout(r, 200)); await c2.query("commit");
    assert.equal(await waiting, false);
    await assert.rejects(take(ownerB, "take"), /não encontrada/);
    const task = (u, p, id = null) => val(u, "select save_task($1,$2)", [id, JSON.stringify(p)]);
    const legal = await task(owner, { title: "Responder notificação", area: "legal", assignee: fin, dedupeKey: "caso:1" });
    assert.equal(await task(owner, { title: "Responder notificação", area: "legal", dedupeKey: "caso:1" }), legal);
    assert.equal((await call(op, "select * from team_tasks")).length, 0, "operador não vê tarefa jurídica");
    assert.equal((await call(fin, "select * from team_tasks")).length, 1);
    await assert.rejects(task(owner, { title: "Externa", assignee: ownerB }), /equipe/);
    await task(fin, { status: "done" }, legal);
    const remind = (ch) => one("select claim_reminder($1,'cobranca','p1',$2,'2027-01-01') x", [A, ch]).then((r) => r.x);
    assert.deepEqual([await remind("whatsapp"), await remind("whatsapp"), await remind("email")], [true, false, true]);

    // ================= 16 Hodômetro e parada =================
    const km = (v, k, at, s = "manual") => val(owner, "select record_odometer('v1',$1,now() - $2::interval,$3)", [k, at, s]).then((x) => (assert.ok(v.includes(x), `${k}: ${x}`), x));
    await km(["ok"], 10000, "20 days"); await km(["ok"], 11400, "10 days");
    await km(["review"], 10900, "5 days"); await km(["review"], 90000, "4 days"); await km(["review"], 11900, "15 days");
    assert.equal((await one("select odometer o from vehicles where id='v1'")).o, 11400, "leitura suspeita não muda o carro");
    await km(["ok"], 12100, "1 hour");
    const rv = await q("select id, km from odometer_readings where quality='review' order by km");
    await assert.rejects(val(owner, "select review_odometer($1,true,'ok')", [rv[0].id]), /Explique/);
    await val(owner, "select review_odometer($1,false,'digitação errada')", [rv[0].id]);
    await db.query("insert into maintenance(id,organization_id,vehicle_id,date,description,status) values ('m1',$1,'v1','2027-02-01','Correia','scheduled')", [A]);
    await db.query("insert into reservations(id,organization_id,vehicle_id,client_id,start_date,start_time,end_date,end_time,status) values ('rs',$1,'v1','ana','2027-02-01','10:00','2027-02-02','10:00','confirmed')", [A]);
    const block = (a, f = null, t = null) => val(owner, "select plan_maintenance_block('m1',$1,$2,$3)", [a, f, t]);
    await assert.rejects(block("approve"), /período/);
    assert.equal((await block("propose", "2027-02-01T11:00Z", "2027-02-01T21:00Z"))[0].id, "rs", "mostra a reserva atingida");
    assert.equal((await block("approve")).length, 1);
    await assert.rejects(db.query("insert into reservations(id,organization_id,vehicle_id,client_id,start_date,start_time,end_date,end_time,status) values ('rs2',$1,'v1','ana','2027-02-01','08:00','2027-02-01','09:00','confirmed')", [A]), /ocupado/);

    // ================= 17 Vistoria =================
    const sha = "a".repeat(64);
    const photo = (stage, slot, key, path = `R1/${stage}/${slot}.jpg`) => val(owner, "select add_inspection_photo('R1',$1,$2,$3,$4,$5)", [stage, slot, path, sha, key]);
    const ph = await photo("delivery", "front", "k1");
    assert.equal(await photo("delivery", "front", "k1"), ph, "reenvio após queda de rede não duplica");
    await photo("return", "front", "k2");
    await assert.rejects(photo("return", "rear", "k3", `${B}/x.jpg`), /pasta/);
    await val(owner, "select mark_photo('R1/return/front.jpg',40,60,5,'Risco no para-choque')");
    await assert.rejects(val(owner, "select mark_photo('R9/x.jpg',1,1,1,'aa')"), /não encontrada/);
    const find = (id, p) => val(owner, "select save_finding($1,$2)", [id, JSON.stringify(p)]);
    const f1 = await find(null, { rentalId: "R1", slot: "front", description: "Risco no para-choque", beforePath: "R1/delivery/front.jpg", afterPath: "R1/return/front.jpg" });
    assert.equal((await one("select status s from inspection_findings where id=$1", [f1])).s, "review", "diferença não decide culpa");
    await assert.rejects(find(f1, { action: "accept", text: "direto" }), /não se aplica/);
    await assert.rejects(find(f1, { action: "propose", text: "orçamento" }), /orçamento/);
    await find(f1, { action: "propose", text: "orçamento da oficina", estimateCents: 18000 }); await find(f1, { action: "contest", text: "já estava assim" });
    await assert.rejects(find(f1, { action: "accept", text: "mesmo assim" }), /não se aplica/);
    await find(f1, { action: "answer", text: "foto da entrega sem risco" }); await find(f1, { action: "accept", text: "locatário concordou" });
    assert.equal((await one("select count(*)::int n from deposit_entries")).n, 0, "nada é cobrado sozinho");
    const f2 = await find(null, { rentalId: "R1", slot: "rear", description: "Sem foto da devolução" });
    await assert.rejects(find(f2, { action: "propose", text: "orçamento", estimateCents: 1 }), /Falta a foto/);
    console.log("✓ conciliação, Pix Automático, atendimento, oficina e vistoria ok");
  } finally { await lab.stop(); }
})().catch((e) => { console.error(e.message, e.stack?.split("\n").filter((l) => l.includes("operation-results")).join(" ") ?? "", e.detail ?? "", e.where?.slice(0, 400) ?? ""); process.exitCode = 1; });
