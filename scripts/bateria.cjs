/* eslint-disable @typescript-eslint/no-require-imports -- executor local da bateria final */
/**
 * Bateria final: todos os comandos de verificação sobre o MESMO estado, com o resultado de cada um gravado.
 *   node scripts/bateria.cjs <pasta de saída> [nome do comando…]
 * Exige o laboratório em NODE_PATH; E2E_PREVIOUS aponta para a versão publicada. Comando sem pré-requisito fica "não executado", nunca "passou".
 * Grava comandos.json, resultados.json e evidencias/. Nada é publicado nem enviado.
 */
const fs = require("node:fs"), path = require("node:path"), { spawnSync } = require("node:child_process"), ROOT = path.resolve(__dirname, ".."), { revision } = require("./e2e/lib.cjs");
const OUT = path.resolve(process.argv[2] ?? "."), only = process.argv.slice(3), APP = path.join(ROOT, "apps/locatario"), LAB = process.env.BATERIA_LAB ?? ""; // LAB guarda os mapas do app
fs.mkdirSync(path.join(OUT, "evidencias"), { recursive: true });
const has = (p) => fs.existsSync(p), bundle = (d) => { const f = path.join(d, "_expo/static/js/web"); return has(f) ? fs.readdirSync(f).filter((x) => x.endsWith(".js")).sort().join() : ""; };
const STEPS = [
  ["segredos", "node scripts/check-secrets.cjs"], ["lint", "npm run lint"], ["tipos do site", "npx next typegen && npx tsc --noEmit -p ."], ["tipos do aplicativo", "npx tsc --noEmit -p .", { cwd: APP, need: path.join(APP, "node_modules") }],
  ["regras", "npm run check"], ["regras e banco", "npm run check:sql"], ["assinatura", "npm run check:signature"], ["ajuda: conteúdo", "npm run help:validate"], ["compilação do site", "npm run build"],
  ["compilação do aplicativo web", "npx expo export -p web --output-dir dist", { cwd: APP, need: path.join(APP, "node_modules"), env: { CI: "1", EXPO_NO_TELEMETRY: "1" }, after: () => { const a = bundle(path.join(APP, "dist")), b = bundle(path.join(ROOT, "public/locatario")); return a && a === b ? null : `pacote gerado (${a}) diferente do versionado (${b})`; } }],
  ["ajuda: tours no navegador", "npm run help:e2e"],
  ["regras, banco e navegador", `node scripts/check-all.cjs --sql --e2e --json "${path.join(OUT, "resultados.json")}"`, { env: { E2E_EVIDENCE: path.join(OUT, "evidencias") }, timeout: 3 * 36e5 }],
  ["espaços e conflitos no diff", "git diff --check HEAD"],
];
const file = path.join(OUT, "comandos.json"), old = only.length && has(file) ? JSON.parse(fs.readFileSync(file, "utf8")).comandos : [], done = [];
for (const [nome, comando, o = {}] of STEPS) {
  if (only.length && !only.some((x) => nome.includes(x))) { const k = old.find((c) => c.nome === nome); if (k) done.push(k); continue; }
  const at = Date.now(); let estado, detalhe = null;
  if (o.need && !has(o.need)) { estado = "não executado"; detalhe = `falta ${path.relative(ROOT, o.need)}`; } else {
    const r = spawnSync(comando, { cwd: o.cwd ?? ROOT, shell: true, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 28, timeout: o.timeout ?? 40 * 6e4, env: { ...process.env, ...(LAB ? { E2E_APP_MAPS: path.join(LAB, ".app-maps") } : {}), ...o.env } }), wrong = r.status === 0 ? o.after?.() ?? null : null, text = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim(), lines = text.split("\n");
    fs.mkdirSync(path.join(OUT, "logs"), { recursive: true }); fs.writeFileSync(path.join(OUT, "logs", `${nome.replace(/\W+/g, "-")}.log`), `${text}\n`); // saída inteira; o detalhe é só o resumo
    const failures = lines.filter((l) => /^\s*(✗|error)|error TS|not ok/i.test(l));
    estado = r.status === 0 && !wrong ? "passou" : "falhou"; if (estado !== "passou") detalhe = wrong ?? [...failures.slice(0, 20), ...lines.slice(-6)].join("\n").slice(0, 2500); else { const w = /(\d+) warnings?\)/.exec(r.stdout ?? ""); if (w) detalhe = `${w[1]} avisos`; }
  }
  done.push({ nome, comando, estado, ms: Date.now() - at, detalhe }); console.log(`${estado === "passou" ? "✓" : "✗"} ${nome} (${Math.round((Date.now() - at) / 1000)} s)${detalhe ? ` ${detalhe}` : ""}`);
  fs.writeFileSync(file, JSON.stringify({ revisao: revision(), fim: new Date().toISOString(), comandos: done }, null, 1) + "\n");
}
process.exitCode = done.some((c) => c.estado !== "passou") ? 1 : 0;
