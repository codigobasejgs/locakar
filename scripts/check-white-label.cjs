/* eslint-disable @typescript-eslint/no-require-imports -- executor em Node */
// A marca de uma locadora não pode sair em tela, mensagem ou documento de outra. Só o site da própria LOCAKAR e os valores de demonstração podem citá-la.
const fs = require("node:fs"), path = require("node:path"), ts = require("typescript"), ROOT = path.resolve(__dirname, "..");
const ALLOWED = [
  [/^src\/lib\/(pwa|whatsapp)\.ts$/, "site da LOCAKAR"],
  [/^src\/components\/landing\//, "site da LOCAKAR"], [/^src\/lib\/company\.ts$/, "dados da LOCAKAR"], [/^src\/app\/(layout|page)\.tsx$|^src\/app\/(robots|sitemap)\.ts$|^src\/app\/manifest\.webmanifest\//, "site da LOCAKAR"],
  [/^src\/components\/ui\/logo\.tsx$/, "logotipo do site da LOCAKAR"], [/^src\/hooks\/use-organization\.tsx$/, "locadora fictícia sem banco"], [/^src\/help\//, "conteúdo de ajuda"], [/^src\/lib\/server\/(asaas|selsyn-transport)\.ts$|^src\/lib\/selsyn-capabilities\.ts$/, "identificação técnica ao provedor"],
  [/^src\/lib\/server\/email\.ts$/, "endereço de remetente, trocado por EMAIL_FROM"], [/^src\/lib\/billing\.ts$/, "último recurso sem nome cadastrado"], [/^src\/components\/admin\/(pix-settings|vehicle-tracking-panel|whatsapp-connection)\.tsx$/, "exemplo de preenchimento ou rótulo de teste"], [/^src\/app\/assinar\//, "último recurso sem nome cadastrado"],
];
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(d, x.name)) : [path.join(d, x.name)])), bad = [];
for (const f of walk(path.join(ROOT, "src")).filter((x) => /\.tsx?$/.test(x))) {
  const rel = path.relative(ROOT, f).replace(/\\/g, "/"); if (ALLOWED.some(([re]) => re.test(rel))) continue;
  const sf = ts.createSourceFile(f, fs.readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (n) => { const t = ts.isStringLiteralLike(n) || ts.isJsxText(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) ? n.text : ts.isPropertyAccessExpression(n) && n.expression.getText(sf) === "COMPANY" ? "LOCAKAR" : ""; if (/LOCAKAR/.test(t) && !/^LOCAKAR_|locakar\.com\.br/.test(t)) bad.push(`${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}: ${t.trim().slice(0, 90)}`); ts.forEachChild(n, visit); };
  visit(sf);
}
if (bad.length) { console.error(`marca da LOCAKAR em texto de outras locadoras:\n${bad.join("\n")}`); process.exit(1); }
console.log("✓ marca: mensagens, telas e documentos usam a locadora dona dos dados");
