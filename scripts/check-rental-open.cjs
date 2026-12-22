/* eslint-disable @typescript-eslint/no-require-imports -- Playwright (NODE_PATH com playwright-core) */
// Locação sem data final, parcelas uma por vez e finalização, na demonstração (dados fictícios no navegador).
// Local: node scripts/check-rental-open.cjs | No ar: LIVE_BASE=https://www.frotaeasy.com.br node scripts/check-rental-open.cjs
const assert = require('node:assert/strict');
const { startEnv, chromium, CHROME, BASE: LOCAL } = require('./help/screenshots.cjs');
const BASE = process.env.LIVE_BASE || LOCAL;

(async () => {
  const local = process.env.LIVE_BASE ? null : await startEnv();
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/Sao_Paulo', locale: 'pt-BR' });
    await ctx.addCookies([{ name: 'fe_demo', value: 'rotasul', url: BASE }]);
    await ctx.addInitScript(() => {
      sessionStorage.setItem('locakar:demo-session', JSON.stringify({ email: 'demo@rotasul.exemplo' }));
      const get = Storage.prototype.getItem; // convites do tour não cobrem a tela
      Storage.prototype.getItem = function (k) { return String(k).startsWith('locakar:tour:v1:') ? JSON.stringify({ tours: {}, prompted: ['dashboard', 'rentals', 'vehicles', 'clients', 'payments'], welcome: 'later' }) : get.call(this, k); };
    });
    // Nada sai para o banco nem é gravado em servidor.
    await ctx.route('**/*', (r) => (/supabase\.co/.test(r.request().url()) || r.request().method() !== 'GET' ? r.abort() : r.continue()));
    const page = await ctx.newPage();
    page.setDefaultTimeout(60000);
    const shot = (n) => (process.env.SHOT ? page.screenshot({ path: `${process.env.SHOT}-${n}.png` }) : null);
    const modal = page.getByRole('dialog');
    const parcels = () => page.locator('li').filter({ has: page.getByRole('button', { name: /^Excluir parcela \d+$/ }) });

    await page.goto(`${BASE}/admin/rentals`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Nova locação' }).click();
    assert.equal(await modal.locator('#f-endDate').inputValue(), '');
    assert.equal(await modal.locator('#f-endTime').inputValue(), '');
    const client = await modal.locator('#f-clientId option').nth(1).textContent();
    await modal.locator('#f-clientId').selectOption({ index: 1 });
    await modal.locator('#f-vehicleId').selectOption({ index: 1 });
    await modal.locator('#f-weeklyRate').fill('700');
    await modal.getByText('As parcelas são criadas uma por vez').waitFor();
    await shot('form');
    await modal.getByRole('button', { name: 'Salvar' }).click();
    await modal.waitFor({ state: 'hidden' });
    const row = page.locator('tr').filter({ hasText: client }).filter({ hasText: 'sem data final' }).first();
    await row.click();
    await page.waitForURL('**/admin/rentals/*');
    await page.getByText('Sem data final (até finalizar)').waitFor();
    assert.equal(await parcels().count(), 1, 'nasce só a primeira');
    for (const [pay, total] of [[0, 2], [1, 3], [2, 4]]) {
      await parcels().nth(pay).locator('button').first().click();
      await page.waitForFunction((n) => [...document.querySelectorAll('button')].filter((b) => /^Excluir parcela \d+$/.test(b.getAttribute('aria-label') || '')).length === n, total);
    }
    await shot('parcelas');
    await page.getByRole('button', { name: 'Liberar veículo' }).click();
    assert.ok(await modal.getByLabel(/Cancelar 1 parcela/).isChecked());
    await shot('finalizar');
    await modal.getByRole('button', { name: 'Finalizar locação' }).click();
    await modal.waitFor({ state: 'hidden' });
    assert.equal(await parcels().count(), 4, 'finalizada não cria mais');
    assert.equal(await page.getByText('Cancelada', { exact: true }).count(), 1);
    assert.equal(await page.getByText('Sem data final (até finalizar)').count(), 0);
    console.log(`✓ Locação sem data final: nasce 1 parcela, a próxima nasce ao pagar, finalizar cancela a futura (${BASE})`);
  } finally {
    await browser?.close();
    local?.dev.kill();
    local?.supa.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
