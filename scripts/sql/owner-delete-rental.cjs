/* eslint-disable @typescript-eslint/no-require-imports -- testes SQL offline (PGlite): NODE_PATH=<pglite> node scripts/sql/owner-delete-rental.cjs */
// Só o proprietário apaga uma locação com contrato assinado, parcela paga e cobrança; o resto continua protegido.
const { makeDb, as } = require('./saas-base.cjs');
const assert = require('assert/strict');

(async () => {
  const db = await makeDb();
  const q = async (sql, p) => (await db.query(sql, p)).rows;
  const org = async (slug) => (await q(`insert into organizations(slug,name,status) values ($1,$1,'active') returning id`, [slug]))[0].id;
  const user = async (email, o, role) => {
    const [{ id }] = await q(`insert into auth.users(email) values ($1) returning id`, [email]);
    await q(`insert into memberships(organization_id,user_id,role) values ($1,$2,$3)`, [o, id, role]);
    return id;
  };
  const a = await org('loca-a'); const b = await org('loca-b');
  const owner = await user('dono@a.com', a, 'owner'); const admin = await user('admin@a.com', a, 'admin');
  const manager = await user('gerente@a.com', a, 'manager'); const other = await user('dono@b.com', b, 'owner');
  await db.exec(`insert into clients(id,organization_id,code,name,phone,cpf) values ('c1','${a}',1,'Maria','11999999999','52998224725');`);
  const seed = async (n, full = true) => {
    await db.exec(`insert into vehicles(id,organization_id,name,brand,model,year,image,category,transmission,fuel,seats,plate,status) values ('v${n}','${a}','Mobi','Fiat','Mobi',2024,'x','Hatch','Manual','Flex',5,'ABC${n}D23','rented');
      insert into rentals(id,organization_id,client_id,vehicle_id,contract_type,start_date,end_date,weekly_rate,receipts,status) values ('r${n}','${a}','c1','v${n}','Semanal','2026-11-01','2026-12-01',360,'${full ? `[{"id":"r${n}-p1","amount":360,"amountPaid":380,"paid":true},{"id":"r${n}-p2","amount":360,"paid":false}]` : '[]'}','active');`);
    if (!full) return;
    await db.exec(`insert into contracts(id,rental_id,content,client_name,client_cpf,token) values ('contrato-${n}','r${n}','Contrato','Maria','52998224725', md5('${n}')||md5('${n}'));
      insert into contract_signature_processes(organization_id,contract_id,environment,status,original_pdf_path,original_sha256,provider_document_id) values ('${a}','contrato-${n}','production','completed','x',repeat('a',64),'doc-${n}');
      update contracts set status='signed', signed_at=now() where id='contrato-${n}';
      insert into payment_transactions(organization_id,flow,rental_id,receipt_id,client_id,amount_cents,status) values ('${a}','checkout','r${n}','r${n}-p1','c1',38000,'paid');
      insert into payment_receipts(rental_id,receipt_id,client_id,amount,proof_url) values ('r${n}','r${n}-p1','c1',380,'c1/p.jpg');
      insert into email_log(kind,to_email,subject,rental_id,contract_id,status,organization_id) values ('charge','m@x.com','x','r${n}','contrato-${n}','sent','${a}');
      insert into charge_reminders(organization_id,receipt_id,day) values ('${a}','r${n}-p2','2026-12-01');`);
  };
  for (const n of [1, 2, 3]) await seed(n);
  await seed(4, false); await seed(5, false);
  const ver = async (id) => (await q(`select updated_at::text v from rentals where id=$1`, [id]))[0]?.v;
  const del = async (o, u, id, v, force = false) => (await q(`select delete_rental_permanently($1,$2,$3,$4,$5,'1.2.3.4') s`, [o, u, id, v ?? await ver(id) ?? '2026-01-01', force]))[0].s;
  const count = async (sql) => (await q(`select count(*)::int n from ${sql}`))[0].n;

  // ---------- Papéis ----------
  for (const [o, u] of [[a, admin], [a, manager], [b, other], [a, other], [a, null]]) await assert.rejects(del(o, u, 'r1'), /proprietário|não encontrada/i);
  await q(`update organizations set status='suspended' where id=$1`, [a]);
  await assert.rejects(del(a, owner, 'r1'), /proprietário/, 'locadora suspensa não exclui');
  await q(`update organizations set status='active' where id=$1`, [a]);
  await as(db, owner, async () => {
    await assert.rejects(q(`select delete_rental_permanently($1,$2,'r1',now())`, [a, owner]), /permission denied/, 'só pelo servidor');
    await assert.rejects(q(`insert into deleted_rentals(organization_id,rental_id,summary,snapshot) values ($1,'r1','{}','{}')`, [a]), /permission denied/, 'não dá para forjar a autorização');
    await assert.rejects(q(`delete from rentals where id='r1'`), /Contrato vinculado/, 'exclusão direta continua protegida');
    await assert.rejects(q(`delete from contracts where id='contrato-1'`), /assinado|foreign key/, 'contrato assinado continua protegido');
  });
  await as(db, admin, async () => assert.rejects(q(`delete from rentals where id='r4'`), /Somente o proprietário/, 'administrador não exclui nem sem vínculos'));
  await as(db, owner, async () => q(`delete from rentals where id='r4'`));
  assert.equal(await count(`rentals where id='r4'`), 0);

  // ---------- Versão e cobrança aberta ----------
  await assert.rejects(del(a, owner, 'r1', '2020-01-01'), /mudou/);
  await q(`insert into payment_transactions(organization_id,flow,rental_id,receipt_id,client_id,amount_cents,status) values ($1,'checkout','r2','r2-p2','c1',36000,'link_created')`, [a]);
  await assert.rejects(del(a, owner, 'r2'), /em aberto/);
  assert.equal(await count(`deleted_rentals`), 0, 'recusa não deixa autorização para trás');
  assert.equal(await count(`rentals where id in ('r1','r2','r3')`), 3);

  // ---------- Exclusão completa ----------
  const s = await del(a, owner, 'r1');
  assert.deepEqual([s.client, s.vehicle, s.paidInstallments, Number(s.received), s.signedContracts, s.transactions, s.proofs], ['Maria', 'ABC1D23', 1, 380, 1, 1, 1]);
  for (const t of ["rentals where id='r1'", "contracts where rental_id='r1'", "payment_transactions where rental_id='r1'", "payment_receipts where rental_id='r1'", "contract_signature_processes where contract_id='contrato-1'", "charge_reminders where receipt_id='r1-p2'"]) assert.equal(await count(t), 0, t);
  assert.equal((await q(`select status from vehicles where id='v1'`))[0].status, 'available', 'veículo liberado');
  assert.equal(await count(`clients where id='c1'`), 1, 'cliente fica');
  assert.equal(await count(`email_log where rental_id is null and contract_id is null`), 1, 'histórico de e-mail fica');
  const [arc] = await q(`select * from deleted_rentals where rental_id='r1'`);
  assert.equal(arc.deleted_by, owner);
  assert.deepEqual([arc.snapshot.contracts[0].status, arc.snapshot.rental.receipts.length, arc.snapshot.transactions[0].status, arc.snapshot.signatureProcesses.length], ['signed', 2, 'paid', 1]);
  const [log] = await q(`select * from audit_log where action='rental.deleted_by_owner'`);
  assert.deepEqual([log.actor_id, log.entity_id, log.ip_address], [owner, 'r1', '1.2.3.4']);

  // Forçada com cobrança aberta; as outras locações intactas e ainda protegidas em nova transação.
  assert.equal((await del(a, owner, 'r2', null, true)).forced, true);
  assert.equal(await count(`contracts where rental_id='r3'`), 1);
  await as(db, owner, async () => {
    await assert.rejects(q(`delete from rentals where id='r3'`), /Contrato vinculado/);
    assert.equal((await q(`select summary from deleted_rentals`)).length, 2);
    await assert.rejects(q(`select snapshot from deleted_rentals`), /permission denied/);
  });
  for (const u of [admin, other]) await as(db, u, async () => assert.equal((await q(`select id from deleted_rentals`)).length, 0));
  assert.equal(await count(`rentals where id='r5'`), 1);
  await db.close();
  console.log('✓ owner-delete-rental SQL ok');
})().catch((e) => { console.error(e); process.exit(1); });
