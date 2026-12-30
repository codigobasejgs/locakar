/* eslint-disable @typescript-eslint/no-require-imports -- teste em Postgres real */
// Itens 09, 10 e 26: agenda por hora, concorrência na última vaga, posse por condutor, transferências, isolamento e módulo desligado.
const { startLab, asUser } = require("./lab.cjs");
const assert = require("node:assert/strict");

(async () => {
  const lab = await startLab();
  if (!lab) { process.exitCode = 2; return; }
  try {
    const { db, open } = await lab.database("nucleo");
    const q = async (s, p) => (await db.query(s, p)).rows;
    const one = async (s, p) => (await q(s, p))[0];
    const { org: A, owner, on } = await lab.org(db, "alfa");
    const { org: B, owner: ownerB } = await lab.org(db, "beta");
    const c = await open(), c2 = await open();
    const call = (user, sql, args, conn = c) => asUser(conn, user, async () => (await conn.query(sql, args)).rows);
    const rental = (id, vehicle, client, s, e, extra = {}) => { const v = { id, organization_id: A, vehicle_id: vehicle, client_id: client, contract_type: "Diária", weekly_rate: 100, start_date: s, end_date: e, status: "active", ...extra }; const k = Object.keys(v); return db.query(`insert into rentals(${k}) values (${k.map((_, i) => `$${i + 1}`)})`, Object.values(v)); };
    const reservation = (conn, id, vehicle, client, s, st, e, et) => conn.query("insert into reservations(id,organization_id,vehicle_id,client_id,start_date,start_time,end_date,end_time,status) values ($1,$2,$3,$4,$5,$6,$7,$8,'confirmed')", [id, A, vehicle, client, s, st, e, et]);
    for (const v of ["v1", "v2", "v3", "v4"]) await lab.vehicle(db, A, v);
    await lab.vehicle(db, B, "vb");
    for (const k of ["ana", "bia", "caio"]) await lab.client(db, A, k);
    await lab.client(db, A, "acme", "cnpj"); await lab.client(db, B, "zeca");

    // ---------- Desligado: comportamento antigo, ações bloqueadas ----------
    await reservation(db, "legado1", "v4", "ana", "2027-03-01", null, "2027-03-02", null);
    await assert.rejects(reservation(db, "legado2", "v4", "bia", "2027-03-02", null, "2027-03-03", null), /no_overlap/, "regra antiga por dia inteiro");
    await db.query("delete from reservations where vehicle_id='v4'");
    await assert.rejects(call(owner, "select * from schedule_view(now(), now() + interval '1 day')"), /não está ativo/);
    await assert.rejects(call(owner, "select set_org_module($1,'scheduling',true,'tentativa do dono')", [A]), /restrito/);
    await on("scheduling", "corporate", "branches");

    // ---------- 11h + 45 min de preparo: 11h30 recusa, 11h45 aceita ----------
    await db.query("update org_modules set settings='{\"prepMinutes\":45}' where organization_id=$1 and module='scheduling'", [A]);
    await reservation(db, "r1", "v1", "ana", "2027-01-10", "08:00", "2027-01-12", "11:00");
    await assert.rejects(reservation(db, "r2", "v1", "bia", "2027-01-12", "11:30", "2027-01-13", "11:00"), /Veículo ocupado/);
    await reservation(db, "r2", "v1", "bia", "2027-01-12", "11:45", "2027-01-13", "11:00");
    // Preparo da nova reserva também conta contra a seguinte
    await assert.rejects(reservation(db, "r0", "v1", "caio", "2027-01-09", "08:00", "2027-01-10", "07:30"), /ocupado/);
    await reservation(db, "r0", "v1", "caio", "2027-01-09", "08:00", "2027-01-10", "07:15");
    // Cancelar libera; estender sobre outra é recusado; editar só observação não reavalia
    await assert.rejects(db.query("update reservations set end_date='2027-01-14', end_time='10:00', start_time='11:00' where id='r2'"), /ocupado/);
    await db.query("update reservations set notes='ok' where id='r2'");
    await db.query("update reservations set status='cancelled' where id='r2'");
    await db.query("update reservations set end_date='2027-01-12', end_time='18:00' where id='r1'");
    // Virada de dia e diária antiga (sem hora ocupa o dia todo)
    await reservation(db, "n1", "v2", "ana", "2027-01-10", "22:00", "2027-01-11", "06:00");
    await assert.rejects(reservation(db, "n2", "v2", "bia", "2027-01-11", null, "2027-01-11", null), /ocupado/);
    await reservation(db, "n2", "v2", "bia", "2027-01-11", "06:45", "2027-01-11", "20:00");
    await reservation(db, "n3", "v2", "caio", "2027-01-12", null, "2027-01-12", null);
    await assert.rejects(reservation(db, "n4", "v2", "ana", "2027-01-12", "23:00", "2027-01-13", "10:00"), /ocupado/);
    // Reserva confirmada vira locação do mesmo cliente sem conflitar consigo
    await rental("L1", "v2", "caio", "2027-01-12", "2027-01-12");
    assert.equal((await one("select status from reservations where id='n3'")).status, "completed");
    // Locação sem data final ocupa daqui em diante
    await rental("L2", "v3", "ana", "2027-01-01", null);
    await assert.rejects(reservation(db, "n5", "v3", "bia", "2030-01-01", "08:00", "2030-01-02", "08:00"), /data em aberto/);

    // ---------- Última vaga: duas transações reais ao mesmo tempo ----------
    const race = async (conn, id, client) => { await conn.query("begin"); try { await reservation(conn, id, "v4", client, "2027-02-01", "09:00", "2027-02-02", "09:00"); await conn.query("select pg_sleep(0.3)"); await conn.query("commit"); return "ok"; } catch (e) { await conn.query("rollback"); return e.message; } };
    const out = await Promise.all([race(c, "x1", "ana"), race(c2, "x2", "bia")]);
    assert.deepEqual([out.filter((x) => x === "ok").length, out.filter((x) => /ocupado/.test(x)).length], [1, 1]);

    const view = await call(owner, "select kind, ref_id, end_at from schedule_view('2027-01-01','2027-02-10')");
    assert.ok(view.some((r) => r.ref_id === "L2" && r.end_at === null) && view.length >= 6);
    const free = (await call(owner, "select vehicle_id from free_vehicles('2027-01-12T12:00:00-03','2027-01-12T17:00:00-03')")).map((r) => r.vehicle_id);
    assert.deepEqual(free, ["v4"]);

    // ---------- Oficina aprovada ocupa; proposta não ----------
    await db.query("insert into maintenance(id,organization_id,vehicle_id,date,description,status,block_from,block_to,block_status) values ('m1',$1,'v4','2027-02-10','revisão','scheduled','2027-02-10T11:00Z','2027-02-10T20:00Z','proposed')", [A]);
    await reservation(db, "o1", "v4", "ana", "2027-02-10", "09:00", "2027-02-10", "10:00");
    await db.query("update maintenance set block_status='approved' where id='m1'");
    await assert.rejects(reservation(db, "o2", "v4", "ana", "2027-02-10", "12:00", "2027-02-10", "13:00"), /ocupado/);

    // ---------- Empresa com dois carros e condutores diferentes ----------
    await rental("E1", "v4", "acme", "2027-04-01", "2027-04-30", { start_time: "08:00", end_time: "18:00" });
    await rental("E2", "v1", "acme", "2027-04-01", "2027-04-30", { start_time: "08:00", end_time: "18:00" });
    const assign = (r, d, at, u = owner) => call(u, "select assign_rental_driver($1,$2,$3) id", [r, d, at]);
    await assert.rejects(assign("E1", "ana", "2027-04-01T08:00:00-03"), /não está autorizado/);
    await call(owner, "select link_client_driver('acme','ana','2027-04-01','2027-04-15')");
    await call(owner, "select link_client_driver('acme','bia','2027-04-01')");
    await assert.rejects(call(owner, "select link_client_driver('acme','ana','2027-04-10','2027-04-20')"), /já está autorizado/);
    await assert.rejects(call(owner, "select link_client_driver('ana','bia','2027-04-10')"), /CNPJ/);
    await assign("E1", "ana", "2027-04-01T08:00:00-03");
    await assign("E2", "bia", "2027-04-01T08:00:00-03");
    await assign("E1", "bia", "2027-04-05T09:00:00-03"); // troca de condutor às 9h
    await assert.rejects(assign("E1", "ana", "2027-04-20T09:00:00-03"), /não está autorizado/, "autorização vencida");
    const poss = await q("select driver_client_id d, from_at f, to_at t from vehicle_possession where rental_id='E1' and superseded_at is null order by from_at");
    assert.deepEqual(poss.map((p) => p.d), ["ana", "bia"]);
    assert.equal(poss[0].t.getTime(), poss[1].f.getTime(), "sem buraco nem sobreposição");
    await assert.rejects(db.query("insert into vehicle_possession(organization_id,vehicle_id,driver_client_id,from_at,to_at) values ($1,'v4','caio','2027-04-05T10:00Z','2027-04-05T11:00Z')", [A]), /outra pessoa/);
    const at = async (v, t) => (await q("select driver_client_id d, exact from possession_at($1,$2,$3,$3::timestamptz + interval '1 second')", [A, v, t])).map((r) => r.d);
    assert.deepEqual([await at("v4", "2027-04-05T08:59:00-03"), await at("v4", "2027-04-05T09:00:00-03"), await at("v1", "2027-04-05T09:00:00-03")], [["ana"], ["bia"], ["bia"]]);

    // Condutor vê só o próprio histórico
    const anaUser = await lab.user(db, "ana@x.test");
    await db.query("update clients set user_id=$1 where id='ana'", [anaUser]);
    const mine = await call(anaUser, "select * from my_driver_possessions()");
    assert.deepEqual([mine.length, Object.keys(mine[0]).includes("payer_client_id")], [1, false]);
    assert.equal((await call(anaUser, "select * from vehicle_possession")).length, 0);

    // ---------- Pátios: reserva × transferência, cancelamento, chegada em outra unidade, fuso ----------
    const unit = async (code, name, tz, extra = {}) => (await call(owner, "select save_unit(null,$1) id", [JSON.stringify({ code, name, timezone: tz, ...extra })]))[0].id;
    const matriz = await unit("SP", "Matriz", "America/Sao_Paulo"), manaus = await unit("AM", "Manaus", "America/Manaus", { prepMinutes: 0 }), rio = await unit("RJ", "Rio", "America/Sao_Paulo");
    assert.equal((await one("select id from units where is_default")).id, matriz, "primeira unidade vira a padrão");
    await assert.rejects(unit("XX", "Errada", "America/Lugar_Nenhum"), /Fuso/);
    await lab.vehicle(db, A, "v5");
    const tr = (v, to, a, b, conn = c) => call(owner, "select schedule_transfer($1,$2,$3,$4) id", [v, to, a, b], conn);
    const [{ id: t1 }] = await tr("v5", manaus, "2027-05-01T10:00Z", "2027-05-01T20:00Z");
    await assert.rejects(reservation(db, "tx", "v5", "ana", "2027-05-01", "12:00", "2027-05-01", "18:00"), /ocupado/);
    await assert.rejects(tr("v5", rio, "2027-06-01T10:00Z", "2027-06-01T20:00Z"), /em aberto/);
    assert.equal((await call(owner, "select move_transfer($1,'cancel') s", [t1]))[0].s, "cancelled");
    await reservation(db, "tx", "v5", "ana", "2027-05-01", "12:00", "2027-05-01", "18:00");
    await assert.rejects(tr("v5", manaus, "2027-05-01T10:00Z", "2027-05-01T20:00Z"), /ocupado/);
    // concorrência real: transferência e reserva para o mesmo horário
    await lab.vehicle(db, A, "v6");
    const both = await Promise.allSettled([tr("v6", manaus, "2027-05-02T10:00Z", "2027-05-02T20:00Z", c), race2(c2)]);
    async function race2(conn) { return reservation(conn, "tz", "v6", "bia", "2027-05-02", "08:00", "2027-05-02", "18:00"); }
    assert.equal(both.filter((x) => x.status === "fulfilled").length, 1, "só uma das duas grava");
    await lab.vehicle(db, A, "v7");
    const [{ id: t2 }] = await tr("v7", manaus, "2027-05-03T10:00Z", "2027-05-03T20:00Z");
    await assert.rejects(call(owner, "select move_transfer($1,'arrive')", [t2]), /não se aplica/);
    await call(owner, "select move_transfer($1,'leave',1000)", [t2]);
    assert.equal((await one("select unit_id u from vehicles where id='v7'")).u, null, "em trânsito ainda não está no destino");
    await assert.rejects(call(owner, "select move_transfer($1,'cancel')", [t2]), /já saiu/);
    await assert.rejects(call(owner, "select move_transfer($1,'arrive',900)", [t2]), /menor/);
    await call(owner, "select move_transfer($1,'arrive',1600,$2)", [t2, rio]);
    assert.equal((await one("select unit_id u from vehicles where id='v7'")).u, rio, "chegada em unidade diferente da prevista");
    // Mesma hora no relógio, fusos diferentes: Manaus é 1 h depois
    const inst = (await one("select extract(epoch from local_at('2027-05-10','10:00',unit_tz($1,$2),false) - local_at('2027-05-10','10:00',unit_tz($1,$3),false))/3600 h", [A, manaus, matriz])).h;
    assert.equal(Number(inst), 1);

    // ---------- Isolamento entre locadoras e por perfil ----------
    await assert.rejects(call(ownerB, "select assign_rental_driver('E1','ana',now())"), /não está ativo/);
    await db.query("insert into org_modules(organization_id,module,enabled) select $1, m, true from unnest(array['corporate','branches','scheduling']) m", [B]);
    await assert.rejects(call(ownerB, "select assign_rental_driver('E1','ana',now())"), /não encontrad/);
    await assert.rejects(call(ownerB, "select schedule_transfer('v7',$1,now(),now()+interval '1 hour')", [rio]), /não encontrad/);
    assert.equal((await call(ownerB, "select * from units")).length, 0);
    assert.equal((await call(ownerB, "select * from vehicle_possession")).length, 0);
    const viewer = await lab.user(db, "leitor@alfa.test", A, "viewer");
    await assert.rejects(call(viewer, "select move_transfer($1,'leave')", [t2]), /perfil/);
    await assert.rejects(call(owner, "insert into units(organization_id,code,name) values ($1,'H','Hack')", [A]), /permission denied/);
    await db.query("update organizations set status='suspended' where id=$1", [A]);
    await assert.rejects(call(owner, "select save_unit(null,'{\"code\":\"Z\",\"name\":\"Zona\"}')"), /suspensa/);
    console.log("✓ agenda, posse e pátios ok");
  } finally { await lab.stop(); }
})().catch((e) => { console.error(e.message, e.stack?.split("\n").find((l) => l.includes("modules-core")) ?? "", e.detail ?? "", e.where?.slice(0, 300) ?? ""); process.exitCode = 1; });
