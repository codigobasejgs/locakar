/* eslint-disable @typescript-eslint/no-require-imports -- executor com alias do projeto */
// Item 30: cache, limite de consumo, timeout, fonte fora do ar, sem dados e formato alterado. Sem rede.
const assert = require("node:assert/strict"), path = require("node:path");
const { createJiti } = require("jiti");
const src = path.resolve(__dirname, "../src") + "/";
const jiti = createJiti(__filename, { alias: { "server-only": path.resolve(__dirname, "../node_modules/server-only/empty.js"), "next/headers": path.resolve(__dirname, "fake-next-server.cjs"), "@/": src } });
(async () => {
  const { publicSource } = await jiti.import(src + "lib/server/public-sources.ts");
  const rows = new Map(), calls = [];
  const db = { from: () => ({ select: () => ({ eq: (_c, k) => ({ maybeSingle: async () => ({ data: rows.get(k) ?? null }) }) }), upsert: async (r) => { rows.set(r.key, { ...rows.get(r.key), ...r }); return {}; } }) };
  const net = (fn) => async (url) => { calls.push(url); return fn(); }, json = (v, status = 200) => () => new Response(JSON.stringify(v), { status });
  const T = Date.parse("2026-12-28T12:00:00Z"), ask = (s, p, fn, at = T) => publicSource(db, s, p, { fetch: net(fn), now: at });
  const a = await ask("municipios", "sp", json([{ nome: "CAMPINAS", codigo_ibge: "3509502" }]));
  assert.deepEqual([a.items, a.fetchedAt, a.stale], [[{ name: "CAMPINAS", code: "3509502" }], "2026-12-28T12:00:00.000Z", false]);
  await ask("municipios", "SP", () => { throw new Error("não deveria chamar"); }); assert.equal(calls.length, 1, "repetida usa o cache");
  await assert.rejects(ask("municipios", "XX", json([])), /inválida/); await assert.rejects(ask("cnpj", "1", json([])), /inválida/); assert.equal(calls.length, 1, "entrada inválida não consulta");
  await assert.rejects(ask("feriados", "2027", json({}, 429)), /manualmente/); await assert.rejects(ask("feriados", "2027", json([{ date: "2027-01-01", name: "x" }]), T + 3_600_000), /manualmente/);
  assert.equal(calls.length, 2, "limite de consumo: pausa sem insistir");
  assert.equal((await ask("feriados", "2027", json([{ date: "2027-01-01", name: "Confraternização" }, { quebrado: 1 }]), T + 7 * 3_600_000)).items.length, 1);
  const old = await ask("feriados", "2027", () => { throw new DOMException("t", "TimeoutError"); }, T + 60 * 86_400_000); assert.equal(old.stale, true, "fora do ar: mostra o último dado e avisa");
  await assert.rejects(ask("feriados", "2028", json([])), /manualmente/); await assert.rejects(ask("feriados", "2029", json({ novo: "formato" })), /manualmente/);
  console.log("✓ fontes públicas ok");
})().catch((e) => { console.error(e); process.exitCode = 1; });
