/* eslint-disable @typescript-eslint/no-require-imports -- teste SQL em Postgres real */
// Com os privilégios padrão do Supabase, nada criado pelas migrações novas pode ficar aberto além do que elas concedem.
const assert = require("node:assert/strict"), fs = require("node:fs"), { startLab } = require("./lab.cjs"), { M } = require("./saas-base.cjs");
(async () => {
  const lab = await startLab(); if (!lab) return;
  try {
    const last = fs.readdirSync(M).filter((f) => f.endsWith(".sql")).sort().filter((f) => f < "20261228").at(-1);
    const sql = `select r||' '||p.oid::regprocedure::text n from pg_proc p, unnest(array['anon','authenticated']) r where pronamespace='public'::regnamespace and prorettype<>'trigger'::regtype and has_function_privilege(r,p.oid,'execute') and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')
      union all select r||' '||c.relname||':'||pr from pg_class c, unnest(array['anon','authenticated']) r, unnest(array['select','insert','update','delete','truncate']) pr where relnamespace='public'::regnamespace and relkind in ('r','v') and has_table_privilege(r,c.oid,pr)`;
    const get = async (db) => new Set((await db.query(sql)).rows.map((x) => x.n));
    const before = await get((await lab.database("antes", { upTo: last })).db), explicit = await get((await lab.database("sem", { defaults: false })).db), real = await get((await lab.database("com")).db);
    const open = [...real].filter((x) => !explicit.has(x) && !before.has(x)).sort();
    assert.deepEqual(open, [], `abertos só pelo privilégio padrão:\n${open.join("\n")}`);
    // Visitante sem login: lista fechada do que as migrações novas liberam
    const anon = [...real].filter((x) => x.startsWith("anon ") && !before.has(x)).sort();
    console.log(`✓ privilégios: ${real.size} concessões conferidas; visitante recebeu ${anon.length} novas${anon.length ? `: ${anon.join(", ")}` : ""}`);
  } catch (e) { console.error(e); process.exitCode = 1; } finally { await lab.stop(); }
})();
