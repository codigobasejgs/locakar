/* eslint-disable @typescript-eslint/no-require-imports -- inventário executável com Node */
/**
 * Inventário das AÇÕES dentro das telas (botões, formulários, campos e links), lido do código com o compilador do TypeScript.
 * Cada ação tem o trecho exato que ela executa; scripts/e2e/coverage.cjs diz, pelo navegador, quais trechos rodaram em cada cenário.
 *   node scripts/actions.cjs [--json arquivo]
 */
const ts = require("typescript"), fs = require("node:fs"), path = require("node:path"), ROOT = path.resolve(__dirname, "..");
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? (x.name === "node_modules" ? [] : walk(path.join(d, x.name))) : [path.join(d, x.name)]));
const rel = (f) => path.relative(ROOT, f).replace(/\\/g, "/");
// Ação = muda algo ou pede algo. Campo = preenche. Interface = abrir/fechar, foco, teclado.
const KIND = (n) => (/^(onClick|onPress|onSubmit|onConfirm|onSave|onDone|onDelete|onRemove|onApply|onSelect|onPick|onAdd|onSend|onDrop|onAction|onCreate|onRetry|onLongPress|onToggle)$/.test(n) ? "acao" : /^(onChange|onChangeText|onValueChange|onCheckedChange|onInput)$/.test(n) ? "campo" : "interface");

function program(files, config) {
  const cfg = ts.readConfigFile(config, ts.sys.readFile), parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, path.dirname(config));
  return ts.createProgram(files, { ...parsed.options, noEmit: true, skipLibCheck: true });
}
/** Funções que o atributo executa. null = veio por parâmetro (a ação é contada em quem passou). */
function resolve(expr, checker, depth = 0) {
  if (!expr || depth > 6) return [];
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr)) return resolve(expr.expression, checker, depth + 1);
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr) || ts.isFunctionDeclaration(expr)) return [expr];
  if (ts.isConditionalExpression(expr)) return [...resolve(expr.whenTrue, checker, depth + 1), ...resolve(expr.whenFalse, checker, depth + 1)];
  if (ts.isBinaryExpression(expr)) return [...resolve(expr.left, checker, depth + 1), ...resolve(expr.right, checker, depth + 1)];
  if (ts.isCallExpression(expr)) { const inner = expr.arguments.flatMap((a) => resolve(a, checker, depth + 1)); if (inner.length) return inner; const d = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(expr.expression) ? expr.expression.name : expr.expression)?.declarations?.[0]; const f = d && (ts.isFunctionDeclaration(d) ? d : ts.isVariableDeclaration(d) ? resolve(d.initializer, checker, depth + 1)[0] : null); if (!f?.body) return []; const out = []; const visit = (n) => { if (ts.isReturnStatement(n) && n.expression) out.push(...resolve(n.expression, checker, depth + 1)); else if (n !== f && ts.isFunctionLike(n)) return; ts.forEachChild(n, visit); }; if (ts.isBlock(f.body)) visit(f.body); else out.push(...resolve(f.body, checker, depth + 1)); return out; }
  if (ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr)) {
    let s = checker.getSymbolAtLocation(ts.isIdentifier(expr) ? expr : expr.name); if (s && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
    const d = s?.declarations?.[0]; if (!d || d.getSourceFile().isDeclarationFile) return [];
    if (ts.isParameter(d) || (ts.isBindingElement(d) && (() => { let p = d.parent; while (ts.isBindingElement(p) || ts.isObjectBindingPattern(p) || ts.isArrayBindingPattern(p)) p = p.parent; return ts.isParameter(p); })())) return null;
    if (ts.isPropertySignature(d) || ts.isMethodSignature(d)) return null;
    if (ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)) return [d];
    if (ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d)) return resolve(d.initializer, checker, depth + 1);
    if (ts.isShorthandPropertyAssignment(d)) { const v = checker.getShorthandAssignmentValueSymbol(d)?.declarations?.[0]; return !v ? [] : ts.isFunctionDeclaration(v) ? [v] : ts.isVariableDeclaration(v) ? resolve(v.initializer, checker, depth + 1) : []; }
  }
  return [];
}
const clean = (s) => s.replace(/\s+/g, " ").trim().slice(0, 70);
function label(el, attrs) {
  const at = (n) => { const a = attrs.find((x) => ts.isJsxAttribute(x) && x.name.getText() === n); const i = a?.initializer; if (!i) return ""; if (ts.isStringLiteral(i)) return i.text; const e = i.expression; return !e ? "" : ts.isStringLiteralLike(e) ? e.text : ts.isTemplateExpression(e) ? e.getText().replace(/^`|`$/g, "").replace(/\$\{[^}]+\}/g, "…") : ts.isConditionalExpression(e) ? e.getText().replace(/\s+/g, " ") : ""; };
  const own = at("aria-label") || at("label") || at("accessibilityLabel") || at("title") || at("placeholder") || at("text"); if (own) return clean(own);
  const parts = []; const read = (n) => { if (ts.isJsxText(n)) { if (n.text.trim()) parts.push(n.text); } else if (ts.isJsxExpression(n) && n.expression) { const e = n.expression; if (ts.isStringLiteralLike(e)) parts.push(e.text); else if (ts.isConditionalExpression(e)) { for (const b of [e.whenTrue, e.whenFalse]) if (ts.isStringLiteralLike(b)) parts.push(b.text); else read(b); } else if (ts.isBinaryExpression(e)) read(e.right); else if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) parts.push(`{${e.getText()}}`); } else ts.forEachChild(n, read); };
  if (ts.isJsxElement(el)) el.children.forEach(read); return clean(parts.join(" ")) || clean(at("id") || at("name") || "");
}
function component(node) { for (let n = node; n; n = n.parent) { if (ts.isFunctionDeclaration(n) && n.name && /^[A-Z]/.test(n.name.text)) return n.name.text; if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && /^[A-Z]/.test(n.name.text)) return n.name.text; if (ts.isFunctionDeclaration(n) && !n.name) return "página"; } return "arquivo"; }

function extract() {
  const sets = [["painel e site", walk(path.join(ROOT, "src")).filter((f) => /\.tsx$/.test(f)), path.join(ROOT, "tsconfig.json"), path.join(ROOT, "src/app"), /page\.tsx$/], ["aplicativo", walk(path.join(ROOT, "apps/locatario")).filter((f) => /\.tsx$/.test(f) && !/[\\/](dist|\.expo)[\\/]/.test(f)), path.join(ROOT, "apps/locatario/tsconfig.json"), path.join(ROOT, "apps/locatario/app"), /\.tsx$/]], out = [], links = [];
  for (const [area, files, config, pages, isPage] of sets) {
    const prog = program(files, config), checker = prog.getTypeChecker(), graph = new Map(), key = (f) => path.resolve(f).toLowerCase();
    for (const sf of prog.getSourceFiles()) { if (sf.isDeclarationFile || /node_modules/.test(sf.fileName)) continue; const deps = []; const visit = (n) => { if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) deps.push(n.moduleSpecifier); else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) deps.push(n.arguments[0]); ts.forEachChild(n, visit); }; visit(sf); graph.set(key(sf.fileName), deps.map((d) => { const s = checker.getSymbolAtLocation(d)?.declarations?.find(ts.isSourceFile); return s && key(s.fileName); }).filter(Boolean)); }
    const screens = new Map(); // arquivo → telas que o usam
    for (const p of files.filter((f) => f.startsWith(pages) && isPage.test(f))) { const route = area === "aplicativo" ? "/locatario/" + rel(p).replace("apps/locatario/app/", "").replace(/\((auth|tabs)\)\//, "").replace(/\.tsx$/, "") : "/" + rel(p).replace(/^src\/app\/?/, "").replace(/\/?page\.tsx$/, ""), seen = new Set(), stack = [key(p)]; for (let d = path.dirname(p); area !== "aplicativo" && d.startsWith(pages); d = path.dirname(d)) { const l = path.join(d, "layout.tsx"); if (fs.existsSync(l)) stack.push(key(l)); } while (stack.length) { const f = stack.pop(); if (seen.has(f)) continue; seen.add(f); stack.push(...(graph.get(f) ?? [])); } for (const f of seen) { if (!screens.has(f)) screens.set(f, new Set()); screens.get(f).add(route); } }
    for (const f of files) {
      const sf = prog.getSourceFile(f), count = new Map(); if (!sf) continue; const where = [...(screens.get(key(f)) ?? [])].sort();
      const visit = (n) => {
        if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
          const attrs = n.attributes.properties, el = ts.isJsxOpeningElement(n) ? n.parent : n, tag = n.tagName.getText(sf), text = label(el, attrs), comp = component(n);
          for (const a of attrs) if (ts.isJsxAttribute(a)) {
            const name = a.name.getText(sf);
            if (/^on[A-Z]/.test(name) && a.initializer && ts.isJsxExpression(a.initializer) && a.initializer.expression) {
              const fns = resolve(a.initializer.expression, checker); if (fns === null) continue;
              const id0 = `${rel(f)}#${comp}/${tag}.${name}/${text || "sem rótulo"}`, k = (count.get(id0) ?? 0) + 1; count.set(id0, k);
              out.push({ id: `acao:${id0}${k > 1 ? `/${k}` : ""}`, area, telas: where, tipo: KIND(name), rotulo: text, elemento: tag, evento: name, componente: comp, arquivo: rel(f), linha: sf.getLineAndCharacterOfPosition(a.getStart(sf)).line + 1, trechos: fns.filter(Boolean).map((x) => { const s = x.getSourceFile(); return { arquivo: rel(s.fileName), de: s.getLineAndCharacterOfPosition(x.getStart(s)), ate: s.getLineAndCharacterOfPosition(x.getEnd()) }; }) });
            }
            if (name === "href" && a.initializer) { const e = ts.isStringLiteral(a.initializer) ? a.initializer : a.initializer.expression; links.push({ area, telas: where, arquivo: rel(f), linha: sf.getLineAndCharacterOfPosition(a.getStart(sf)).line + 1, rotulo: text, destino: e && ts.isStringLiteralLike(e) ? e.text : (e?.getText(sf) ?? "") }); }
          }
        }
        ts.forEachChild(n, visit);
      }; visit(sf);
    }
  }
  return { actions: out, links };
}
module.exports = { extract };
if (require.main === module) {
  const { actions, links } = extract(), n = (f) => actions.filter(f).length;
  console.log({ acoes: n((a) => a.tipo === "acao"), campos: n((a) => a.tipo === "campo"), interface: n((a) => a.tipo === "interface"), semTrecho: n((a) => !a.trechos.length), semTela: n((a) => !a.telas.length), links: links.length });
  const i = process.argv.indexOf("--json"); if (i > 0) fs.writeFileSync(process.argv[i + 1], JSON.stringify({ actions, links }, null, 1));
}
