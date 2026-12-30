/* eslint-disable @typescript-eslint/no-require-imports -- apoio dos testes de navegador */
/**
 * Gestos comuns dos cenários do painel: abrir uma ação, preencher, enviar, conferir a recusa e a queda de internet.
 * Os campos das telas de módulo têm id `ma-<nome>`; caixas de marcar são achadas pelo texto, com "@" na frente.
 */
const ui = (t) => {
  const dialog = (p) => p.getByRole("dialog").last(), closed = (p) => p.getByRole("dialog").waitFor({ state: "hidden" });
  const toast = async (p, h) => { const e = p.locator("[data-sonner-toast]").filter({ hasText: h }).first(); await e.waitFor(); await e.evaluate((n) => n.setAttribute("data-visto", "1")).catch(() => {}); };
  const button = (scope, name) => scope.getByRole("button", { name, exact: typeof name === "string" }).first();
  const item = (p, text) => p.locator("main li").filter({ hasText: text }).first();
  /** Linha da lista com o texto e o botão pedidos (o mesmo nome aparece em mais de uma lista). */
  const row = (p, text, name) => p.locator("main li").filter({ hasText: text }).filter({ has: p.getByRole("button", { name, exact: typeof name === "string" }) }).first();
  const main = (p) => p.locator("main").innerText();
  const go = async (p, u) => { await p.goto(t.BASE + u, { waitUntil: "networkidle" }); };
  const form = async (p, vals = {}) => {
    const d = dialog(p); await d.waitFor();
    for (const [k, v] of Object.entries(vals)) {
      if (k[0] === "@") { await d.getByLabel(k.slice(1)).first().setChecked(v); continue; }
      const el = d.locator(`#ma-${k}`), kind = await el.evaluate((e) => (e.tagName === "SELECT" ? "select" : e.type));
      if (kind === "select") await el.selectOption(v); else if (kind === "file") await el.setInputFiles(v); else await el.fill(String(v));
    }
  };
  const send = (p) => dialog(p).locator("button[type=submit]").click();
  const alert = async (p) => { const a = dialog(p).getByRole("alert").first(); await a.waitFor(); return (await a.innerText()).replace(/\s+/g, " ").trim(); };
  /** Espera a tela terminar de reler: nenhum pedido aberto por 300 ms (o "networkidle" do navegador só vale para a carga da página). */
  const settle = async (p) => { await new Promise((r) => setTimeout(r, 120)); for (const end = Date.now() + 15000; Date.now() < end && (p.open.size || Date.now() - p.quiet < 300); ) await new Promise((r) => setTimeout(r, 60)); if (p.open.size) { console.log("  · pedido sem fim:", [...p.open].map((r) => `${r.method()} ${r.url().slice(0, 140)}`).join(" | ")); p.open.clear(); } };
  /** Abre `name`, preenche e envia. Com `fails`, exige a recusa e mantém a janela aberta. */
  const act = async (p, name, vals, { in: scope = p.locator("main"), fails, done } = {}) => {
    await button(scope, name).click(); await form(p, vals); await send(p);
    if (fails) { const m = await alert(p); t.assert.match(m, fails); return m; }
    if (done) await toast(p, done); await closed(p); await settle(p); return "";
  };
  /** `act` no botão da linha que tem o texto. */
  const on = (p, text, name, vals, opts = {}) => act(p, name, vals, { ...opts, in: row(p, text, name) });
  const cancel = async (p) => { await dialog(p).getByRole("button", { name: "Voltar" }).click(); await closed(p); };
  /** Mesma ação com a internet caindo no envio: mostra o erro, mantém o digitado, não grava; de novo, grava uma vez. */
  const flaky = async (p, name, vals, path, { in: scope = p.locator("main"), done } = {}) => {
    await button(scope, name).click(); await form(p, vals); p.net.fail = (u, r) => u.pathname.includes(path) && r.method() !== "GET"; await send(p); const message = await alert(p);
    for (const [k, v] of Object.entries(vals)) if (k[0] !== "@" && typeof v === "string" && !/[\\/]/.test(v)) t.assert.equal(await dialog(p).locator(`#ma-${k}`).inputValue(), v, `campo ${k} perdido na queda`);
    p.net.fail = null; await send(p); if (done) await toast(p, done); await closed(p); await settle(p); return message;
  };
  const download = async (p, click) => { const [d] = await Promise.all([p.waitForEvent("download"), click()]); return { name: d.suggestedFilename(), body: require("node:fs").readFileSync(await d.path()) }; };
  const clip = (p) => p.evaluate(() => navigator.clipboard.readText());
  return { dialog, closed, toast, button, item, row, on, main, go, form, send, alert, act, cancel, flaky, settle, download, clip };
};
module.exports = { ui };
