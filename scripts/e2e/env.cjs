/* eslint-disable @typescript-eslint/no-require-imports -- ambiente local de testes ponta a ponta */
/** Sobe Supabase local + build de produção do site apontando para ele + navegador. E2E_BUILD=0 reaproveita o build. */
const path = require("node:path"), fs = require("node:fs"), { spawn, spawnSync } = require("node:child_process");
const { startSupabase, PASSWORD, SERVICE, ANON } = require("./supabase-lab.cjs"), { startProviders, fakeKeys } = require("./providers.cjs");
// E2E_ROOT: outra árvore do site (ex.: a versão publicada) sobre o esquema novo.
const ROOT = process.env.E2E_ROOT ? path.resolve(process.env.E2E_ROOT) : path.resolve(__dirname, "../.."), SUPA = Number(process.env.E2E_SUPA_PORT || 54361), PORT = Number(process.env.E2E_PORT || 3198);
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

/** `providers`: liga e-mail, WhatsApp, Asaas e push com credenciais fictícias apontando para o simulador. `supabase`: reaproveita um banco já no ar (dois sites, um banco). */
async function startE2E({ browser: withBrowser = true, providers = false, supabase = null, root = ROOT, port = PORT, sim: given = null } = {}) {
  const ROOT = root, NEXT = path.join(root, "node_modules/next/dist/bin/next"), PORT = port, BASE = `http://localhost:${port}`;
  // E2E_BROWSER=firefox|webkit usa o navegador que o playwright-core já tiver na máquina; o padrão é o Chrome instalado (ou CHROME_PATH).
  const kind = process.env.E2E_BROWSER || "chromium"; let engine;
  if (withBrowser) { try { engine = require("playwright-core")[kind]; if (!fs.existsSync(kind === "chromium" ? CHROME : engine.executablePath())) throw 0; } catch { console.log(`• Navegador indisponível (${kind}): NÃO EXECUTADO`); process.exitCode = 2; return null; } }
  const supa = supabase ?? (await startSupabase({ port: SUPA }));
  if (!supa) return null;
  // Só as variáveis do teste: nada de chave real herdada do terminal.
  const keep = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/SUPABASE|ASAAS|INFINITE|EVOLUTION|RESEND|OPENAI|GEMINI|SELSYN|VAPID|EXPO|VERCEL|GOOGLE|AUTENTIQUE|TOKEN|SECRET|API_KEY/i.test(k)));
  const env = { ...keep, NEXT_TELEMETRY_DISABLED: "1", E2E_MAPS: "1", NEXT_PUBLIC_SUPABASE_URL: supa.url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: ANON, SUPABASE_SECRET_KEY: SERVICE, NEXT_PUBLIC_SITE_URL: BASE, CRON_SECRET: "cron-local", APP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") };
  const sim = given ?? (providers ? await startProviders() : null);
  if (sim) Object.assign(env, fakeKeys(), { E2E_PROVIDERS: sim.url });
  let app, out = "";
  const stop = async () => { try { if (app?.pid) { if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" }); else app.kill(); } } catch { /* já parado */ } if (!given) await sim?.stop(); if (!supabase) await supa.stop(); };
  try {
    if (process.env.E2E_BUILD !== "0" || !fs.existsSync(path.join(ROOT, ".next/e2e.ok"))) {
      // Assíncrono: páginas estáticas leem o Supabase local, que roda neste mesmo processo.
      let text = ""; const b = spawn(process.execPath, ["--require", path.join(__dirname, "no-egress.cjs"), NEXT, "build"], { cwd: ROOT, env, windowsHide: true });
      b.stdout.on("data", (d) => (text += d)); b.stderr.on("data", (d) => (text += d));
      if (await new Promise((r) => b.on("exit", r))) throw new Error(`build falhou:\n${text.slice(-3000)}`);
      fs.writeFileSync(path.join(ROOT, ".next/e2e.ok"), supa.url);
    }
    app = spawn(process.execPath, ["--require", path.join(__dirname, "no-egress.cjs"), NEXT, "start", "-H", "127.0.0.1", "-p", String(PORT)], { cwd: ROOT, env, windowsHide: true });
    app.stdout.on("data", (d) => (out += d)); app.stderr.on("data", (d) => (out += d));
    for (let i = 0; ; i++) { try { if ((await fetch(`${BASE}/robots.txt`)).ok) break; } catch { /* subindo */ } if (i > 90 || app.exitCode != null) throw new Error(`site não subiu: ${out.slice(-1500)}`); await new Promise((r) => setTimeout(r, 500)); }
  } catch (e) { await stop(); throw e; }
  const browser = withBrowser ? await engine.launch(kind !== "chromium" ? {} : { executablePath: CHROME, args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"] }) /* redirecionamento também não sai da máquina */ : null;
  const seen = (Storage) => { const get = Storage.prototype.getItem; Storage.prototype.getItem = function (k) { return String(k).startsWith("locakar:tour:v1:") ? JSON.stringify({ tours: {}, prompted: [], welcome: "done" }) : get.call(this, k); }; };
  /** Página nova; com `email`, já logada no painel. Pedido para fora do ambiente é bloqueado e registrado. */
  async function page({ email, width = 1280, height = 900, theme = "dark", ...ctxOpts } = {}) {
    const ctx = await browser.newContext({ viewport: { width, height }, locale: "pt-BR", timezoneId: "America/Sao_Paulo", ...ctxOpts }), problems = [];
    const net = { down: false, fail: null };
    // `p.net.fail(url, pedido)` devolve true para derrubar só aquele pedido.
    await ctx.route("**/*", (r) => net.fail?.(new URL(r.request().url()), r.request()) ? r.abort("internetdisconnected") : (/^(https?:\/\/(localhost|127\.0\.0\.1)|data:|blob:)/.test(r.request().url()) ? r.continue() : r.abort()));
    // Aplicativo: o endereço de produção embutido no pacote é atendido pelo ambiente local. `p.net.down` simula falta de internet.
    await ctx.route(/^https:\/\/([a-z0-9]+\.supabase\.co|www\.frotaeasy\.com\.br\/api)\//, async (r) => { const u = new URL(r.request().url()); if (net.down || net.fail?.(u, r.request())) return r.abort("internetdisconnected"); const res = await r.fetch({ url: `${u.host.endsWith("supabase.co") ? supa.url : BASE}${u.pathname}${u.search}`, maxRedirects: 0 }).catch(() => null); return res ? r.fulfill({ response: res }) : r.abort(); });
    await ctx.addInitScript(`(${seen})(window.Storage); document.addEventListener("DOMContentLoaded", () => { const s = document.createElement("style"); s.textContent = "aside.tour-pop{display:none!important}"; document.head.append(s); }); try { localStorage.setItem("locakar-admin-theme", ${JSON.stringify(theme)}); ${theme === "light" ? `localStorage.setItem("locakar:theme_mode", '"light"')` : ""} } catch {}`);
    const p = await ctx.newPage(); p.setDefaultTimeout(40000); p.setDefaultNavigationTimeout(90000); // máquina carregada: a primeira página espera o servidor aquecer
    p.on("pageerror", (e) => problems.push(e.message)); p.on("response", async (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, "").slice(0, 160)} ${(await r.text().catch(() => "")).slice(0, 200)}`); }); p.on("console", (m) => { if (m.type() === "error" && !/WebSocket|realtime|ERR_FAILED|net::|Failed to load resource/.test(m.text())) problems.push(m.text().slice(0, 300)); });
    p.problems = problems; p.net = net;
    if (email) { await p.goto(`${BASE}/admin/login`, { waitUntil: "networkidle" }); await p.fill("#email", email); await p.fill("#password", PASSWORD); await p.click("button[type=submit]"); await p.waitForURL((u) => !u.pathname.endsWith("/login")); await p.waitForLoadState("networkidle"); /* sair no meio da carga faz a interceptação do Playwright perder pedidos da página seguinte (medido: 7 em 55; sem interceptação, 0 em 50) */ }
    return p;
  }
  /** Chamada direta às APIs com a sessão de alguém (app do locatário). */
  const api = async (uid, route, init = {}) => { const s = await supa.session(uid), r = await fetch(`${BASE}${route}`, { method: init.body ? "POST" : "GET", headers: { authorization: `Bearer ${s.access_token}`, "content-type": "application/json", ...init.headers }, body: init.body ? JSON.stringify(init.body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  return { ...supa, supa, sim, browser, page, api, BASE, output: () => out, async stop() { await browser?.close().catch(() => {}); await stop(); } };
}
module.exports = { startE2E, PASSWORD };
