/* eslint-disable @typescript-eslint/no-require-imports -- ensaio local, dados sintéticos */
/**
 * Item 06: ensaio de cópia e restauração com banco e arquivos, em Postgres descartável. Não acessa nenhum ambiente remoto.
 * Prova: contagens, saldos, resumo dos arquivos, isolamento depois de restaurar, tempo e o que foi gravado depois da cópia
 * (que nunca é sobrescrito: vira lista de conferência).
 */
const assert = require("node:assert/strict"), crypto = require("node:crypto"), { startLab, asUser } = require("./lab.cjs");
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex"), id = (s) => `"${s}"`;

/** Tabelas públicas + usuários + índice de arquivos, em um único instante (repeatable read). */
async function backup(db, files) {
  await db.query("begin isolation level repeatable read read only");
  try {
    const names = (await db.query("select table_schema s, table_name t from information_schema.tables where table_type='BASE TABLE' and (table_schema='public' or (table_schema,table_name) in (('auth','users'),('storage','buckets'),('storage','objects'))) order by 1,2")).rows, tables = {};
    for (const { s, t } of names) { const rows = (await db.query(`select to_jsonb(x)::text j from ${id(s)}.${id(t)} x`)).rows.map((r) => r.j).sort(); tables[`${s}.${t}`] = { rows, sha256: sha(rows.join("\n")) }; }
    return { at: (await db.query("select now() n")).rows[0].n, tables, files: Object.fromEntries([...files].map(([k, b]) => [k, { body: Buffer.from(b), sha256: sha(b) }])) };
  } finally { await db.query("commit"); }
}
/** Carrega em banco VAZIO já com as migrações. Gatilhos e chaves ficam suspensos só nesta sessão. */
async function restore(db, copy) {
  await db.query("begin; set local session_replication_role = replica");
  await db.query(`truncate ${Object.keys(copy.tables).map((n) => n.split(".").map(id).join(".")).join(",")} cascade`); // o que as migrações semearam
  for (const [name, t] of Object.entries(copy.tables)) {
    if (!t.rows.length) continue;
    const [s, n] = name.split("."), cols = (await db.query("select column_name c from information_schema.columns where table_schema=$1 and table_name=$2 and is_generated='NEVER'", [s, n])).rows.map((r) => id(r.c)).join(",");
    for (let i = 0; i < t.rows.length; i += 500) await db.query(`insert into ${id(s)}.${id(n)} (${cols}) overriding system value select ${cols} from jsonb_populate_recordset(null::${id(s)}.${id(n)}, $1::jsonb)`, [`[${t.rows.slice(i, i + 500).join(",")}]`]);
  }
  // Numeração automática continua do maior valor existente
  for (const r of (await db.query("select s.relname seq, n.nspname ns, c.relname tab, a.attname col from pg_class s join pg_depend d on d.objid=s.oid and d.deptype in ('a','i') join pg_class c on c.oid=d.refobjid join pg_attribute a on a.attrelid=c.oid and a.attnum=d.refobjsubid join pg_namespace n on n.oid=c.relnamespace where s.relkind='S' and n.nspname='public'")).rows) await db.query(`select setval('public.${id(r.seq)}', greatest((select coalesce(max(${id(r.col)}),0) from public.${id(r.tab)}),1), (select count(*)>0 from public.${id(r.tab)}))`);
  await db.query("commit");
  return new Map(Object.entries(copy.files).map(([k, f]) => { if (sha(f.body) !== f.sha256) throw new Error(`arquivo corrompido na cópia: ${k}`); return [k, f.body]; }));
}
/** O que mudou no ambiente de origem depois da cópia. */
function after(copy, now) {
  const out = [];
  for (const [name, t] of Object.entries(now.tables)) { const old = new Set(copy.tables[name]?.rows ?? []); for (const r of t.rows) if (!old.has(r)) out.push([name, JSON.parse(r).id ?? r.slice(0, 80)]); }
  for (const k of Object.keys(now.files)) if (copy.files[k]?.sha256 !== now.files[k].sha256) out.push(["arquivo", k]);
  return out;
}
const BALANCE = "select r.organization_id o, count(*)::int n, sum((x->>'amount')::numeric)::text total, sum(case when (x->>'paid')::boolean then coalesce((x->>'amountPaid')::numeric,(x->>'amount')::numeric) else 0 end)::text pago from rentals r, jsonb_array_elements(r.receipts) x group by 1 order by 1";

(async () => {
  const lab = await startLab(); if (!lab) return;
  try {
    const { db } = await lab.database("origem"), files = new Map(), orgs = [];
    for (const slug of ["norte", "sul"]) {
      const o = await lab.org(db, slug); orgs.push(o); await o.on("deposits", "legal_cases");
      for (let i = 0; i < 40; i++) {
        await lab.vehicle(db, o.org, `${slug}-v${i}`); await lab.client(db, o.org, `${slug}-c${i}`);
        const receipts = Array.from({ length: 6 }, (_, n) => ({ id: `${slug}${i}-${n}`, dueDate: `2026-1${n % 2}-0${n + 1}`, amount: 650.1 + n, paid: n < 3, ...(n < 3 ? { paidAt: `2026-1${n % 2}-0${n + 1}`, amountPaid: 663.1 } : {}) }));
        await db.query("insert into rentals(id,organization_id,vehicle_id,client_id,contract_type,weekly_rate,start_date,status,receipts,deposit) values ($1,$2,$3,$4,'Semanal',650,'2026-10-01','active',$5,1000)", [`${slug}-r${i}`, o.org, `${slug}-v${i}`, `${slug}-c${i}`, JSON.stringify(receipts)]);
      }
      await asUser(db, o.owner, () => db.query("select deposit_move($1,'received',100000,$2)", [`${slug}-r0`, { date: "2026-10-01", ref: `E2E-${slug}` }]));
      const f = `${o.org}/contracts/${slug}.pdf`; files.set(`documentos/${f}`, Buffer.from(`contrato ${slug} ção`)); await db.query("insert into storage.objects(bucket_id,name) values ('documentos',$1)", [f]);
    }
    const t0 = Date.now(), copy = await backup(db, files), t1 = Date.now();
    // Gravações depois da cópia: precisam aparecer na conferência
    await lab.client(db, orgs[0].org, "norte-depois"); files.set("documentos/novo.pdf", Buffer.from("novo"));
    const { db: dst } = await lab.database("restaurado"), t2 = Date.now(), restored = await restore(dst, copy), t3 = Date.now();
    const check = await backup(dst, restored);
    for (const [n, t] of Object.entries(copy.tables)) { assert.equal(check.tables[n].rows.length, t.rows.length, `contagem de ${n}`); assert.equal(check.tables[n].sha256, t.sha256, `conteúdo de ${n}`); }
    for (const [k, f] of Object.entries(copy.files)) assert.equal(sha(restored.get(k)), f.sha256, k);
    const [a, b] = [(await db.query(BALANCE)).rows, (await dst.query(BALANCE)).rows]; assert.deepEqual(a, b, "saldos por locadora");
    // Isolamento e gravação valem no banco restaurado
    const seen = await asUser(dst, orgs[0].owner, async () => (await dst.query("select distinct organization_id o from clients")).rows.map((r) => r.o)); assert.deepEqual(seen, [orgs[0].org]);
    await asUser(dst, orgs[1].owner, () => dst.query("select deposit_move('sul-r1','received',5000,'{\"date\":\"2026-10-02\",\"ref\":\"POS\"}')"));
    const later = after(copy, await backup(db, files)); assert.ok(later.some(([t, k]) => t === "public.clients" && k === "norte-depois") && later.some(([t]) => t === "arquivo")); assert.equal((await db.query("select count(*)::int n from clients where id='norte-depois'")).rows[0].n, 1, "origem intacta");
    // Cópia adulterada é recusada
    const broken = { ...copy, files: { x: { body: Buffer.from("outro"), sha256: sha("certo") } } }; await assert.rejects(restore((await lab.database("recusa")).db, broken), /corrompido/);
    const rows = Object.values(copy.tables).reduce((n, t) => n + t.rows.length, 0);
    console.log(`✓ restauração: ${Object.keys(copy.tables).length} tabelas, ${rows} linhas, ${Object.keys(copy.files).length} arquivos; cópia ${t1 - t0} ms, restauração ${t3 - t2} ms; ${later.length} gravações posteriores listadas (volume sintético: não mede produção)`);
  } catch (e) { console.error(e); process.exitCode = 1; } finally { await lab.stop(); }
})();
