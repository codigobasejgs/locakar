/* eslint-disable @typescript-eslint/no-require-imports -- testes SQL offline (PGlite): NODE_PATH=<pglite> node scripts/sql/rolling-receipts.cjs */
// Banco e painel precisam gerar exatamente as mesmas parcelas; e o gatilho vale para qualquer caminho de gravação.
const { makeDb, as } = require('./saas-base.cjs');
const assert = require('assert/strict');
const path = require('path');
const jiti = require(path.resolve(__dirname, '../../node_modules/jiti')).createJiti(__filename, { alias: { '@/': path.resolve(__dirname, '../../src') + '/' } });

(async () => {
  const { advanceReceipts } = await jiti.import(path.resolve(__dirname, '../../src/lib/billing.ts'));
  const db = await makeDb();
  const q = async (sql, p) => (await db.query(sql, p)).rows;
  // ---------- Paridade banco × painel ----------
  const sorted = (l) => l.map((r) => [r.n ?? null, r.dueDate, Number(r.amount), r.paid]);
  let cases = 0;
  for (const period of ['daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'semiannual', 'annual'])
    for (const [firstDue, today] of [['2026-12-01', '2026-12-01'], ['2027-01-31', '2027-05-02'], ['2028-02-29', '2028-03-20'], ['2026-12-20', '2026-12-02']])
      for (const [autoSend, remindDaysBefore] of [[false, 1], [true, 1], [true, 10]])
        for (const until of [undefined, '2027-04-10'])
          for (const receipts of [[], [{ id: 'x-r1', n: 0, dueDate: firstDue, amount: 5, paid: true }, { id: 'x-r4', n: 3, dueDate: '2027-01-03', amount: 5, paid: false, cancelled: true }]]) {
            const billing = { rolling: true, period, firstDue, amount: 350.5, autoSend, remindDaysBefore, excludedDates: ['2026-12-08'], ...(until ? { until } : {}) };
            const ts = advanceReceipts({ id: 'x', receipts, billing, status: 'active' }, today);
            const [{ r }] = await q(`select rolling_receipts('x',$1,$2,null,$3) r`, [billing, JSON.stringify(receipts), today]);
            assert.deepEqual(sorted(r), sorted(ts), JSON.stringify({ period, firstDue, today, until, autoSend }));
            assert.equal(new Set(r.map((x) => x.id)).size, r.length);
            cases++;
          }

  // ---------- Gatilho ----------
  const [{ id: org }] = await q(`insert into organizations(slug,name) values ('loca-a','Locadora A') returning id`);
  const [{ id: user }] = await q(`insert into auth.users(email) values ('dono@a.com') returning id`);
  await q(`insert into memberships(organization_id,user_id,role) values ($1,$2,'owner')`, [org, user]);
  await db.exec(`insert into clients(id,organization_id,code,name,phone,cpf) values ('c','${org}',1,'Maria','11999999999','52998224725');
    insert into vehicles(id,organization_id,name,brand,model,year,image,category,transmission,fuel,seats,plate,status) values ('v','${org}','Mobi','Fiat','Mobi',2024,'x','Hatch','Manual','Flex',5,'ABC1D23','rented');`);
  const [{ d: today }] = await q(`select sp_today()::text d`);
  const day = async (n) => (await q(`select (sp_today()+$1::int)::text d`, [n]))[0].d;
  const get = async (id) => (await q(`select receipts, end_date::text, status from rentals where id=$1`, [id]))[0];
  const billing = (firstDue, extra = {}) => ({ rolling: true, period: 'weekly', firstDue, amount: 700, autoSend: false, remindDaysBefore: 1, ...extra });
  await as(db, user, async () => {
    const ins = (id, b, end = null, receipts = '[]') => q(`insert into rentals(id,client_id,vehicle_id,contract_type,start_date,end_date,weekly_rate,billing,receipts,status) values ($1,'c','v','Semanal',$2,$3,700,$4,$5,'active') returning receipts`, [id, today, end, b, receipts]);
    assert.equal((await ins('r1', billing(today)))[0].receipts.length, 1, 'sem data final: só a primeira');
    // Pagar (como fazem os webhooks: gravam só receipts) já traz a próxima na mesma resposta.
    const [{ receipts }] = await q(`update rentals set receipts=jsonb_set(receipts,'{0,paid}','true') where id='r1' returning receipts`);
    assert.deepEqual(receipts.map((r) => [r.dueDate, r.paid]), [[today, true], [await day(7), false]]);
    await ins('antiga', { period: 'weekly', firstDue: today, amount: 700 }, await day(60), '[{"id":"a1","dueDate":"2020-01-01","amount":1,"paid":false}]');
    await q(`update rentals set receipts=receipts where id='antiga'`);
    assert.equal((await get('antiga')).receipts.length, 1, 'locação antiga não muda');
    await assert.rejects(q(`select advance_open_rentals()`), /permission denied/);
    await assert.rejects(q(`update rentals set end_date='2000-01-01' where id='r1'`), /check/i);
  });
  // Dia seguinte ao vencimento: simula o tempo levando a agenda para trás.
  await db.exec('alter table rentals disable trigger advance_open_rental; alter table rentals disable trigger guard_rental_removal');
  await q(`update rentals set billing=$1, receipts='[]' where id='r1'`, [billing(await day(-8))]);
  await db.exec('alter table rentals enable trigger advance_open_rental; alter table rentals enable trigger guard_rental_removal');
  assert.equal((await q(`select advance_open_rentals() n`))[0].n, 1);
  assert.deepEqual((await get('r1')).receipts.map((r) => r.dueDate), [await day(-8), await day(-1), await day(6)]);
  assert.equal((await q(`select advance_open_rentals() n`))[0].n, 0, 'segunda execução não duplica');
  // Baixa pelo Copiloto usa a função existente e também gera a próxima.
  assert.equal((await q(`select settle_rental_receipt($1,'r1','r1-r3',700,'pix','x',$2) s`, [org, today]))[0].s, 'settled');
  assert.deepEqual((await get('r1')).receipts.map((r) => r.dueDate).at(-1), await day(13));
  // Finalizar: fecha a data, para de gerar, libera o carro.
  await q(`update rentals set status='finished' where id='r1'`);
  const f = await get('r1');
  assert.deepEqual([f.end_date, f.receipts.length], [today, 4]);
  await q(`update rentals set receipts=jsonb_set(receipts,'{3,paid}','true') where id='r1'`);
  assert.equal((await get('r1')).receipts.length, 4, 'finalizada não gera mais');
  await db.close();
  console.log(`✓ rolling-receipts SQL ok (${cases} combinações iguais ao painel)`);
})().catch((e) => { console.error(e); process.exit(1); });
