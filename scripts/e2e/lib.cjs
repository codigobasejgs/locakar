/* eslint-disable @typescript-eslint/no-require-imports -- apoio dos testes de navegador */
/**
 * Cenários com prova individual. Cada um tem um ID fixo, o que cobre (IDs do inventário), a proposta, a jornada e o que foi OBSERVADO.
 *   suite("nome", { providers: true }, async (t) => { await t.S("nome/cenario", { titulo, cobre: ["tela:/x"], itens: ["05"] }, async (ver) => { ...; ver("o que apareceu"); }); });
 * Grava <E2E_EVIDENCE>/<nome>.json com a revisão testada. Falha não interrompe os demais cenários e nunca vira sucesso.
 * Filtro: node scripts/e2e/<arquivo>.cjs texto-do-id. Capturas: SHOTS=<pasta>.
 */
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), os = require("node:os"), { execFileSync } = require("node:child_process");
const { startE2E, PASSWORD } = require("./env.cjs"), { watch } = require("./coverage.cjs"), ROOT = path.resolve(__dirname, "../..");
const git = (...a) => { try { return execFileSync("git", a, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
/** Revisão do código testado: o commit e se havia alteração fora da pasta de documentos. */
const revision = () => ({ commit: git("rev-parse", "HEAD"), limpa: !git("status", "--porcelain", "--", ".", ":!docs").length });

/** Rotas do projeto, para dizer QUAL rota de API e QUAL tela o cenário usou de verdade. */
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(d, x.name)) : [path.join(d, x.name)]));
const patterns = (() => { let all; return () => (all ??= walk(path.join(ROOT, "src/app")).filter((f) => /(page|route)\.tsx?$/.test(f)).map((f) => { const route = "/" + path.relative(path.join(ROOT, "src/app"), path.dirname(f)).replace(/\\/g, "/"); return { route: route === "/." ? "/" : route, api: /route\.ts$/.test(f), re: new RegExp(`^${route.replace(/\[\.\.\.[^\]]+\]/g, ".+").replace(/\[[^\]]+\]/g, "[^/]+")}/?$`) }; }).sort((a, b) => (a.route.match(/\[/g)?.length ?? 0) - (b.route.match(/\[/g)?.length ?? 0))); })();
const routeOf = (p, api) => patterns().find((x) => x.api === api && x.re.test(p === "/" ? "/." : p))?.route ?? patterns().find((x) => x.api === api && x.route === p)?.route;

/** Evidência de teste que não usa `suite`: uma linha por verificação, no mesmo formato. */
function record(name, rows, e) {
  if (!process.env.E2E_EVIDENCE) return; fs.mkdirSync(process.env.E2E_EVIDENCE, { recursive: true });
  const base = { titulo: "", tipo: "navegador", cobre: [], itens: [], jornada: null, perfil: null, legado: false, estado: "passou", observado: [], acoes: [], telas: [], apis: {} };
  fs.writeFileSync(path.join(process.env.E2E_EVIDENCE, `${name}.json`), JSON.stringify({ suite: name, arquivo: `scripts/e2e/${path.basename(process.argv[1])}`, revisao: revision(), inicio: null, fim: new Date().toISOString(), ambiente: { sistema: `${os.platform()} ${os.release()}`, node: process.version, navegador: e?.browser ? `${e.browser.browserType().name() === "chromium" ? "Chrome" : e.browser.browserType().name()} ${e.browser.version()}` : null, banco: "Postgres real descartável", provedores: e?.sim ? "simulados" : "desligados" }, falhaGeral: null, cenarios: rows.map((r) => ({ ...base, ...r })) }, null, 1) + "\n");
}

async function suite(name, opts, run) {
  const only = process.argv.slice(2).filter((x) => !x.startsWith("--")), e = await startE2E({ providers: true, ...opts }); if (!e) return;
  // Ler as ações do código trava este processo (medido: 38 a 76 s), que também responde pelo banco simulado: faz antes de abrir a primeira página.
  if (e.browser?.browserType().name() === "chromium") require("./coverage.cjs").actions();
  const { db, lab, BASE } = e, tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cenario-")), rows = [], pages = new Set(), started = new Date().toISOString(), used = new Map(), seenPages = new Set();
  // Chamadas às APIs, do navegador ou direto do teste: rota, método e o maior acerto obtido.
  const hit = (method, url, status) => { const u = new URL(url); if (!u.pathname.startsWith("/api/")) return; const x = routeOf(u.pathname, true); if (!x) return; const id = `${method} ${x}`; used.set(id, [...new Set([...(used.get(id) ?? []), status])].sort()); };
  const visit = (url) => { const u = new URL(url); if (u.pathname.startsWith("/locatario")) seenPages.add(`app:/locatario/${u.pathname.replace(/^\/locatario\/?/, "").replace(/\/$/, "") || "index"}`); else { const x = routeOf(u.pathname, false); if (x) seenPages.add(`tela:${x}`); } };
  const plain = globalThis.fetch; globalThis.fetch = async (input, init) => { const res = await plain(input, init), url = String(input?.url ?? input); if (url.startsWith(BASE)) hit(init?.method ?? "GET", url, res.status); return res; };
  const q = async (s, a = []) => (await db.query(s, a)).rows, one = async (s, a) => (await q(s, a))[0], done = new Set();
  const flush = async (p) => { for (const id of await p.taken()) done.add(id); };
  // Tela que se recarrega sozinha perde a contagem do que rodou antes: lê de tempos em tempos.
  let reading = false; const beat = setInterval(async () => { if (reading) return; reading = true; for (const p of [...pages]) await flush(p).catch(() => {}); reading = false; }, 600); beat.unref();
  // Service worker só onde o cenário precisa dele: o que passa por ele escapa da queda simulada.
  const page = async (o) => { const p = await e.page({ serviceWorkers: "block", ...o }); p.taken = await watch(p); pages.add(p); p.open = new Set(); p.quiet = Date.now(); const end = (r) => { p.open.delete(r); p.quiet = Date.now(); }; p.on("request", (r) => { p.open.add(r); p.quiet = Date.now(); }); p.on("requestfinished", end); p.on("requestfailed", end); p.on("response", (r) => { if (/\/api\//.test(r.url()) && /^https?:\/\/(localhost|127|www\.frotaeasy)/.test(r.url())) hit(r.request().method(), r.url(), r.status()); }); p.on("framenavigated", (f) => { if (f === p.mainFrame() && f.url().startsWith(BASE)) visit(f.url()); }); for (const m of ["goto", "reload", "close"]) { const f = p[m].bind(p); p[m] = async (...a) => { await flush(p); if (m === "close") pages.delete(p); return f(...a); }; } return p; };
  const http = async (uid, method, route, body) => { const r = await fetch(`${e.url}/rest/v1/${route}`, { method, headers: { authorization: `Bearer ${uid ? (await e.session(uid)).access_token : "chave-publica-local"}`, "content-type": "application/json", prefer: "return=representation" }, body: body === undefined ? undefined : JSON.stringify(body) }), x = await r.text(), j = x ? JSON.parse(x) : null; if (!r.ok) throw Object.assign(new Error(j?.message ?? r.status), { status: r.status }); return j; };
  const t = {
    e, db, lab, sim: e.sim, BASE, PASSWORD, q, one, page, tmp, day, assert, api: e.api,
    rest: http, as: (uid, fn, args = {}) => http(uid, "POST", `rpc/${fn}`, args),
    confirmAll: () => db.query("update auth.users set email_confirmed_at=now() where email_confirmed_at is null"),
    org: async (slug, mods = []) => { const o = await lab.org(db, slug); await t.confirmAll(); if (mods.length) await o.on(...mods); return o; },
    rental: (o, id, vehicle, client, extra = {}) => { const v = { id, organization_id: o.org ?? o, vehicle_id: vehicle, client_id: client, contract_type: "Semanal", weekly_rate: 650, start_date: day(-10), start_time: "09:00", end_date: day(20), end_time: "18:00", status: "active", receipts: "[]", ...extra }, k = Object.keys(v); return db.query(`insert into rentals(${k}) values (${k.map((_, i) => `$${i + 1}`)})`, Object.values(v)); },
    /** Assinatura com todos os recursos do plano. */
    plan: (org) => db.query("insert into subscriptions(organization_id,plan_id,current_period_end) select $1, id, now()+interval '20 days' from plans where (entitlements->'features'->>'tracking_selsyn')::boolean and (entitlements->'features'->>'advanced_reports')::boolean order by sort limit 1 on conflict (organization_id) do update set plan_id=excluded.plan_id, current_period_end=excluded.current_period_end", [org]),
    settings: (org, data) => db.query("insert into settings(organization_id,data) values ($1,$2) on conflict (organization_id) do update set data=settings.data || excluded.data", [org, data]),
    shot: async (p, n, full = true) => { if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await p.screenshot({ path: path.join(process.env.SHOTS, `${n}.png`), fullPage: full }); } },
    /** Espera um aviso de erro NOVO e devolve o texto. O aviso de um passo anterior ainda na tela não conta. */
    fault: async (p) => { const e = p.locator("[data-sonner-toast][data-type=error]:not([data-visto])").first(); await e.waitFor(); const x = (await e.innerText()).replace(/\s+/g, " ").trim(); await e.evaluate((n) => n.setAttribute("data-visto", "1")); return x; },
    clean: (p, allow = /^4\d\d /) => assert.deepEqual(p.problems.filter((x) => !allow.test(x)), [], "erro no navegador"),
    open: async (p, u, ready) => { await p.goto(BASE + u, { waitUntil: "networkidle" }); if (ready) await p.getByText(ready).first().waitFor(); return p.locator("main").innerText().catch(() => p.locator("body").innerText()); },
    until: async (fn, what = "condição", ms = 15000) => { for (const end = Date.now() + ms; ; ) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`tempo esgotado: ${what}`); await new Promise((r) => setTimeout(r, 150)); } },
    S: async (id, meta, fn) => {
      if (only.length && !only.some((x) => id.includes(x))) return;
      const at = Date.now(), seen = []; done.clear(); used.clear(); seenPages.clear(); for (const p of pages) await p.taken().catch(() => {}); e.sim && (t.mark = e.sim.calls.length);
      const row = { id, titulo: meta.titulo, tipo: meta.tipo ?? "navegador", cobre: meta.cobre ?? [], itens: meta.itens ?? [], jornada: meta.jornada ?? null, perfil: meta.perfil ?? null, legado: Boolean(meta.legado) };
      try { await fn((x) => seen.push(String(x).replace(/\s+/g, " ").trim().slice(0, 300))); if (!seen.length) throw new Error("cenário sem resultado observado"); row.estado = "passou"; } catch (x) { row.estado = "falhou"; row.erro = (x.stack ?? String(x)).slice(0, 1800); if (process.env.SHOTS) for (const [i, p] of [...pages].entries()) await p.screenshot({ path: path.join(process.env.SHOTS, `falha-${id.replace(/\W+/g, "-")}-${i}.png`) }).catch(() => {}); }
      if (row.erro) for (const p of pages) if (p.problems.length) console.error("  navegador:", p.problems.slice(-4));
      for (const p of pages) await flush(p).catch(() => {});
      Object.assign(row, { observado: seen, acoes: [...done].sort(), telas: [...seenPages].sort(), apis: Object.fromEntries([...used].sort()), ms: Date.now() - at }); rows.push(row);
      console.log(`${row.estado === "passou" ? "✓" : "✗"} ${id} ${meta.titulo} (${row.ms} ms, ${row.acoes.length} ações)`); if (row.erro) console.error(row.erro.split("\n").slice(0, 12).join("\n"));
      for (const p of [...pages]) await p.context().close().catch(() => {}); pages.clear();
    },
    /** Chamadas a provedor desde o início do cenário, aceitas ou não. */
    calls: (channel) => e.sim.calls.filter((c) => c.n > t.mark && (!channel || c.channel === channel)),
    /** Entregas simuladas desde o início do cenário. */
    sent: (channel) => e.sim.delivered(channel).filter((c) => c.n > t.mark),
  };
  let fatal = null;
  try {
    await run(t);
    if (!only.length) { assert.deepEqual(e.log, [], "erros inesperados no banco"); assert.doesNotMatch(e.output(), /SAIDA-BLOQUEADA/, "tentativa de saída para a internet"); if (e.sim) assert.deepEqual(e.sim.unknown(), [], "provedor sem simulação"); }
  } catch (x) { fatal = (x.stack ?? String(x)).slice(0, 2000); console.error(fatal); }
  const failed = rows.filter((r) => r.estado !== "passou").length; if (failed) console.error("servidor:", e.log.slice(0, 5), e.output().slice(-1200));
  if (process.env.E2E_EVIDENCE && !only.length) { fs.mkdirSync(process.env.E2E_EVIDENCE, { recursive: true }); fs.writeFileSync(path.join(process.env.E2E_EVIDENCE, `${name}.json`), JSON.stringify({ suite: name, arquivo: `scripts/e2e/${path.basename(process.argv[1])}`, revisao: revision(), inicio: started, fim: new Date().toISOString(), ambiente: { sistema: `${os.platform()} ${os.release()}`, node: process.version, navegador: e.browser ? `${e.browser.browserType().name() === "chromium" ? "Chrome" : e.browser.browserType().name()} ${e.browser.version()}` : null, banco: "Postgres real descartável", provedores: "simulados" }, falhaGeral: fatal, cenarios: rows }, null, 1) + "\n"); }
  clearInterval(beat); await e.stop(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`${name}: ${rows.length - failed} de ${rows.length} cenários passaram`); if (failed || fatal || !rows.length) process.exitCode = 1;
}
module.exports = { suite, record, revision, day };
