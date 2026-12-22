/* eslint-disable @typescript-eslint/no-require-imports -- Playwright com o ambiente local de testes da ajuda */
const assert = require('node:assert/strict');
const { FAKE, startEnv, chromium, CHROME, adminRoutes, login, BASE, USER, ORG, SUPA_PORT } = require('./help/screenshots.cjs');

(async () => {
  const { supa, dev } = await startEnv();
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME });
    const page = await browser.newPage();
    page.setDefaultTimeout(60000); // primeira compilação do next dev pode demorar
    await page.addInitScript(([user, org]) => {
      localStorage.setItem(`locakar:tour:v1:${user}:${org}`, JSON.stringify({ tours: {}, prompted: ['dashboard','rentals','vehicles','clients','payments'], welcome: 'later' }));
    }, [USER.id, ORG]);
    const fixture = async (table) => (await fetch(`http://localhost:${SUPA_PORT}/rest/v1/${table}`)).json();
    const [cars, people] = await Promise.all([fixture('vehicles'), fixture('clients')]);
    const car = { ...cars[0], status: 'rented' };
    let rental = { id: 'loc-teste', vehicle_id: car.id, client_id: people[0].id, start_date: '2026-12-01', end_date: '2026-12-31', contract_type: 'Semanal', weekly_rate: 100, status: 'active', updated_at: '2026-12-20T00:00:00Z', receipts: [{ id: 'p1', amount: 100, dueDate: '2026-12-01', paid: false }] };
    let linked = true;
    let provider = 'down';
    const deletions = [];
    let writes = 0;
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === '/api/rentals/delete') {
        const body = req.postDataJSON();
        deletions.push(body);
        if (provider === 'down' && !body.force) return route.fulfill({ status: 409, json: { deleted: false, pending: ['Cobrança Asaas não cancelada: teste'] } });
        return route.fulfill({ json: { deleted: true, summary: {} } });
      }
      if (url.hostname !== 'localhost' || url.port !== String(SUPA_PORT)) return adminRoutes(route);
      const table = url.pathname.split('/').pop();
      if (!url.pathname.startsWith('/rest/v1/') || req.method() === 'OPTIONS') return adminRoutes(route);
      const headers = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range' };
      if (req.method() === 'HEAD') return route.fulfill({headers: {...headers, 'content-range': `*/${linked && table === 'payment_transactions' ? 1 : 0}`}, status:200});
      if (!['rentals','vehicles'].includes(table)) return adminRoutes(route);
      if (req.method() === 'PATCH' || req.method() === 'DELETE') {
        assert.equal(req.method(), 'PATCH', 'locação só é apagada pela rota do servidor');
        assert.equal(table, 'rentals');
        assert.equal(url.searchParams.get('organization_id'), `eq.${ORG}`);
        assert.equal(url.searchParams.get('updated_at'), `eq.${rental.updated_at}`);
        writes++;
        rental = {...rental, ...req.postDataJSON()};
        if (rental.status === 'finished') car.status = 'available';
      }
      const row = table === 'vehicles' ? car : rental;
      return route.fulfill({ headers, json: req.headers().accept?.includes('vnd.pgrst.object') ? row : [row] });
    });
    await login(page);
    const button = (name) => page.getByRole('button', { name, exact: true });
    const modal = page.getByRole('dialog');
    await page.goto(`${BASE}/admin/vehicles`);
    await page.getByRole('link', { name: /Ver locação/ }).first().click();
    await page.waitForURL('**/admin/rentals/loc-teste');
    await button('Excluir locação').click();
    await modal.getByText(/Transações e cobranças: 1/).waitFor();
    assert.ok(await modal.getByRole('button', {name:'Excluir locação'}).isDisabled());
    await modal.getByText(/Transações e cobranças: 1/).click();
    await page.waitForURL('**/admin/pagamentos?locacao=loc-teste');
    await page.locator('[data-tour="payments-list"]').getByText('01/12/2026', { exact: true }).waitFor();
    await page.goto(`${BASE}/admin/clients`);
    await page.getByRole('link', {name: /Ver locação/}).first().click();
    await page.waitForURL('**/admin/rentals/loc-teste');
    assert.equal(writes, 0);
    await button('Liberar veículo').click();
    await button('Finalizar locação').click();
    await modal.waitFor({state:'hidden'});
    assert.equal(rental.status, 'finished');
    assert.equal(rental.receipts.length, 1);
    linked = false;
    await button('Excluir parcela 1').click();
    await button('Excluir parcela').click();
    await page.getByText('Nenhuma parcela gerada.').waitFor();
    assert.deepEqual(rental.billing.excludedDates, ['2026-12-01']);
    assert.equal(writes, 2);

    // Administrador (não proprietário): vê o motivo e não consegue excluir.
    rental = {...rental, status: 'active', receipts: [{ id: 'p1', amount: 100, amountPaid: 120, dueDate: '2026-12-01', paid: true }]};
    linked = true;
    FAKE.role = 'admin';
    await page.reload();
    await button('Excluir locação').click();
    await modal.getByText('Somente o proprietário da locadora pode excluir uma locação.').waitFor();
    await modal.getByText(/Transações e cobranças: 1/).waitFor();
    assert.ok(await modal.getByRole('button', {name:'Excluir locação'}).isDisabled());
    assert.equal(await modal.getByLabel(/Digite EXCLUIR/).count(), 0);

    // Proprietário: vê os vínculos e o valor, digita a confirmação e exclui mesmo com parcela paga e cobrança.
    FAKE.role = 'owner';
    await page.reload();
    await button('Excluir locação').click();
    await modal.getByText('Vínculos que serão apagados junto').waitFor();
    await modal.getByText(/Parcelas pagas: 1 · R\$\s120,00 recebidos/).waitFor();
    const go = modal.getByRole('button', {name:'Excluir locação'});
    assert.ok(await go.isDisabled(), 'exige digitar a confirmação');
    await modal.getByLabel(/Digite EXCLUIR/).fill('excluir');
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await go.click();
    await modal.getByText(/Nada foi excluído ainda/).waitFor();
    assert.ok(await go.isDisabled(), 'pendência externa exige aceite');
    await modal.getByLabel(/Excluir mesmo assim/).check();
    await go.click();
    await page.waitForURL('**/admin/rentals');
    assert.deepEqual(deletions.map((d) => [d.rentalId, d.force, d.version]), [['loc-teste', false, rental.updated_at], ['loc-teste', true, rental.updated_at]]);
    assert.equal(await page.getByText('Ver locação').count(), 0);
    console.log('✓ Vínculo, bloqueio, liberação, exclusão de parcela e exclusão da locação só pelo proprietário (Chrome, banco simulado)');
  } finally {
    await browser?.close();
    dev.kill();
    supa.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
