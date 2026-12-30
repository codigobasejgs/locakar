/* eslint-disable @typescript-eslint/no-require-imports -- teste Node sem dependências */
// Item 01: marcador sintético é recusado, referência a variável passa e a saída nunca traz o valor.
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { scan } = require("./check-secrets.cjs");

// Montados em pedaços: este arquivo não pode conter um segredo completo.
const j = (...p) => p.join("");
const bad = [
  j("troque a senha do painel (`", "Locadora*", "2031`)"),
  j("RESEND_API_", "KEY=re_", "A1b2C3d4_", "Z9y8X7w6V5u4T3s2"),
  j("token: \"gh", "p_", "A".repeat(36), "\""),
  j("sb", "p_", "0123456789abcdef".repeat(3)),
  j("postgresql://postgres:", "Sup3rS3gredo", "@db.host.io:5432/postgres"),
  j("-----BEGIN ", "PRIVATE KEY-----"),
  j("inch", "k_", "Qw3rTy".repeat(6)),
];
for (const b of bad) assert.equal(scan(b).length, 1, "deveria recusar: " + scan(b).length);
for (const ok of ["RESEND_API_KEY=", "const k = process.env.RESEND_API_KEY;", "apikey: process.env.EVOLUTION_API_KEY!", "`EVOLUTION_API_KEY` no painel da Vercel", "password: \"demo-senha\"", "token: `${orgId}:${token}`", "PLATFORM_ASAAS_API_KEY=", "<p>Senha: mínimo de 8 caracteres</p>"])
  assert.deepEqual(scan(ok), [], ok);

// Ponta a ponta: repositório descartável, com o marcador no commit em preparação.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "secrets-"));
const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
git("init", "-q");
const run = () => spawnSync(process.execPath, [path.join(__dirname, "check-secrets.cjs"), "--staged"], { cwd: dir, encoding: "utf8" });
fs.writeFileSync(path.join(dir, "doc.md"), bad[0]); git("add", "doc.md");
let r = run();
assert.equal(r.status, 1);
assert.match(r.stderr, /doc\.md:1 · credencial literal · valor oculto/);
assert.ok(!r.stderr.includes("Locadora*"), "a saída não pode mostrar o valor");
fs.writeFileSync(path.join(dir, "doc.md"), "Use `RESEND_API_KEY` no provedor."); git("add", "doc.md");
r = run();
assert.equal(r.status, 0, r.stderr);
fs.writeFileSync(path.join(dir, ".env.local"), "A=1"); git("add", "-f", ".env.local");
assert.equal(run().status, 1, "arquivo de ambiente não entra");
fs.rmSync(dir, { recursive: true, force: true });
console.log("✓ secrets-prevention: marcador recusado, variável aceita, saída mascarada");
