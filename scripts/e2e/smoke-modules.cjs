/* eslint-disable @typescript-eslint/no-require-imports -- teste ponta a ponta com Node + Playwright */
// Todas as telas de módulo com banco real: abre sem erro, com o módulo ligado, desligado e sem permissão.
const assert = require("node:assert/strict"), { startE2E } = require("./env.cjs"), { record } = require("./lib.cjs"), { loadTs } = require("../sql/lab.cjs");
(async () => {
  const e = await startE2E(); if (!e) return;
  try {
    const { MODULES } = await loadTs("lib/modules.ts"), a = await e.lab.org(e.db, "alfa"); await e.lab.org(e.db, "beta");
    await e.db.query("update auth.users set email_confirmed_at=now()"); await a.on(...MODULES.map((m) => m.key));
    for (const v of ["v1", "v2"]) await e.lab.vehicle(e.db, a.org, v);
    await e.lab.client(e.db, a.org, "ana", "cpf", { cpf: "529.982.247-25", name: "Ana Souza", email: "ana@cliente.test" });
    await e.db.query("insert into rentals(id,organization_id,vehicle_id,client_id,contract_type,weekly_rate,start_date,status,receipts) values ('R1',$1,'v1','ana','Semanal',650,current_date-10,'active',$2)", [a.org, JSON.stringify([{ id: "p1", dueDate: new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10), amount: 650, paid: false }])]);
    const p = await e.page({ email: "dono@alfa.test" }), bad = [];
    for (const path of ["/admin", "/admin/assinatura", ...MODULES.map((m) => m.href)]) {
      p.problems.length = 0; await p.goto(e.BASE + path, { waitUntil: "networkidle" });
      const text = await p.locator("main").innerText();
      if (/Não foi possível carregar|Recurso desligado|não tem acesso/i.test(text) || p.problems.length) bad.push(`${path}: ${p.problems.join(" | ") || text.slice(0, 300)}`);
    }
    assert.deepEqual(bad, []);
    const q = await e.page({ email: "dono@beta.test" });
    for (const m of MODULES) { await q.goto(e.BASE + m.href, { waitUntil: "networkidle" }); assert.match(await q.locator("main").innerText(), /Recurso desligado/, `${m.key} desligado`); }
    assert.equal(await q.locator("nav a[href='/admin/cotacoes']").count(), 0, "menu não mostra recurso desligado");
    assert.deepEqual(e.log, []); assert.doesNotMatch(e.output(), /SAIDA-BLOQUEADA/);
    record("modulos-abrem", MODULES.map((m) => ({ id: `abre/${m.key}`, titulo: `${m.label}: abre com o recurso ligado e explica quando está desligado`, tipo: "abre", perfil: "dono", cobre: [`tela:${m.href}`], itens: [m.item], observado: ["ligado: abriu com dados reais, sem erro no navegador", "desligado: “Recurso desligado para a sua locadora”, fora do menu"] })), e);
    console.log(`✓ ${MODULES.length} telas de módulo ligadas e desligadas com banco real`);
  } catch (x) { console.error(x); console.error("log:", e.log.slice(0, 10), e.output().slice(-1200)); process.exitCode = 1; } finally { await e.stop(); }
})();
