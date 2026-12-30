/* eslint-disable @typescript-eslint/no-require-imports -- executor local dos testes */
/**
 * Roda todos os scripts/check-*. Um teste novo entra sozinho: basta criar o arquivo.
 * `--sql` inclui scripts/sql/*.cjs (exige o laboratório em NODE_PATH). `--json <arquivo>` grava o resultado.
 * `--e2e` inclui scripts/e2e/*.cjs (site de produção local + banco + navegador; compila uma vez).
 * Estados: passou, falhou, não executado (com motivo). Nada é ocultado.
 */
const fs = require("node:fs"), path = require("node:path"), { spawn } = require("node:child_process");
const dir = __dirname, args = process.argv.slice(2);
const files = fs.readdirSync(dir).filter((f) => /^check(-.*)?\.(ts|cjs)$/.test(f) && !["check-all.cjs", "check-tours.ts"].includes(f)); // check-tours.ts roda por check-help.cjs
// `x.cjs` ao lado de `x.ts` é o executor do próprio `x.ts`.
const list = files.filter((f) => !(f.endsWith(".ts") && files.includes(f.replace(/\.ts$/, ".cjs")))).map((f) => path.join(dir, f));
if (args.includes("--sql")) list.push(...fs.readdirSync(path.join(dir, "sql")).filter((f) => f.endsWith(".cjs") && !["saas-base.cjs", "lab.cjs"].includes(f)).map((f) => path.join(dir, "sql", f)));
const e2e = args.includes("--e2e") ? fs.readdirSync(path.join(dir, "e2e")).filter((f) => f.endsWith(".cjs") && !["env.cjs", "supabase-lab.cjs", "no-egress.cjs", "providers.cjs", "lib.cjs", "coverage.cjs", "ui.cjs"].includes(f)).map((f) => path.join(dir, "e2e", f)) : [];
list.push(...e2e);
const jiti = path.join(dir, "../node_modules/jiti/lib/jiti-cli.mjs");
const results = [], began = new Date().toISOString();
const run = (file) => new Promise((done) => {
  const name = path.relative(path.join(dir, ".."), file).replace(/\\/g, "/"), t = Date.now();
  let out = "";
  const p = spawn(process.execPath, file.endsWith(".ts") ? [jiti, file] : [file], { cwd: path.join(dir, ".."), windowsHide: true });
  const timer = setTimeout(() => { out += "\ntempo esgotado"; p.kill(); }, e2e.includes(file) ? 2_700_000 : 300_000);
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  p.on("exit", (code) => {
    clearTimeout(timer);
    // Código 2 = pré-requisito local ausente (ex.: laboratório de banco).
    const state = code === 0 ? "passou" : code === 2 ? "não executado" : "falhou";
    results.push({ name, state, ms: Date.now() - t, tail: state === "passou" ? undefined : out.trim().split("\n").slice(-14).join("\n") });
    console.log(`${{ passou: "✓", falhou: "✗", "não executado": "–" }[state]} ${name} (${Date.now() - t} ms)`);
    if (state === "falhou") console.log(results.at(-1).tail);
    done();
  });
});
(async () => {
const only = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--json");
const all = only.length ? list.filter((f) => only.some((o) => f.replace(/\\/g, "/").includes(o))) : [...list];
// Testes de navegador usam a mesma porta local: um por vez, depois dos demais.
const browser = all.filter((f) => /startEnv|startE2E|suite\(/.test(fs.readFileSync(f, "utf8"))), queue = all.filter((f) => !browser.includes(f));
await Promise.all(Array.from({ length: Number(process.env.CHECK_JOBS) || 6 }, async () => { while (queue.length) await run(queue.shift()); }));
for (const f of browser) { await run(f); if (e2e.includes(f) && !/previous-/.test(f)) process.env.E2E_BUILD = "0"; }
results.sort((a, b) => a.name.localeCompare(b.name));
const n = (s) => results.filter((r) => r.state === s).length;
console.log(`\n${n("passou")} passaram, ${n("falhou")} falharam, ${n("não executado")} não executados de ${results.length}`);
const out = args[args.indexOf("--json") + 1];
if (args.includes("--json")) fs.writeFileSync(out, JSON.stringify({ revisao: require("./e2e/lib.cjs").revision(), inicio: began, fim: new Date().toISOString(), maquina: `${process.platform} ${require("node:os").release()}, Node ${process.version}`, resultados: results }, null, 1) + "\n");
process.exitCode = n("falhou") ? 1 : 0;
})();
