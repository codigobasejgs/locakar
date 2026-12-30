/* eslint-disable @typescript-eslint/no-require-imports -- teste ponta a ponta com Node + Playwright */
// App do locatário (versão web servida em /locatario), na demonstração: direitos, vistoria com foto que sobrevive à recarga.
const assert = require("node:assert/strict"), path = require("node:path"), { startE2E } = require("./env.cjs"), { record } = require("./lib.cjs");
(async () => {
  const e = await startE2E(); if (!e) return;
  try {
    for (const [slug, width] of [["rotasul", 360], ["viaexpress", 768]]) {
      const p = await e.page({ width, height: 800, serviceWorkers: "block" }); await p.context().addCookies([{ name: "fe_demo", value: slug, url: e.BASE }]);
      const shot = (n) => (process.env.SHOTS ? p.screenshot({ path: path.join(process.env.SHOTS, `app-${n}-${width}.png`), fullPage: true }) : null), fits = async (n) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${n}: rolagem lateral`);
      await p.goto(`${e.BASE}/locatario/direitos`, { waitUntil: "networkidle" }); await p.getByText("Contestar parcela").first().waitFor(); await p.getByText("Seus dados pessoais").waitFor(); await fits("direitos"); await shot("direitos");
      await p.getByRole("button", { name: "Contestar parcela" }).first().click(); await p.getByLabel("O que está errado nesta parcela?").fill("Já paguei esta semana"); await p.getByRole("button", { name: "Enviar" }).click(); await p.getByText("Modo demonstração").first().waitFor();
      await p.goto(`${e.BASE}/locatario/vistoria?kind=return`, { waitUntil: "networkidle" }); await p.getByRole("button", { name: "Continuar" }).click(); await p.getByLabel("Quilometragem no painel").fill("45230").catch(() => p.locator("input").first().fill("45230")); await p.getByRole("button", { name: "Continuar" }).click(); await p.getByRole("radio").last().click(); await p.getByRole("button", { name: "Continuar" }).click(); for (const r of await p.getByRole("radio", { name: /: OK$/ }).all()) await r.click(); await p.getByRole("button", { name: "Continuar" }).click();
      const [chooser] = await Promise.all([p.waitForEvent("filechooser"), p.getByRole("button", { name: /^Escolher da galeria/ }).first().click()]); await chooser.setFiles(path.join(__dirname, "../../public/vehicles/fiat-mobi.jpg")); await p.locator("[aria-label^='Foto: ']").first().waitFor(); await fits("vistoria"); await shot("vistoria");
      const saved = () => p.evaluate(() => new Promise((ok) => { const r = indexedDB.open("fe-fotos"); r.onsuccess = () => { const q = r.result.transaction("fotos").objectStore("fotos").getAllKeys(); q.onsuccess = () => ok(q.result); }; })); assert.deepEqual((await saved()).map((k) => k.split("/")[0]), ["foto:demo"], "guardada na área da conta");
      assert.equal(await p.evaluate(async () => (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => r.url)))).flat().filter((u) => /foto|blob/.test(u)).length), 0, "foto fora do cache público");
      await p.reload({ waitUntil: "networkidle" }); for (let i = 0; i < 4; i++) await p.getByRole("button", { name: "Continuar" }).click(); const img = p.locator("[aria-label^='Foto: '] img, img[alt^='Foto: '], [aria-label^='Foto: ']").first(); await img.waitFor(); assert.equal(await p.getByText("não está mais neste aparelho").count(), 0, "foto continua depois de recarregar");
      await p.locator("[aria-label^='Remover foto']").first().click(); assert.deepEqual(p.problems.filter((x) => !/^4\d\d /.test(x)), []); await p.context().close();
    }
    record("app-demonstracao", [{ id: "app-demonstracao/direitos-vistoria", titulo: "Aplicativo na demonstração: direitos, contestação e vistoria com foto que sobrevive à recarga", perfil: "locatário da demonstração", cobre: ["app:/locatario/direitos", "app:/locatario/vistoria"], itens: ["07", "17"], observado: ["contestar na demonstração avisa que nada é gravado", "foto fica na área da conta, fora do cache público, e continua depois de recarregar", "sem rolagem lateral em 360 e 768"] }], e);
    console.log("✓ app do locatário: direitos, contestação e vistoria com foto guardada por conta");
  } catch (x) { console.error(x); process.exitCode = 1; } finally { await e.stop(); }
})();
