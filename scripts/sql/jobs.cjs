/* eslint-disable @typescript-eslint/no-require-imports -- teste em Postgres real: NODE_PATH=<lab> node scripts/sql/jobs.cjs */
// Item 05: fila justa, retomada, concorrência, envio incerto, isolamento. O executor testado é o mesmo da rota.
const { startLab, asUser, rpcClient, loadTs } = require("./lab.cjs");
const assert = require("node:assert/strict");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const lab = await startLab();
  if (!lab) { process.exitCode = 2; return; }
  try {
    const { drain, enqueue, UncertainError, PermanentError } = await loadTs("lib/server/jobs.ts");
    const { db, open } = await lab.database("fila");
    const main = rpcClient(db);
    const q = async (s, p) => (await db.query(s, p)).rows;
    const orgs = [];
    for (let i = 0; i < 31; i++) orgs.push((await q("insert into organizations(slug,name,status,created_at) values ($1,$1,'active',now() - make_interval(days => $2)) returning id", [`loc-${i}`, 100 - i]))[0].id);

    // ---------- Primeira locadora lenta e com muito trabalho; a última precisa ser atendida ----------
    for (let n = 0; n < 60; n++) await enqueue(main, orgs[0], "t.slow", `lento:${n}`);
    for (const o of orgs.slice(1)) await enqueue(main, o, "t.fast", "rapido:1");
    assert.equal(await enqueue(main, orgs[1], "t.fast", "rapido:1"), null, "o mesmo trabalho não entra duas vezes");
    const seen = [];
    const handlers = { "t.slow": async ({ job }) => { seen.push(job.id); await sleep(400); }, "t.fast": async ({ job }) => { seen.push(job.id); } };
    const conns = [await open(), await open()];
    const first = await drain(rpcClient(conns[0]), handlers, { deadline: Date.now() + 5000, reserveMs: 500, parallel: 4 });
    assert.ok(first.more, "interrompida por tempo com trabalho restante");
    const fastDone = (await q("select count(*)::int n from jobs where kind='t.fast' and status='done'"))[0].n;
    assert.equal(fastDone, 30, "todas as outras locadoras foram atendidas, inclusive a última");
    const slowLeft = (await q("select count(*)::int n from jobs where kind='t.slow' and status='pending'"))[0].n;
    assert.ok(slowLeft > 0 && slowLeft < 60, `a lenta avançou sem monopolizar (${60 - slowLeft} de 60)`);

    // ---------- Retomada com dois disparos ao mesmo tempo ----------
    const fast = { ...handlers, "t.slow": async ({ job }) => { seen.push(job.id); await sleep(5); } };
    const [a, b] = await Promise.all(conns.map((c) => drain(rpcClient(c), fast, { deadline: Date.now() + 30_000, reserveMs: 100 })));
    assert.equal(a.done + b.done, slowLeft);
    assert.equal(new Set(seen).size, seen.length, "nenhum trabalho executado duas vezes");
    assert.equal((await q("select count(*)::int n from jobs where status <> 'done'"))[0].n, 0);

    // ---------- Espera progressiva, limite de tentativas e falha revisável ----------
    await enqueue(main, orgs[2], "t.fail", "falha", {}, { max: 3 });
    const fail = { "t.fail": async () => { throw new Error("provedor recusou"); } };
    const once = { reserveMs: 0, parallel: 1 };
    const waits = [];
    for (let i = 0; i < 3; i++) {
      await drain(main, fail, { deadline: Date.now() + 3000, ...once });
      const r = (await q("select status, attempts, round(extract(epoch from run_at - now())/60)::int as wait from jobs where dedupe_key='falha'"))[0];
      waits.push(r.status === "pending" ? r.wait : r.status);
      await q("update jobs set run_at = now() - interval '1 second' where dedupe_key='falha' and status='pending'");
    }
    assert.deepEqual(waits, [5, 20, "failed"]);
    await enqueue(main, orgs[2], "t.perm", "permanente");
    await drain(main, { "t.perm": async () => { throw new PermanentError("sem e-mail"); } }, { deadline: Date.now() + 3000, ...once });
    assert.equal((await q("select status from jobs where dedupe_key='permanente'"))[0].status, "failed", "erro sem conserto não fica repetindo");

    // ---------- Resposta incerta: não repete sozinha ----------
    let calls = 0;
    await enqueue(main, orgs[2], "t.maybe", "incerto", { texto: "x" });
    const maybe = { "t.maybe": async ({ effect }) => { await effect(); calls++; throw new UncertainError("sem resposta"); } };
    await drain(main, maybe, { deadline: Date.now() + 3000, ...once });
    await drain(main, maybe, { deadline: Date.now() + 3000, ...once });
    assert.deepEqual([calls, (await q("select status from jobs where dedupe_key='incerto'"))[0].status], [1, "uncertain"]);

    // ---------- Processo que cai: antes do envio volta para a fila; depois, fica incerto ----------
    const w = "00000000-0000-4000-8000-00000000000a";
    await enqueue(main, orgs[3], "t.crash", "queda-antes");
    await enqueue(main, orgs[4], "t.crash", "queda-depois");
    const taken = await q("select * from claim_jobs($1, 2, 1, array['t.crash'])", [w]);
    assert.equal(taken.length, 2);
    const later = taken.find((j) => j.organization_id === orgs[4]);
    assert.equal((await q("select job_effect_started($1,$2) x", [later.id, w]))[0].x, true);
    await q("update jobs set locked_until = now() - interval '1 second' where status='running'");
    let ran = 0;
    await drain(main, { "t.crash": async () => { ran++; } }, { deadline: Date.now() + 3000, ...once });
    const st = Object.fromEntries((await q("select dedupe_key k, status s from jobs where kind='t.crash'")).map((r) => [r.k, r.s]));
    assert.deepEqual([ran, st], [1, { "queda-antes": "done", "queda-depois": "uncertain" }]);
    assert.equal((await q("select job_effect_started($1,$2) x", [later.id, w]))[0].x, false, "quem perdeu a vez não envia");
    assert.equal((await q("select finish_job($1,$2,'done') x", [later.id, w]))[0].x, null, "nem encerra o trabalho dos outros");

    // ---------- Tela: atraso mais antigo, falhas, próxima tentativa, isolamento e decisão humana ----------
    const owner = await lab.user(db, "dono@a.test", orgs[2], "owner");
    const viewer = await lab.user(db, "leitor@a.test", orgs[2], "viewer");
    const other = await lab.user(db, "dono@b.test", orgs[5], "owner");
    await enqueue(main, orgs[2], "t.late", "atrasado", {}, { runAt: "2026-12-01T00:00:00Z" });
    const c = await open();
    const view = (u) => asUser(c, u, async () => (await c.query("select jobs_overview() x")).rows[0].x);
    const ov = await view(owner);
    assert.deepEqual([ov.failed, ov.uncertain, ov.pending, ov.oldestDue.slice(0, 10)], [2, 1, 1, "2026-12-01"]);
    assert.equal((await view(other)).failed, 0, "outra locadora não vê");
    const id = (await q("select id from jobs where dedupe_key='incerto'"))[0].id;
    const act = (u, ...args) => asUser(c, u, async () => (await c.query("select resolve_job($1,$2,$3) x", args)).rows[0].x);
    await assert.rejects(act(viewer, id, "retry", true), /perfil/);
    await assert.rejects(act(other, id, "retry", true), /não encontrado/);
    await assert.rejects(act(owner, id, "retry", false), /já ter chegado/);
    assert.equal(await act(owner, id, "retry", true), "retry");
    assert.equal((await q("select status from jobs where id=$1", [id]))[0].status, "pending");
    assert.equal((await q("select count(*)::int n from audit_log where action='job_retry'"))[0].n, 1);
    await assert.rejects(asUser(c, owner, () => c.query("select payload from jobs")), /permission denied/, "conteúdo do aviso não é exposto");
    await assert.rejects(asUser(c, owner, () => c.query("select enqueue_job(null,'t.x','abc')")), /permission denied/);
    await assert.rejects(asUser(c, owner, () => c.query("select * from platform_jobs_overview()")), /restrito/);

    console.log("✓ fila durável ok");
  } finally { await lab.stop(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
