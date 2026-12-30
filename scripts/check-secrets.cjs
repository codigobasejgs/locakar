/* eslint-disable @typescript-eslint/no-require-imports -- ferramenta Node sem dependências */
/**
 * Prevenção: recusa segredos em arquivos versionados. A saída nunca mostra o valor, só arquivo, linha e categoria.
 *   node scripts/check-secrets.cjs            → todos os arquivos versionados
 *   node scripts/check-secrets.cjs --staged   → só o que vai entrar no commit (usado pelo .githooks/pre-commit)
 * Falso positivo real: acrescente `secret-scan:allow` na mesma linha, com o motivo.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");

const RULES = [
  ["chave privada", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ["token GitHub", /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{30,})/],
  ["token Supabase", /\b(?:sbp_[a-f0-9]{30,}|sb_secret_[A-Za-z0-9_-]{16,})/],
  ["token Vercel", /\bvc[pa]_[A-Za-z0-9]{20,}/],
  ["chave Asaas", /\$aact_(?:prod|hmlg)_[A-Za-z0-9]{24,}/],
  ["chave InfinitePay", /\binchk_[A-Za-z0-9_-]{20,}/],
  ["chave de API", /\b(?:AIza[A-Za-z0-9_-]{30,}|re_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{24,}|AKIA[A-Z0-9]{16})\b/],
  ["JWT", /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/],
  ["senha em URL", /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@"'`${}]+:(?!\*{3}|\$\{|<)[^\s@/"'`${}]{6,}@/i],
  // Atribuição literal: SENHA=..., token: "...", senha do painel (`...`). Referência a variável de ambiente não casa.
  ["credencial literal", /\b(?:senha|password|passwd|secret|api[_-]?key|token)\b[^\n]{0,24}?[=:(]\s*["'`](?![^"'`]*(?:\$\{|process\.env|<|\*{3}))(?=[^"'`\s]{8,})(?=[^"'`]*[A-Za-z])(?=[^"'`]*\d)(?=[^"'`]*[^A-Za-z0-9"'`])[^"'`\s]+["'`]/i],
  ["variável com valor", /^\s*(?:export\s+)?[A-Z][A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY|API_KEY|SERVICE_ROLE)[A-Z0-9_]*\s*=\s*(?!["']?(?:\$|<|process\.env|sua|seu|exemplo|\.\.\.))["']?[^\s"'#]{12,}/],
];
// Dados de teste: valores que se declaram fictícios.
const SYNTHETIC = /fict[ií]ci|exemplo|example|demo-|fake|synthetic|\bteste?\b|\.test\b|placeholder|x{6,}|0{6,}|repeat\(/i;
const SKIP = /(^|\/)(package-lock\.json|node_modules\/)|^public\/(locatario|crlv|vendor)\/|\.(png|jpe?g|webp|ico|svg|woff2?|pdf|docx|xlsx|wasm|gz|mp4|traineddata)$/i;

function scan(text) {
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.length > 20000 || line.includes("secret-scan:allow")) return;
    for (const [kind, re] of RULES) {
      const m = re.exec(line);
      if (!m) continue;
      const weak = kind === "credencial literal" || kind === "variável com valor" || kind === "senha em URL" || kind === "chave Asaas";
      if (weak && SYNTHETIC.test(line)) continue;
      out.push({ line: i + 1, kind });
      break;
    }
  });
  return out;
}
module.exports = { scan };

if (require.main === module) {
  const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
  const staged = process.argv.includes("--staged");
  const files = git(...(staged ? ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"] : ["ls-files", "-z"])).split("\0").filter((f) => f && !SKIP.test(f));
  const hits = [];
  for (const f of files) {
    if (/(^|\/)\.env(\.|$)/.test(f) && !/\.env\.example$/.test(f)) hits.push({ f, line: 0, kind: "arquivo de ambiente versionado" });
    let text;
    try { text = staged ? git("show", `:${f}`) : fs.readFileSync(f, "utf8"); } catch { continue; }
    if (text.includes("\0")) continue;
    for (const h of scan(text)) hits.push({ f, ...h });
  }
  for (const h of hits) console.error(`${h.f}:${h.line} · ${h.kind} · valor oculto`);
  if (hits.length) { console.error(`\n${hits.length} possível(is) segredo(s). Remova o valor e use variável de ambiente.`); process.exit(1); }
  console.log(`✓ secrets: ${files.length} arquivos sem segredos`);
}
