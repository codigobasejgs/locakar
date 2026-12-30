/* eslint-disable @typescript-eslint/no-require-imports -- ensaio local, dados sintéticos */
/**
 * As vinte migrações da entrega sobre um banco já em uso: aplicar, aplicar de novo, desfazer pelas instruções escritas e aplicar outra vez.
 * Prova: nenhuma linha antiga some nem muda de valor; repetir não duplica; cada instrução "Voltar" funciona; as consultas de MIGRACOES.md rodam.
 */
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), { startLab } = require("./lab.cjs"), { M } = require("./saas-base.cjs");
const all = fs.readdirSync(M).filter((f) => f.endsWith(".sql")).sort(), NEW = all.filter((f) => f >= "20261228"), LAST = all[all.indexOf(NEW[0]) - 1], sql = (f) => fs.readFileSync(M + f, "utf8"), day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
/** Corpo de uma função dentro de um arquivo de migração. */
const fn = (f, name) => { const s = sql(f), a = s.indexOf(`create or replace function public.${name}(`); assert.ok(a >= 0, name); return s.slice(a, s.indexOf("$$;", a) + 3); };

(async () => {
  const lab = await startLab(); if (!lab) return;
  try {
    const { db } = await lab.database("publicado", { upTo: LAST }), q = async (s, a = []) => (await db.query(s, a)).rows, apply = async (list) => { for (const f of list) try { await db.query(sql(f)); } catch (e) { e.message = `[${f}] ${e.message}`; throw e; } };
    assert.equal(NEW.length, 21, `migrações novas: ${NEW.length}`);

    // ---------- Banco em uso na versão publicada ----------
    const o = await lab.org(db, "antiga"), O = o.org; for (const n of [1, 2]) await lab.vehicle(db, O, `v${n}`, { weekly_rate: 650 }); await lab.client(db, O, "c1", "cpf", { cpf: "529.982.247-25" });
    await db.query("insert into rentals(id,organization_id,vehicle_id,client_id,contract_type,weekly_rate,start_date,status,receipts) values ('R1',$1,'v1','c1','Semanal',650,$2,'active',$3)", [O, day(-20), JSON.stringify([{ id: "p1", dueDate: day(-6), amount: 650, paid: true, amountPaid: 650 }, { id: "p2", dueDate: day(1), amount: 650, paid: false }])]);
    await db.query("insert into reservations(id,organization_id,client_id,vehicle_id,start_date,end_date,status) values ('S1',$1,'c1','v2',$2,$3,'confirmed')", [O, day(5), day(9)]); await db.query("insert into maintenance(id,organization_id,vehicle_id,date,description,amount) values ('M1',$1,'v2',$2,'Troca de óleo',200)", [O, day(-3)]); const cat = (await q("select (regexp_match(pg_get_constraintdef(oid), '''([a-z_]+)'''))[1] c from pg_constraint where conname like 'expenses%category%'"))[0]?.c ?? "other"; await db.query("insert into expenses(id,organization_id,date,description,category,amount) values ('E1',$1,$2,'Lavagem',$3,40)", [O, day(-3), cat]);
    const plan = (await q("select id, price_cents p, promo_price_cents pp from plans where promo_price_cents is not null order by highlight desc limit 1"))[0]; await db.query("insert into subscriptions(organization_id,plan_id,current_period_end) values ($1,$2,now()+interval '10 days') on conflict (organization_id) do update set plan_id=excluded.plan_id", [O, plan.id]); await db.query("insert into platform_invoices(organization_id,plan_id,amount_cents,provider,status,paid_at) values ($1,$2,$3,'asaas','paid',now()-interval '20 days')", [O, plan.id, plan.pp]);
    const tables = (await q("select table_name t from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1")).map((r) => r.t), cols = {}; for (const t of tables) cols[t] = (await q("select column_name c from information_schema.columns where table_schema='public' and table_name=$1", [t])).map((r) => r.c).filter((c) => c !== "updated_at"); // a marca da garantia toca a data de atualização dos planos
    const same = async (why) => { const now = await photo(); for (const t of tables) assert.deepEqual(now[t], before[t], `${why}: ${t}`); };
    /** Conteúdo das tabelas antigas, só nas colunas que elas já tinham. */
    const photo = async () => { const out = {}; for (const t of tables) out[t] = (await q(`select to_jsonb(x) j from (select ${cols[t].map((c) => `"${c}"`)} from public."${t}") x`)).map((r) => JSON.stringify(r.j)).sort(); return out; }, before = await photo(), filled = Object.values(before).filter((r) => r.length).length;

    // ---------- Aplicar e repetir ----------
    await apply(NEW); await same("aplicar mudou linha antiga"); const terms = () => q("select organization_id, version, price_cents, status, source from subscription_terms order by 1, 2"), t1 = await terms(); assert.deepEqual(t1.map((x) => [x.price_cents, x.status, x.source]), [[plan.pp, "active", "backfill"]]); assert.equal((await q("select type from maintenance"))[0].type, "other"); assert.equal((await q("select count(*)::int n from org_modules where enabled"))[0].n, 0);
    await apply(NEW); await same("repetir mudou linha antiga"); assert.deepEqual(await terms(), t1, "repetir duplicou condição contratada"); console.log(`✓ ${NEW.length} migrações aplicadas duas vezes: ${filled} tabelas com dados antigos sem nenhuma mudança; condição paga (R$ ${(plan.pp / 100).toFixed(2)}) derivada uma vez`);

    // ---------- Desfazer pelas instruções escritas ----------
    const undo = {
      "20261229170000": () => db.query(fn("20261228140000_modules_core.sql", "vehicle_occupancy")),
      "20261229160000": () => db.query("drop trigger unit_from_return on public.rentals; drop function public.unit_from_return();"),
      "20261229150000": () => db.query(fn("20261228150000_sales_operation.sql", "deposit_move")),
      "20261229140000": () => db.query("drop trigger km_from_change on public.rental_changes; drop trigger km_from_transfer on public.vehicle_transfers; drop trigger km_from_rental on public.rentals; drop function public.km_from_move(), public.km_from_rental(), public.note_km(uuid, text, integer, timestamptz, text, text);"),
      "20261229130000": () => db.query(sql("20261229130000_tenant_profile_active_org.sql").replace(/where[\s\S]*?;/, "where c.user_id = (select auth.uid());")),
      "20261229120000": () => db.query("drop trigger zy_schedule_off_guard on public.reservations; drop function public.schedule_off_guard();"),
      "20261229110000": () => db.query("drop function public.prepare_rollback(boolean);"),
      "20261229100000": () => db.query("drop trigger platform_invoice_price_guard on public.platform_invoices;"),
      "20261228120000": () => db.query("drop trigger zz_expense_maintenance_org on public.expenses; alter table public.expenses drop column maintenance_id; alter table public.fines drop column paid_by;"),
    };
    // As instruções do cabeçalho precisam ser as mesmas testadas aqui.
    for (const [f, text] of [["20261229140000_km_from_moves.sql", "drop trigger km_from_rental"], ["20261229160000_return_unit.sql", "drop trigger unit_from_return"], ["20261229120000_schedule_off_guard.sql", "drop trigger zy_schedule_off_guard"], ["20261229100000_price_guard.sql", "drop trigger platform_invoice_price_guard"]]) assert.ok(sql(f).split("begin;")[0].includes(text), f);
    for (const [k, f] of Object.entries(undo)) try { await f(); } catch (e) { e.message = `[desfazer ${k}] ${e.message}`; throw e; }
    await same("desfazer mexeu em dado antigo"); await db.query("insert into reservations(id,organization_id,client_id,vehicle_id,start_date,end_date,status) values ('S2',$1,'c1','v2',$2,$3,'confirmed')", [O, day(20), day(22)]); await assert.rejects(db.query("insert into reservations(id,organization_id,client_id,vehicle_id,start_date,end_date,status) values ('S3',$1,'c1','v2',$2,$3,'confirmed')", [O, day(21), day(23)]), "a regra antiga por dia continua"); await db.query("delete from reservations where id='S2'");
    await apply(NEW); await same("repetir mudou linha antiga"); assert.deepEqual(await terms(), t1); console.log(`✓ ${Object.keys(undo).length} instruções de voltar atrás executadas e a lista aplicada de novo`);

    // ---------- Consultas de conferência do documento ----------
    const doc = path.join(__dirname, "../../docs/entrega-frota-easy/MIGRACOES.md"), block = fs.existsSync(doc) ? fs.readFileSync(doc, "utf8").match(/```sql\r?\n([\s\S]*?)```/) : null; assert.ok(block, "consultas de conferência"); const checks = block[1].split(";").map((s) => s.replace(/--.*/g, "").trim()).filter(Boolean); for (const s of checks) { assert.match(s, /^select/i); await q(s); } await same("repetir mudou linha antiga"); console.log(`✓ ${checks.length} consultas de conferência rodam e não gravam`);
  } finally { await lab.stop(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
