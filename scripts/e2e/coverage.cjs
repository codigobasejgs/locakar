/* eslint-disable @typescript-eslint/no-require-imports -- apoio dos testes de navegador */
/** Quais ações do código (scripts/actions.cjs) rodaram de verdade no navegador, por cenário. Usa a contagem de funções do Chrome e os mapas do build de teste. */
const fs = require("node:fs"), path = require("node:path"), ROOT = path.resolve(__dirname, "../..");
const { AnyMap, originalPositionFor } = require("@jridgewell/trace-mapping");
let ACTIONS = null;
function actions() {
  if (ACTIONS) return ACTIONS;
  const list = require("../actions.cjs").extract().actions, byFile = new Map();
  for (const a of list) for (const t of a.trechos) { if (!byFile.has(t.arquivo)) byFile.set(t.arquivo, []); byFile.get(t.arquivo).push({ id: a.id, ...t }); }
  return (ACTIONS = { list, byFile });
}
const maps = new Map();
/** Endereço servido → texto e mapa no disco. null = arquivo sem mapa. */
function chunk(url, root) {
  const p = decodeURIComponent(new URL(url).pathname); if (maps.has(p)) return maps.get(p);
  const file = p.startsWith("/_next/static/") ? path.join(root, ".next/static", p.slice(14)) : p.startsWith("/locatario/_expo/") ? path.join(root, "public", p) : null; if (!file || !fs.existsSync(file)) { maps.set(p, null); return null; }
  const text = fs.readFileSync(file, "utf8"), named = text.slice(-300).match(/sourceMappingURL=([\w.~-]+\.map)/)?.[1], map = (p.startsWith("/locatario/") ? path.join(process.env.E2E_APP_MAPS || path.join(ROOT, ".app-maps"), `${path.basename(file)}.map`) : named ? path.join(path.dirname(file), named) : `${file}.map`);
  let out = null;
  if (fs.existsSync(map)) { const starts = [0]; for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1); out = { starts, trace: new AnyMap(JSON.parse(fs.readFileSync(map, "utf8"))), hits: new Map(), app: p.startsWith("/locatario/") }; }
  maps.set(p, out); return out;
}
const local = (s, app) => { const x = String(s ?? "").replace(/\\/g, "/"); if (/node_modules/.test(x)) return null; if (app) return `apps/locatario/${x.replace(/^\/+/, "")}`; const i = x.search(/(^|\/)src\//); return i < 0 ? null : x.slice(x[i] === "/" ? i + 1 : i); };
function find(c, offset) {
  if (c.hits.has(offset)) return c.hits.get(offset);
  let lo = 0, hi = c.starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (c.starts[m] <= offset) lo = m; else hi = m - 1; }
  const o = originalPositionFor(c.trace, { line: lo + 1, column: offset - c.starts[lo] }), file = o.source && local(o.source, c.app), ids = [];
  if (file) for (const t of actions().byFile.get(file) ?? []) { const l = o.line - 1, after = l > t.de.line || (l === t.de.line && o.column >= t.de.character), before = l < t.ate.line || (l === t.ate.line && o.column <= t.ate.character); if (after && before) ids.push(t.id); }
  c.hits.set(offset, ids); return ids;
}
/** Liga a contagem numa página. `take()` devolve as ações executadas desde a última leitura. */
async function watch(page, root = ROOT) {
  if (page.context().browser().browserType().name() !== "chromium") return async () => new Set(); // só o Chrome conta funções
  const cdp = await page.context().newCDPSession(page); await cdp.send("Profiler.enable"); await cdp.send("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
  return async () => { const ids = new Set(); let r; try { r = await cdp.send("Profiler.takePreciseCoverage"); } catch { return ids; } for (const s of r.result) { if (!/^https?:/.test(s.url)) continue; const c = chunk(s.url, root); if (!c) continue; for (const f of s.functions) if (f.ranges[0].count > 0) for (const id of find(c, f.ranges[0].startOffset)) ids.add(id); } return ids; };
}
module.exports = { watch, actions };
