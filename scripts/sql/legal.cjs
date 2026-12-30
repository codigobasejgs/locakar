/* eslint-disable @typescript-eslint/no-require-imports -- teste em Postgres real */
// Itens 19 a 24 no banco.
const { startLab, asUser } = require("./lab.cjs");
const assert = require("node:assert/strict");
const sha = (c) => c.repeat(64);

(async () => {
  const lab = await startLab();
  if (!lab) { process.exitCode = 2; return; }
  try {
    const { db, open } = await lab.database("juridico");
    const q = async (s, p) => (await db.query(s, p)).rows;
    const one = async (s, p) => (await q(s, p))[0];
    const { org: A, owner, on } = await lab.org(db, "alfa");
    const { owner: ownerB, on: onB } = await lab.org(db, "beta");
    const c = await open();
    const call = (user, sql, args) => asUser(c, user, async () => (await c.query(sql, args)).rows);
    const val = async (...a) => Object.values((await call(...a))[0])[0];
    await on("legal_cases", "clause_review", "external_signature", "fine_protocol", "disputes", "privacy", "corporate", "swaps", "auto_pix"); await onB("legal_cases", "disputes", "privacy", "fine_protocol");
    for (const v of ["v1", "v2"]) await lab.vehicle(db, A, v);
    await lab.client(db, A, "ana", "cpf", { cpf: "529.982.247-25", notes: "nota interna" }); await lab.client(db, A, "bia", "cpf", { cpf: "390.533.447-05" });
    const rc = (id, due, extra = {}) => ({ id, dueDate: due, amount: 500, paid: false, ...extra });
    const rental = (id, vehicle, client, s, st, e, et, receipts = []) => db.query("insert into rentals(id,organization_id,vehicle_id,client_id,contract_type,weekly_rate,start_date,start_time,end_date,end_time,status,receipts) values ($1,$2,$3,$4,'Semanal',500,$5,$6,$7,$8,'active',$9)", [id, A, vehicle, client, s, st, e, et, JSON.stringify(receipts)]);
    await rental("R1", "v1", "ana", "2026-11-01", "08:00", "2027-06-30", "18:00", [rc("a", "2026-12-01"), rc("b", "2026-12-08"), rc("c", "2026-12-15"), rc("d", "2027-01-15")]);
    const contract = (id, status = "pending") => db.query("insert into contracts(id,organization_id,rental_id,content,client_name,client_cpf,status) values ($1,$2,'R1',$3,'Ana','529.982.247-25',$4)", [id, A, `Contrato ${id} de locação. Parcela semanal de R$ 500,00.`, status]);
    await contract("k1"); await contract("k2"); await contract("k3");
    // Módulo ligado: campo vazio ou parcela diferente não vira contrato, mesmo fora da tela
    const issue = (content) => db.query("insert into contracts(id,organization_id,rental_id,content,client_name,client_cpf,status) values ('kx',$1,'R1',$2,'Ana','529.982.247-25','pending')", [A, content]);
    await assert.rejects(issue("Parcela de R$ 500,00. CNH {{cnh}}"), /sem preencher/); await assert.rejects(issue("Parcela de R$ 450,00."), /não aparece/);

    // ================= 19 Casos =================
    const c1 = await val(owner, "select open_case($1)", [JSON.stringify({ title: "Avaria na porta", rentalId: "R1", clientId: "ana", links: [{ type: "contract", id: "k1" }] })]);
    const c2 = await val(owner, "select open_case($1)", [JSON.stringify({ title: "Cobrança antiga" })]);
    const act = (cs, a, p, u = owner) => val(u, "select case_action($1,$2,$3)", [cs, a, JSON.stringify(p)]);
    await act(c1, "file", { name: "laudo.pdf", bucket: "documentos", path: `${A}/casos/laudo.pdf`, sha256: sha("a"), size: 10 });
    await act(c1, "file", { name: "interno.pdf", bucket: "documentos", path: `${A}/casos/interno.pdf`, sha256: sha("b"), size: 10, shareable: false });
    await act(c1, "note", { body: "estratégia reservada" }); await act(c1, "note", { body: "cliente avisado", restricted: false });
    await act(c2, "file", { name: "outro.pdf", bucket: "documentos", path: `${A}/casos/outro.pdf`, sha256: sha("c"), size: 10 });
    await assert.rejects(act(c1, "file", { name: "x", bucket: "documentos", path: "outra/x.pdf", sha256: sha("d"), size: 1 }), /pasta/);
    const lawyer = await lab.user(db, "adv@escritorio.test");
    const soon = (h) => new Date(Date.now() + h * 3600e3).toISOString();
    const acc = await act(c1, "grant", { email: "Adv@Escritorio.test", scopes: ["files", "export"], expiresAt: soon(24) });
    assert.equal((await call(lawyer, "select * from my_cases()")).length, 0, "e-mail não confirmado não entra");
    await db.query("update auth.users set email_confirmed_at=now() where id=$1", [lawyer]);
    // Só o e-mail não abre o caso: precisa do convite de uso único gerado pela locadora
    assert.equal((await call(lawyer, "select * from my_cases()")).length, 0, "e-mail igual sem convite não entra");
    const claim = async (c) => { const a = (await one("select id from case_access where case_id=$1 and revoked_at is null", [c])).id, t = await val(owner, "select partner_invite('case',$1)", [a]); return [t, await val(lawyer, "select claim_partner_invite($1)", [t])]; };
    await assert.rejects(val(lawyer, "select partner_invite('case',$1)", [(await one("select id from case_access where case_id=$1", [c1])).id]));
    const intruso = await lab.user(db, "outro@escritorio.test"); await db.query("update auth.users set email_confirmed_at=now() where id=$1", [intruso]);
    const t0 = await val(owner, "select partner_invite('case',$1)", [(await one("select id from case_access where case_id=$1", [c1])).id]);
    await assert.rejects(val(intruso, "select claim_partner_invite($1)", [t0]), /outro e-mail/);
    const [used] = await claim(c1); await assert.rejects(val(lawyer, "select claim_partner_invite($1)", [used]), /já usado/); await assert.rejects(val(lawyer, "select claim_partner_invite($1)", [t0]), /inválido/);
    const mine = await call(lawyer, "select * from my_cases()");
    assert.deepEqual(mine.map((m) => m.id), [c1], "advogado vê só o caso dele");
    assert.equal((await call(lawyer, "select * from my_cases('antiga')")).length, 0, "pesquisa não revela o outro caso");
    assert.deepEqual((await call(lawyer, "select name from case_files order by name")).map((f) => f.name), ["interno.pdf", "laudo.pdf"]);
    assert.deepEqual((await call(lawyer, "select body from case_notes")).map((n) => n.body), ["cliente avisado"], "nota restrita não aparece");
    for (const t of ["rentals", "clients", "contracts", "vehicles", "legal_cases"]) assert.equal((await call(lawyer, `select id::text from ${t}`)).filter((r) => r.id !== c1).length, 0, `sem acesso a ${t}`);
    const man = await val(lawyer, "select case_export_manifest($1,'originals')", [c1]);
    assert.deepEqual(man.files.map((f) => f.name), ["laudo.pdf"], "pacote só leva o que é compartilhável");
    assert.ok(!/reservada|529|390|nota interna/.test(JSON.stringify(man)), "sem nota restrita nem documento pessoal");
    assert.ok(man.timeline.gaps.some((g) => /vistoria de entrega/.test(g.message)) && man.timeline.gaps.some((g) => /sem assinatura/.test(g.message)));
    await assert.rejects(val(lawyer, "select case_export_manifest($1,'originals')", [c2]), /não permite/);
    await assert.rejects(val(lawyer, "select case_timeline($1)", [c2]), /não encontrado/);
    assert.equal((await one("select count(*)::int n from case_access_log where actor=$1 and external and action='export_originals'", [lawyer])).n, 1, "quem exportou fica registrado");
    // Documento ausente vira lacuna
    await db.query("delete from contracts where id='k1'");
    assert.ok((await val(owner, "select case_timeline($1)", [c1])).gaps.some((g) => /Contrato não encontrado/.test(g.message)));
    // Expiração e revogação
    await db.query("update case_access set expires_at=now()-interval '1 second' where id=$1", [acc]);
    assert.equal((await call(lawyer, "select * from my_cases()")).length + (await call(lawyer, "select * from case_files")).length, 0);
    const acc2 = await act(c1, "grant", { email: "adv@escritorio.test", scopes: ["read"], expiresAt: soon(24) }); await claim(c1);
    assert.equal((await call(lawyer, "select * from my_cases()")).length, 1); await assert.rejects(val(lawyer, "select case_export_manifest($1,'reading')", [c1]), /não permite/);
    await act(c1, "revoke", { id: acc2 }); assert.equal((await call(lawyer, "select * from my_cases()")).length, 0);
    await assert.rejects(act(c1, "note", { body: "x y" }, ownerB), /não encontrado/);
    const op = await lab.user(db, "op@alfa.test", A, "operator");
    assert.equal((await call(op, "select * from legal_cases")).length, 0, "operador sem atribuição não vê caso");

    // Arquivo do caso: quem não acessa o caso não lê pelo armazenamento; original não é trocado nem apagado
    await db.query("insert into storage.buckets(id,name) values ('documentos','documentos'),('vistorias','vistorias') on conflict do nothing");
    await db.query("insert into storage.objects(bucket_id,name) values ('documentos',$1),('documentos',$2),('vistorias',$3)", [`${A}/casos/${c1}/laudo.pdf`, `${A}/comum.pdf`, `${A}/vistorias/R1/x.jpg`]);
    const seen = async (u) => (await call(u, "select name from storage.objects order by name")).map((o) => o.name.split("/").pop()).sort();
    assert.deepEqual([await seen(owner), await seen(op), await seen(ownerB), await seen(lawyer)], [["comum.pdf", "laudo.pdf", "x.jpg"], ["comum.pdf", "x.jpg"], [], []]);
    await call(owner, "delete from storage.objects"); await call(owner, "update storage.objects set name = name || '.novo'");
    assert.deepEqual((await q("select name from storage.objects")).map((o) => o.name.split("/").pop()).sort(), ["laudo.pdf", "x.jpg"], "só o arquivo comum pode ser apagado");

    // ================= 20 Cláusulas e aditivo =================
    const clause = (body) => val(owner, "select save_clause('C1','Multa por atraso',$1)", [body]);
    const cl = (id, a, n = "Revisado por Dra. Lia") => val(owner, "select clause_action($1,$2,$3)", [id, a, n]);
    const v1 = await clause("Multa de 2% por atraso."); await assert.rejects(cl(v1, "approve"), /não se aplica/);
    await cl(v1, "submit"); await cl(v1, "approve"); await cl(v1, "activate");
    await assert.rejects(db.query("update clause_versions set body='Multa de 90% por atraso.' where id=$1", [v1]), /não pode ser alterada/);
    const v2 = await clause("Multa de 5% por atraso."); assert.notEqual(v2, v1);
    assert.deepEqual((await q("select version, status from clause_versions order by version")).map((r) => `${r.version}:${r.status}`), ["1:active", "2:draft"], "alterar aprovada cria nova versão");
    await cl(v2, "submit"); await cl(v2, "approve"); await cl(v2, "activate");
    assert.equal((await one("select status s from clause_versions where id=$1", [v1])).s, "replaced");
    await assert.rejects(val(owner, "select save_amendment('k2','Troca de carro','Texto do aditivo com mais de trinta letras.')"), /contrato assinado/);

    // ================= 21 Assinatura externa =================
    const start = (k, code) => val(owner, "select start_external_signature($1,$2,$3,$4,$5)", [k, code, `${A}/ext/${code}.pdf`, sha("1"), JSON.stringify([{ id: "client", name: "Ana Souza" }, { id: "company", name: "Loc Alfa" }])]);
    const e1 = await start("k2", "FE-0001-V1");
    await assert.rejects(start("k2", "FE-0002-V1"), /em andamento/);
    await assert.rejects(db.query("update contracts set status='signed' where id='k2'"), /assinatura externa/, "não assina por outro caminho");
    await assert.rejects(db.query("insert into contract_signature_processes(organization_id,contract_id,environment,original_pdf_path,original_sha256) values ($1,'k2','sandbox','x','x')", [A]), /externa em andamento/);
    const review = (p) => val(owner, "select review_external_signature($1,$2)", [e1, JSON.stringify({ code: "FE-0001-V1", contentMatches: true, result: "valid", reference: "Relatório 123", signers: ["client", "company"], ...p })]);
    await assert.rejects(review({}), /Envie o PDF/);
    const up = (h) => val(owner, "select upload_external_signature($1,$2,$3)", [e1, `${A}/ext/assinado.pdf`, h]);
    await assert.rejects(up(sha("1")), /sem assinatura/);
    assert.equal(await up(sha("2")), "checking"); assert.equal((await one("select status s from contracts where id='k2'")).s, "pending", "envio não conclui");
    assert.equal(await review({ result: "inconclusive" }), "inconclusive"); assert.equal(await review({ signers: ["client"] }), "partial");
    assert.equal(await review({}), "completed");
    const ext = await one("select original_sha256 o, signed_sha256 s, jsonb_array_length(checks) n from external_signatures where id=$1", [e1]);
    assert.deepEqual([ext.o !== ext.s, ext.n], [true, 3], "resumos separados e histórico das conferências");
    assert.equal((await one("select status s from contracts where id='k2'")).s, "signed");
    const e2 = await start("k3", "FE-0003-V1"); await val(owner, "select upload_external_signature($1,$2,$3)", [e2, `${A}/ext/b.pdf`, sha("3")]);
    assert.equal(await val(owner, "select review_external_signature($1,$2)", [e2, JSON.stringify({ code: "FE-0001-V1", contentMatches: true, result: "valid", reference: "R1x", signers: ["client", "company"] })]), "rejected", "versão incorreta");
    const signedText = (await one("select content, content_hash h from contracts where id='k2'"));
    const am = await val(owner, "select save_amendment('k2','Troca de carro','Texto do aditivo com mais de trinta letras.')"); await call(owner, "select approve_amendment($1)", [am]);
    assert.deepEqual(await one("select content, content_hash h from contracts where id='k2'"), signedText, "aditivo não toca no original");

    // ================= 22 Multas =================
    const at = (await one("select (now() - interval '1 day')::date::text d")).d;
    await call(owner, "select assign_rental_driver('R1','ana',$1)", [`${at}T00:00:00-03`]);
    // Troca de veículo às 9h (posse registrada diretamente para o cenário)
    await db.query("update vehicle_possession set to_at=$1 where rental_id='R1' and superseded_at is null", [`${at}T09:00:00-03`]);
    await db.query("insert into vehicle_possession(organization_id,vehicle_id,rental_id,driver_client_id,from_at,source) values ($1,'v1',null,'bia',$2,'manual')", [A, `${at}T09:00:00-03`]);
    const plate = (await one("select plate p from vehicles where id='v1'")).p;
    const fine = (n, time) => val(owner, "select register_fine($1)", [JSON.stringify({ noticeNumber: n, plate, date: at, time, amount: 195.23 })]);
    const cand = (id) => val(owner, "select fine_candidates($1)", [id]);
    const f1 = await fine("AB-1234", "08:59"), f2 = await fine("AB1235", "09:00"), f3 = await fine("AB1236", null);
    const [x1, x2, x3] = [await cand(f1), await cand(f2), await cand(f3)];
    assert.deepEqual([x1.certain, x1.candidates[0].driverId, x2.certain, x2.candidates[0].driverId], [true, "ana", true, "bia"], "mesmo dia, antes e depois da troca");
    assert.deepEqual([x3.certain, x3.candidates.length], [false, 2]); assert.match(x3.reason, /sem hora/);
    assert.equal(await fine("ab 1234", "08:59"), f1, "auto reimportado não duplica");
    assert.equal((await one("select count(*)::int n from fine_steps where fine_id=$1", [f1])).n, 3);
    const step = (p) => val(owner, "select save_fine_step($1,'indicate_driver',$2)", [f1, JSON.stringify(p)]);
    await assert.rejects(step({ status: "sent" }), /protocolo/); await step({ status: "ready", draft: "minuta" });
    await assert.rejects(db.query("update fine_steps set status='sent' where fine_id=$1 and kind='indicate_driver'", [f1]), /check/);
    await step({ status: "sent", protocol: "2026/000123", sentAt: "2026-12-28T12:00:00Z" });
    await assert.rejects(val(owner, "select assign_fine_driver($1,'ana','R1','ok')", [f1]), /evidência/);
    await call(owner, "select assign_fine_driver($1,'ana','R1','Contrato e vistoria de entrega')", [f1]);

    // ================= 23 Contestação e acordo =================
    const rec = async (id) => (await one("select e x from rentals r, jsonb_array_elements(r.receipts) e where r.id='R1' and e->>'id'=$1", [id])).x;
    const dispute = (t, id, cents = 0) => val(owner, "select open_dispute('R1',$1,$2,$3,'não reconheço o valor')", [t, id, cents]);
    await dispute("damage", "porta", 30000); assert.ok(!(await rec("a")).disputed && !(await rec("b")).disputed, "contestar avaria não para a diária");
    await db.query("select enqueue_job($1,'alerts.charge','x:a','{\"receiptId\":\"a\"}')", [A]);
    const d1 = await dispute("receipt", "a", 50000); assert.equal(await dispute("receipt", "a"), d1);
    assert.equal((await rec("a")).disputed, true); assert.equal((await one("select status s from jobs where dedupe_key='x:a'")).s, "cancelled", "cobrança já na fila é cancelada");
    const res = (a) => val(owner, "select resolve_dispute($1,$2,'conferido com o cliente')", [d1, a]);
    await res("withdrawn"); assert.ok(!(await rec("a")).disputed); await res("reopen"); assert.equal((await rec("a")).disputed, true);
    const plan = [{ dueDate: "2027-02-01", cents: 40000 }, { dueDate: "2027-03-01", cents: 40000 }];
    const terms = "Acordo em duas parcelas, com quitação das duas parcelas vencidas indicadas.";
    const draft = () => val(owner, "select draft_agreement('R1',array['a','b'],$1,$2)", [JSON.stringify(plan), terms]);
    const ag = (id, a) => val(owner, "select agreement_action($1,$2)", [id, a]);
    const g1 = await draft(); await assert.rejects(ag(g1, "apply"), /aprovado/); await ag(g1, "approve");
    await db.query("select receipt_cash($1,'R1','b',10000,'2026-12-20','Pix',null,'Equipe')", [A]);
    await assert.rejects(ag(g1, "apply"), /mudou depois/, "pagamento no meio da negociação");
    const g2 = await draft(); assert.deepEqual(await one("select original_cents o, version v from agreements where id=$1", [g2]), { o: 90000, v: 2 });
    await ag(g2, "approve"); assert.equal(await ag(g2, "apply"), "applied"); assert.equal(await ag(g2, "apply"), "applied");
    const all = (await one("select receipts r from rentals where id='R1'")).r;
    assert.deepEqual([all.filter((x) => x.id.startsWith("agr-")).length, all.filter((x) => x.cancelled).map((x) => x.id), all.find((x) => x.id === "b").cash.length, all.find((x) => x.id === "c").paid], [2, ["a", "b"], 1, false], "aplica uma vez e preserva histórico");
    assert.equal((await one("select status s from disputes where id=$1", [d1])).s, "settled");
    const n1 = await val(owner, "select save_notice(null,'create',$1)", [JSON.stringify({ rentalId: "R1", subject: "Débito", body: "Notificamos a existência de parcelas em aberto." })]);
    const notice = (a, p = {}) => val(owner, "select save_notice($1,$2,$3)", [n1, a, JSON.stringify(p)]);
    await assert.rejects(notice("sent", { proof: "BR123" }), /não permitida/); await notice("approve"); await assert.rejects(notice("sent"), /comprovante/); await notice("sent", { proof: "BR123456789" });

    // ================= 24 Privacidade =================
    const anaUser = await lab.user(db, "ana@x.test"); await db.query("update clients set user_id=$1 where id='ana'", [anaUser]);
    const prot = await val(anaUser, "select open_privacy_request('access','quero meus dados')"); assert.match(prot, /^\d{8}-[A-F0-9]{6}$/);
    const pr = (await one("select id from privacy_requests where protocol=$1", [prot])).id;
    const pack = JSON.stringify(await val(owner, "select privacy_package($1)", [pr]));
    assert.ok(/529\.982/.test(pack) && !/bia|390\.533|nota interna|reservada|user_id/i.test(pack), "só dados do titular");
    const handle = (a) => val(owner, "select handle_privacy_request($1,$2,'conferido documento')", [pr, a]);
    await assert.rejects(handle("answered"), /identidade/); await handle("review"); assert.equal(await handle("answered"), "answered");
    const hold = await val(owner, "select set_hold('rental','R1','Preservar para o caso 1','2027-06-01',$1)", [c1]);
    await assert.rejects(db.query("delete from contracts where id='k3'"), /preservado/); await assert.rejects(db.query("delete from clients where id='ana'"), /preservado|violates/);
    await db.query("insert into antifraud_telemetry(id,organization_id,client_id,device_id,created_at) values ('t1',$1,'ana','d',now()-interval '300 days'),('t2',$1,'bia','d',now()-interval '300 days')", [A]);
    await db.query("select purge_tenant_data()");
    assert.deepEqual((await q("select id from antifraud_telemetry")).map((r) => r.id), ["t1"], "tarefa agendada respeita a preservação");
    let sim = await val(owner, "select simulate_disposal()"); assert.ok(sim.every((s) => s.review && s.disposable === null), "sem política aprovada: revisão");
    await assert.rejects(val(owner, "select save_retention('telemetria',6,'segurança','','')"), /base legal/);
    await val(owner, "select save_retention('telemetria',6,'segurança','Interesse legítimo','Encarregada Lia')");
    sim = (await val(owner, "select simulate_disposal()")).find((s) => s.category === "telemetria"); assert.deepEqual([sim.expired, sim.held, sim.disposable], [1, 1, 0]);
    await assert.rejects(val(owner, "select release_hold($1,'ok')", [hold]), /Explique/); await call(owner, "select release_hold($1,'Caso encerrado por acordo')", [hold]);
    await db.query("delete from contracts where id='k3'");
    await assert.rejects(call(op, "select simulate_disposal()"), /perfil/); assert.equal((await call(op, "select * from privacy_requests")).length, 0);
    console.log("✓ casos, cláusulas, assinatura externa, multas, acordos e privacidade ok");
  } finally { await lab.stop(); }
})().catch((e) => { console.error(e.message, e.stack?.split("\n").filter((l) => l.includes("legal.cjs")).join(" ") ?? "", e.detail ?? "", e.where?.slice(0, 400) ?? ""); process.exitCode = 1; });
