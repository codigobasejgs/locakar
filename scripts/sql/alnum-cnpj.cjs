/* eslint-disable @typescript-eslint/no-require-imports -- teste SQL offline */
// Item 03: assinatura com CPF, CNPJ numérico e alfanumérico; documentos distintos nunca se confundem.
const { startLab } = require("./lab.cjs");
const assert = require("node:assert/strict");
(async () => {
  const lab = await startLab();
  if (!lab) { process.exitCode = 2; return; }
  try {
    const { db } = await lab.database("cnpj");
    const one = async (s, p) => (await db.query(s, p)).rows[0];
    const norm = async (v) => (await one("select public.doc_norm($1) d", [v])).d;
    assert.deepEqual([await norm("12.abc.345/01de-35"), await norm("529.982.247-25"), await norm("11.222.333/0001-81"), await norm(null)], ["12ABC34501DE35", "52998224725", "11222333000181", ""]);
    const o = (await one("insert into organizations(slug,name,status) values ('cnpj','CNPJ','active') returning id")).id;
    await db.query("insert into clients(id,organization_id,name,cpf,phone) values ('c1',$1,'Empresa','12.ABC.345/01DE-35','11999990000')", [o]);
    const cols = (await db.query("select column_name, is_nullable, column_default, data_type from information_schema.columns where table_schema='public' and table_name='contracts'")).rows;
    const need = cols.filter((c) => c.is_nullable === "NO" && !c.column_default).map((c) => c.column_name);
    const contract = async (doc, n) => {
      const token = String(n).repeat(40), id = `ct${n}`;
      const base = { id, organization_id: o, rental_id: null, token, client_name: "Empresa", client_cpf: doc, content: "x", content_hash: "h", status: "pending", company_name: "L", company_cnpj: "x" };
      const v = Object.fromEntries(Object.entries(base).filter(([k]) => cols.some((c) => c.column_name === k)));
      for (const k of need) if (v[k] == null) v[k] = cols.find((c) => c.column_name === k).data_type === "date" ? "2026-12-28" : `x${n}`;
      const ks = Object.keys(v);
      await db.query("set session_replication_role = replica");
      await db.query(`insert into contracts(${ks}) values (${ks.map((_, i) => `$${i + 1}`)})`, ks.map((k) => v[k]));
      await db.query("set session_replication_role = origin");
      return token;
    };
    const sign = (token, doc) => db.query("select public.sign_contract($1,'Fulano de Tal',$2,$3,$4,'127.0.0.1','teste') r", [token, doc, "data:image/png;base64,AAAA", `data:image/jpeg;base64,${"A".repeat(2500)}`]);
    const t1 = await contract("12.ABC.345/01DE-35", 1);
    await assert.rejects(sign(t1, "12.345/01-35"), /não confere/, "sem as letras é outro documento");
    await assert.rejects(sign(t1, "12.XYZ.345/01DE-35"), /não confere/);
    await sign(t1, "12abc34501de35");
    assert.equal((await one("select signed_cpf c from contracts where token=$1", [t1])).c, "12.ABC.345/01DE-35");
    await sign(await contract("11.222.333/0001-81", 2), "11222333000181");
    await sign(await contract("529.982.247-25", 3), "52998224725");
    await assert.rejects(sign(await contract("", 4), ""), /não confere/, "documento vazio não assina");
    console.log("✓ CNPJ alfanumérico no banco ok");
  } finally { await lab.stop(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
