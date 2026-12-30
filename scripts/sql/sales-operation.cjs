/* eslint-disable @typescript-eslint/no-require-imports -- teste em Postgres real */
// Itens 07, 08, 11 e 12: importação reversível, cotação até a reserva, troca/extensão e caução.
const { startLab, asUser } = require("./lab.cjs");
const assert = require("node:assert/strict");
const HASH = (c) => c.repeat(64);

(async () => {
  const lab = await startLab();
  if (!lab) { process.exitCode = 2; return; }
  try {
    const { db, open } = await lab.database("vendas");
    const q = async (s, p) => (await db.query(s, p)).rows;
    const one = async (s, p) => (await q(s, p))[0];
    const { org: A, owner, on } = await lab.org(db, "alfa");
    const { org: B, owner: ownerB, on: onB } = await lab.org(db, "beta");
    const c = await open(), c2 = await open();
    const call = (user, sql, args, conn = c) => asUser(conn, user, async () => (await conn.query(sql, args)).rows);
    const val = async (...a) => Object.values((await call(...a))[0])[0];
    await on("importer", "quotes", "scheduling", "swaps", "deposits", "corporate", "branches"); await onB("importer", "quotes", "deposits", "swaps");

    // ================= 07 Importação =================
    const vehicles = [
      { line: 2, name: "Onix", plate: "ABC1D23", year: 2022, odometer: 100 },
      { line: 3, name: "HB20", plate: "ABC1D24", year: 2023 },
      { line: 4, name: "Sem ano", plate: "ABC1D25" },
      { line: 5, name: "Placa ruim", plate: "123", year: 2020 },
      { line: 6, name: "Onix repetido", plate: "abc1d23", year: 2022 },
    ];
    const imp = (kind, h, rows, u = owner) => val(u, "select apply_import($1,'frota.xlsx',$2,$3)", [kind, HASH(h), JSON.stringify(rows)]);
    const b1 = await imp("vehicles", "a", vehicles);
    const res = await q("select line, result, message from import_rows where batch_id=$1 order by line", [b1]);
    assert.deepEqual(res.map((r) => r.result), ["created", "created", "error", "error", "duplicate"], JSON.stringify(res));
    assert.ok(res[2].message.length > 5 && res[3].message.length > 5, "linha inválida traz o motivo");
    assert.equal(await imp("vehicles", "a", vehicles), b1, "o mesmo arquivo devolve o mesmo lote");
    assert.equal((await one("select count(*)::int n from vehicles where organization_id=$1", [A])).n, 2);
    // Outro arquivo com os mesmos dados: nada duplica
    const b2 = await imp("vehicles", "b", vehicles);
    assert.equal((await one("select created_count n from import_batches where id=$1", [b2])).n, 0);
    // Clientes com CNPJ alfanumérico; mesmo documento com outra pontuação é duplicado
    const bc = await imp("clients", "c", [{ line: 2, name: "Acme", document: "12.ABC.345/01DE-35", phone: "11999990000" }, { line: 3, name: "Ana Souza", document: "529.982.247-25", phone: "11999990001" }, { line: 4, name: "Acme 2", document: "12abc34501de35", phone: "1" }]);
    assert.deepEqual((await q("select result from import_rows where batch_id=$1 order by line", [bc])).map((r) => r.result), ["created", "created", "duplicate"]);
    assert.equal((await one("select cpf from clients where name='Acme'")).cpf, "12.ABC.345/01DE-35");
    const br = await imp("rentals", "d", [{ line: 2, document: "52998224725", plate: "ABC1D23", startDate: "2026-12-01", amount: 650 }, { line: 3, document: "000", plate: "ABC1D23", startDate: "2026-12-01", amount: 650 }]);
    assert.deepEqual((await q("select result from import_rows where batch_id=$1 order by line", [br])).map((r) => r.result), ["created", "error"]);
    const bs = await imp("balances", "e", [{ line: 2, document: "52998224725", dueDate: "2026-11-30", amount: 320.5 }]);
    const imported = await one("select id, receipts from rentals where organization_id=$1", [A]);
    assert.equal(imported.receipts.filter((r) => r.description === "Saldo anterior").length, 1);
    // Desfazer: altera um carro depois; só o intocado sai
    await db.query("update vehicles set color='Azul' where plate='ABC1D24'");
    assert.deepEqual(await val(owner, "select revert_import($1)", [b1]), { kept: 2, reverted: 0 }, "um foi editado e o outro tem locação");
    assert.deepEqual(await val(owner, "select revert_import($1)", [bs]), { kept: 0, reverted: 1 });
    await assert.rejects(call(owner, "select revert_import($1)", [bs]), /já foi desfeito/);
    await assert.rejects(call(ownerB, "select revert_import($1)", [b2]), /não encontrado/);
    assert.equal((await call(ownerB, "select * from import_rows")).length, 0);
    const operator = await lab.user(db, "op@alfa.test", A, "operator");
    await assert.rejects(imp("clients", "f", [{ name: "x" }], operator), /perfil/);

    // ================= 08 Cotação =================
    for (const v of ["q1", "q2"]) await lab.vehicle(db, A, v);
    const g = await val(owner, "select save_vehicle_group(null,$1)", [JSON.stringify({ name: "Econômico", priceOnRequest: true, vehicles: ["q1"] })]);
    const extra = await val(owner, "select save_rate('extra',null,$1)", [JSON.stringify({ name: "Proteção básica", kind: "protection", cents: 1500 })]);
    await val(owner, "select save_rate('rule',null,$1)", [JSON.stringify({ groupId: g, dailyCents: 12000, kmPerDay: 200, extraKmCents: 80 })]);
    await val(owner, "select save_rate('rule',null,$1)", [JSON.stringify({ groupId: g, dailyCents: 10000, minDays: 7 })]);
    const pub = (await one("select public_quote_options('alfa') x")).x;
    assert.deepEqual([pub.groups.length, pub.groups[0].fromCents, pub.extras[0].cents], [1, null, null], "preço sob consulta não aparece");
    assert.ok(!/plate|q1|TST|count|odometer/i.test(JSON.stringify(pub)), "vitrine sem dados internos");
    const ask = (from, to, more = {}) => db.query("select create_quote($1,$2) id", [A, JSON.stringify({ name: "Maria Lima", phone: "11988887777", groupId: g, startAt: from, endAt: to, extras: [extra], ...more })]).then((r) => r.rows[0].id);
    const q1 = await ask("2027-08-01T12:00Z", "2027-08-04T12:00Z");
    assert.deepEqual(await one("select status, price from quotes where id=$1", [q1]), { status: "requested", price: null });
    await assert.rejects(ask("2020-01-01T12:00Z", "2020-01-02T12:00Z"), /futuro/);
    await assert.rejects(ask("2027-08-04T12:00Z", "2027-08-01T12:00Z"), /datas/);
    await val(owner, "select price_quote($1,null,20000)", [q1]);
    let t = await one("select * from quotes where id=$1", [q1]);
    assert.deepEqual([t.status, t.version, t.price.days, t.price.totalCents, t.deposit_cents], ["sent", 1, 3, 3 * 12000 + 3 * 1500, 20000]);
    const accept = (token, v, conn = db) => conn.query("select accept_quote($1,$2,'Maria Lima Souza','390.533.447-05','1.1.1.1') s", [token, v]).then((r) => r.rows[0].s);
    // Expirada pede nova verificação
    await db.query("update quotes set expires_at = now() - interval '1 minute' where id=$1", [q1]);
    assert.equal((await one("select quote_for_token($1) x", [t.token])).x.status, "expired");
    await assert.rejects(accept(t.token, 1), /venceu/);
    await val(owner, "select price_quote($1,null,20000)", [q1]);
    await assert.rejects(accept(t.token, 1), /atualizada/, "versão antiga não vale mais");
    assert.equal(await accept(t.token, 2), "awaiting_deposit");
    assert.equal(await accept(t.token, 2), "awaiting_deposit", "duplo clique não muda nada");
    // Tarifa muda depois: proposta aceita intacta
    await db.query("update rate_rules set daily_cents = 99900 where group_id=$1", [g]);
    assert.equal((await one("select quote_for_token($1) x", [t.token])).x.price.totalCents, 40500);
    await assert.rejects(db.query("update quotes set accepted_snapshot='{}' where id=$1", [q1]), /não pode ser alterada/);
    await assert.rejects(db.query("update quote_versions set snapshot='{}' where quote_id=$1", [q1]), /histórico/);
    // Última vaga retida: outro cliente aceita e vai para decisão, sem levar o mesmo carro
    const q2 = await ask("2027-08-02T12:00Z", "2027-08-03T12:00Z");
    await val(owner, "select price_quote($1,12000,0)", [q2]);
    const tk2 = (await one("select token from quotes where id=$1", [q2])).token;
    assert.equal(await accept(tk2, 1), "review");
    // Sinal pago tarde: a retenção venceu, mas ainda há vaga → confirma
    await db.query("update vehicle_holds set expires_at = now() - interval '1 minute' where quote_id=$1", [q1]);
    await assert.rejects(val(owner, "select quote_action($1,'confirm')", [q1]), /sinal/);
    await assert.rejects(val(owner, "select quote_action($1,'deposit','{\"cents\":100}')", [q1]), /menor/);
    assert.equal(await val(owner, "select quote_action($1,'deposit','{\"cents\":20000,\"ref\":\"E2E1\"}')", [q1]), "confirmed");
    assert.equal(await val(owner, "select quote_action($1,'deposit','{\"cents\":20000,\"ref\":\"E2E1\"}')", [q1]), "confirmed", "aviso repetido");
    const rsv = await q("select * from reservations where quote_id=$1", [q1]);
    assert.deepEqual([rsv.length, rsv[0].vehicle_id, rsv[0].start_time, rsv[0].end_time], [1, "q1", "09:00", "09:00"]);
    // Pagamento tardio sem vaga: estado recuperável, dinheiro registrado
    const q3 = await ask("2027-09-01T12:00Z", "2027-09-03T12:00Z"); await val(owner, "select price_quote($1,12000,5000)", [q3]);
    const tk3 = (await one("select token from quotes where id=$1", [q3])).token;
    assert.equal(await accept(tk3, 1), "awaiting_deposit");
    await db.query("update vehicle_holds set expires_at = now() - interval '1 minute' where quote_id=$1", [q3]);
    await lab.client(db, A, "caio");
    await db.query("insert into reservations(id,organization_id,vehicle_id,client_id,start_date,end_date,status) values ('ocupa',$1,'q1','caio','2027-09-01','2027-09-05','confirmed')", [A]);
    assert.equal(await val(owner, "select quote_action($1,'deposit','{\"cents\":5000}')", [q3]), "review");
    assert.deepEqual([(await one("select deposit_paid_cents d from quotes where id=$1", [q3])).d, /devolva o sinal/.test((await one("select review_reason r from quotes where id=$1", [q3])).r)], [5000, true]);
    await assert.rejects(val(owner, "select quote_action($1,'cancel')", [q3]), /devolvido/);
    await db.query("delete from reservations where id='ocupa'");
    assert.equal(await val(owner, "select quote_action($1,'confirm')", [q3]), "confirmed", "recuperada quando abriu vaga");
    // Corrida real pela última vaga
    const race = [await ask("2027-10-01T12:00Z", "2027-10-02T12:00Z"), await ask("2027-10-01T12:00Z", "2027-10-02T12:00Z")];
    for (const id of race) await val(owner, "select price_quote($1,12000,0)", [id]);
    const tokens = (await q("select token from quotes where id = any($1)", [race])).map((r) => r.token);
    assert.deepEqual((await Promise.all([accept(tokens[0], 1, c), accept(tokens[1], 1, c2)])).sort(), ["accepted", "review"]);
    // Link inválido, módulo desligado e isolamento
    assert.equal((await one("select quote_for_token('x') x")).x, null);
    assert.equal((await one("select public_quote_options('beta') x")).x.groups.length, 0);
    await assert.rejects(call(ownerB, "select price_quote($1,1000)", [q2]), /não encontrada/);
    await assert.rejects(call(owner, "select accept_quote('x',1,'a','b','c')"), /permission denied/);
    await db.query("update org_modules set enabled=false where organization_id=$1 and module='quotes'", [A]);
    assert.equal((await one("select quote_for_token($1) x", [t.token])).x, null);
    await on("quotes");

    // ================= 11 Troca e extensão =================
    for (const v of ["s1", "s2", "s3"]) await lab.vehicle(db, A, v);
    const receipts = [{ id: "p1", dueDate: "2027-01-05", amount: 700, paid: false }];
    const today = (await one("select sp_today()::text d")).d;
    await db.query("insert into rentals(id,organization_id,vehicle_id,client_id,contract_type,start_date,start_time,end_date,end_time,weekly_rate,status,receipts,deposit) values ('R1',$1,'s1','caio','Semanal',$2::date - 5,'08:00',$2::date + 5,'18:00',700,'active',$3,1000)", [A, today, JSON.stringify(receipts)]);
    await db.query("update vehicles set status='rented' where id='s1'");
    const terms = "Aditivo: troca do veículo por defeito, mantidas as demais condições do contrato.";
    const propose = (p) => val(owner, "select propose_rental_change('R1',$1)", [JSON.stringify({ reason: "Defeito no motor", terms, ...p })]);
    const answer = (id, ok) => db.query("select answer_rental_change((select token from rental_changes where id=$1),$2,'Caio Mendes','1.1.1.1') s", [id, ok]).then((r) => r.rows[0].s);
    // Recusa: nada muda e o carro retido é liberado
    const ch0 = await propose({ kind: "swap", toVehicle: "s2" });
    await assert.rejects(propose({ kind: "swap", toVehicle: "s3" }), /em aberto/);
    await assert.rejects(val(owner, "select apply_rental_change($1,100,200)", [ch0]), /não aceitou/);
    assert.equal(await answer(ch0, false), "refused");
    assert.equal((await one("select status s from vehicle_holds where id=(select hold_id from rental_changes where id=$1)", [ch0])).s, "released");
    // Troca às 9h com diferença de valor
    const ch1 = await propose({ kind: "swap", toVehicle: "s2", chargeCents: 5000 });
    assert.equal(await answer(ch1, true), "accepted"); assert.equal(await answer(ch1, true), "accepted");
    await assert.rejects(val(owner, "select apply_rental_change($1)", [ch1]), /quilometragem/);
    assert.equal((await one("select vehicle_id v from rentals where id='R1'")).v, "s1", "falha no meio não muda nada");
    const nine = (await one("select (($1::date + time '09:00') at time zone 'America/Sao_Paulo') - interval '1 day' t", [today])).t;
    assert.equal(await val(owner, "select apply_rental_change($1,1500,300,$2)", [ch1, nine]), "applied");
    assert.equal(await val(owner, "select apply_rental_change($1,1500,300,$2)", [ch1, nine]), "applied", "repetição");
    const r1 = await one("select vehicle_id v, receipts, deposit from rentals where id='R1'");
    assert.deepEqual([r1.v, r1.receipts.length, Number(r1.deposit), r1.receipts[1].amount], ["s2", 2, 1000, 50], "diferença cobrada uma vez; caução e parcela originais iguais");
    const poss = await q("select vehicle_id v, from_at f, to_at t from vehicle_possession where rental_id='R1' and superseded_at is null order by from_at");
    assert.deepEqual(poss.map((p) => p.v), ["s1", "s2"]);
    assert.equal(poss[0].t.getTime(), nine.getTime());
    assert.deepEqual((await q("select id, status from vehicles where id in ('s1','s2') order by id")).map((v) => v.status), ["available", "rented"]);
    // Extensão: conflito com reserva seguinte é recusado
    await db.query("insert into reservations(id,organization_id,vehicle_id,client_id,start_date,start_time,end_date,end_time,status) values ('prox',$1,'s2','caio',$2::date + 8,'08:00',$2::date + 9,'08:00','confirmed')", [A, today]);
    const day = async (n) => (await one("select ($1::date + $2::int)::text d", [today, n])).d;
    await assert.rejects(propose({ kind: "extension", endDate: await day(8), endTime: "12:00" }), /ocupado/);
    const ch2 = await propose({ kind: "extension", endDate: await day(7), endTime: "18:00", chargeCents: 20000 });
    await answer(ch2, true); await val(owner, "select apply_rental_change($1)", [ch2]);
    assert.equal((await one("select end_date::text d from rentals where id='R1'")).d, await day(7));
    // Risco: devolução atrasada com reserva na sequência
    // Ordem da vida real: a reserva já existe quando o carro atrasa (não depende da hora em que o teste roda).
    await db.query("update rentals set end_date = $1::date + 1, end_time='00:30' where id='R1'", [today]);
    await db.query("update reservations set start_date=$1::date + 1, end_date=$1::date + 2 where id='prox'", [today]);
    await db.query("update rentals set end_date = $1::date - 1, end_time='18:00', status='late' where id='R1'", [today]);
    await assert.rejects(db.query("insert into reservations(id,organization_id,vehicle_id,client_id,start_date,start_time,end_date,end_time,status) select 'cima',$1,'s2','caio',x::date,to_char(x,'HH24:MI'),x::date,to_char(x + interval '20 minutes','HH24:MI'),'confirmed' from (select case when (now() at time zone 'America/Sao_Paulo')::time < time '23:00' then (now() at time zone 'America/Sao_Paulo') + interval '10 minutes' else (($2::date + 1) + time '00:10') end x) t", [A, today]), /ocupado/, "carro atrasado não recebe reserva nova");
    const risk = await call(owner, "select * from schedule_risks(72)");
    assert.deepEqual([risk[0].rental_id, risk[0].late, risk[0].next_id], ["R1", true, "prox"]);

    // ================= 12 Caução =================
    const move = (kind, cents, p = {}, u = owner) => val(u, "select deposit_move('R1',$1,$2,$3)", [kind, cents, JSON.stringify(p)]);
    let d = await val(owner, "select deposit_statement('R1')");
    assert.deepEqual([d.totals.balance, d.totals.planned], [0, 100000], "valor previsto não vira dinheiro");
    await move("received", 100000, { ref: "PIX1", method: "Pix" });
    assert.equal((await move("received", 100000, { ref: "PIX1" })).balance, 100000, "mesmo comprovante não soma de novo");
    await move("preauth", 50000, { ref: "CARD1" });
    assert.equal((await val(owner, "select deposit_statement('R1')")).totals.balance, 100000, "pré-autorização não é dinheiro");
    d = await move("withhold", 18000, { reason: "Risco na porta" });
    assert.deepEqual([d.balance, d.refundable], [100000, 82000]);
    const w = (await one("select id from deposit_entries where kind='withhold'")).id;
    const caioUser = await lab.user(db, "caio@x.test"); await db.query("update clients set user_id=$1 where id='caio'", [caioUser]);
    await val(caioUser, "select deposit_contest($1,'O risco já existia na entrega')", [w]);
    const decide = (a, txt = "Fotos conferidas") => val(owner, "select deposit_decide($1,$2,$3)", [w, a, txt]);
    await assert.rejects(decide("approve"), /contestou/);
    await assert.rejects(move("refund", 90000), /máximo/);
    assert.equal(await decide("answer_contest", "Foto da entrega mostra a porta sem risco"), "proposed");
    assert.equal(await decide("approve"), "approved"); assert.equal(await decide("approve"), "approved");
    d = await move("refund", 82000, { ref: "DEV1" });
    assert.deepEqual([d.received, d.withheld, d.refunded, d.balance], [100000, 18000, 82000, 0]);
    assert.equal((await move("refund", 82000, { ref: "DEV1" })).refunded, 82000, "devolução repetida não altera duas vezes");
    await assert.rejects(move("refund", 1), /máximo/);
    const mine = await val(caioUser, "select deposit_statement('R1')");
    assert.deepEqual([mine.totals.balance, mine.entries.length, mine.entries[0].ref], [0, 4, null]);
    await assert.rejects(move("refund", 1, {}, operator), /perfil/);
    await assert.rejects(call(ownerB, "select deposit_statement('R1')"), /não encontrad/);
    const zeUser = await lab.user(db, "ze@x.test"); await lab.client(db, A, "ze", "cpf", { user_id: zeUser });
    await assert.rejects(val(zeUser, "select deposit_statement('R1')"), /Sessão|ativo|perfil/, "outro locatário não vê");
    console.log("✓ importação, cotação, troca e caução ok");
  } finally { await lab.stop(); }
})().catch((e) => { console.error(e.message, e.stack?.split("\n").filter((l) => l.includes("sales-operation")).join(" ") ?? "", e.detail ?? "", e.where?.slice(0, 400) ?? ""); process.exitCode = 1; });
