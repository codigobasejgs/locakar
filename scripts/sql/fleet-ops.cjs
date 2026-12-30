/* eslint-disable @typescript-eslint/no-require-imports -- testes SQL offline (PGlite): node scripts/sql/fleet-ops.cjs */
// Fatia 1 Zona Sul: multa com prazo contratual, manutenção por tipo/dias, categorias de despesa e principal condutor.
const { makeDb, as } = require('./saas-base.cjs');
const assert = require('assert/strict');

(async () => {
  const db = await makeDb();
  const q = async (sql, p) => (await db.query(sql, p)).rows;
  const [{ id: a }] = await q(`insert into organizations(slug,name) values ('loca-a','Locadora A') returning id`);
  const [{ id: b }] = await q(`insert into organizations(slug,name) values ('loca-b','Locadora B') returning id`);
  await db.exec(`insert into vehicles(id,organization_id,name,brand,model,year,image,category,transmission,fuel,seats,plate,status)
    values ('v1','${a}','Mobi','Fiat','Mobi',2024,'x','Hatch','Manual','Flex',5,'ABC1D23','rented'),
           ('v2','${b}','Onix','GM','Onix',2023,'x','Hatch','Manual','Flex',5,'XYZ9K88','rented');
    insert into clients(id,organization_id,code,name,phone,cpf) values ('c1','${a}',1,'Maria','11999999999','52998224725'),('c2','${a}',2,'João','11988887777','11144477735');`);

  // Multa com data da notificação e prazo contratual.
  await q(`insert into fines(id,organization_id,client_id,vehicle_id,notice_number,infraction_date,description,due_date,amount,notice_date,contract_deadline)
           values ('f1',$1,'c1','v1','AUTO-1','2026-12-01','Excesso de velocidade','2027-01-10',195.23,'2026-12-10','2026-12-17')`, [a]);
  assert.equal((await q(`select contract_deadline::text d from fines where id='f1'`))[0].d, '2026-12-17');

  // Manutenção: tipo válido, inválido recusado, próxima previsão em dias.
  await q(`insert into maintenance(id,organization_id,vehicle_id,date,description,type,current_km,amount,status,next_interval_days,next_date)
           values ('m1',$1,'v1','2026-12-10','Troca de óleo','oil',52000,180,'done',45,'2027-01-24')`, [a]);
  await assert.rejects(q(`insert into maintenance(id,organization_id,vehicle_id,date,description,type,status) values ('m2',$1,'v1','2026-12-10','x','motor','done')`, [a]), /maintenance_type_check/);
  await assert.rejects(q(`insert into maintenance(id,organization_id,vehicle_id,date,description,status,next_interval_days) values ('m3',$1,'v1','2026-12-10','x','done',0)`, [a]), /check/);
  assert.equal((await q(`select type from maintenance where id='m1'`))[0].type, 'oil');
  // Linhas antigas (sem tipo) ficam como 'other'.
  await q(`insert into maintenance(id,organization_id,vehicle_id,date,description,status) values ('m4',$1,'v1','2026-11-01','revisão antiga','done')`, [a]);
  assert.equal((await q(`select type from maintenance where id='m4'`))[0].type, 'other');

  // Despesas: categorias novas aceitas, antigas continuam, desconhecida recusada; anexo.
  await q(`insert into expenses(id,organization_id,date,description,vehicle_id,amount,paid,category,receipt_path) values ('e1',$1,'2026-12-05','Pneus','v1',900,true,'parts','${a}/expenses/e1/nota.pdf')`, [a]);
  await q(`insert into expenses(id,organization_id,date,description,amount,paid,category) values ('e2',$1,'2026-12-05','Aluguel','1000',true,'recurring')`, [a]);
  await assert.rejects(q(`insert into expenses(id,organization_id,date,description,amount,paid,category) values ('e3',$1,'2026-12-05','x',1,true,'festa')`, [a]), /expenses_category_check/);

  // Principal condutor: uma em aberto por veículo; troca encerra a anterior e abre outra.
  await q(`insert into driver_designations(id,organization_id,vehicle_id,client_id,status,designated_at) values ('d1',$1,'v1','c1','approved','2026-11-01')`, [a]);
  await assert.rejects(q(`insert into driver_designations(id,organization_id,vehicle_id,client_id) values ('d2',$1,'v1','c2')`, [a]), /driver_designations_one_open_idx/);
  await q(`update driver_designations set status='ended', ended_at='2026-12-10' where id='d1'`);
  await q(`insert into driver_designations(id,organization_id,vehicle_id,client_id,pending_notes) values ('d2',$1,'v1','c2','Enviar CNH e termo assinado')`, [a]);
  assert.deepEqual((await q(`select id,status from driver_designations where vehicle_id='v1' order by created_at`)).map((r) => r.status), ['ended', 'pending']);
  await assert.rejects(q(`insert into driver_designations(id,organization_id,vehicle_id,status) values ('d9',$1,'v1','aprovadissimo')`, [a]), /check/);

  // RLS: equipe da Locadora B não vê nem grava indicações da Locadora A.
  const [{ id: uB }] = await q(`insert into auth.users(email) values ('equipe@b.com') returning id`);
  await q(`insert into memberships(organization_id,user_id,role) values ($1,$2,'owner')`, [b, uB]);
  const seen = await as(db, uB, () => q(`select id from driver_designations`));
  assert.equal(seen.length, 0, 'isolamento entre locadoras');
  await assert.rejects(as(db, uB, () => q(`insert into driver_designations(id,organization_id,vehicle_id) values ('dx',$1,'v1')`, [a])), /row-level security|violates/);
  assert.equal((await q(`select relrowsecurity r from pg_class where relname='driver_designations'`))[0].r, true);

  // Anônimo não lê.
  await db.exec(`set role anon`);
  await assert.rejects(q(`select * from driver_designations`), /permission denied/);
  await db.exec(`reset role`);

  console.log('✓ fleet-ops SQL: multa com prazo contratual, manutenção por tipo/dias, categorias/anexo de despesa, principal condutor com RLS');
})().catch((e) => { console.error(e); process.exitCode = 1; });
