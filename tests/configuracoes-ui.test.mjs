import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';

async function openLocalPage(t) {
  const app = await preview({ root: fileURLToPath(new URL('../', import.meta.url)), configFile: false,
    build:{outDir:process.env.SOLVE_COPILOT_TEST_DIST || 'dist'},
    logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => app.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  page.setDefaultTimeout(6000);
  const url = 'http://127.0.0.1:' + app.httpServer.address().port;
  return { page, url };
}

test('testar a credencial, escolher o canal, substituir e desconectar pela mesa', async t => {
  const { page, url } = await openLocalPage(t);
  const calls = [];
  let current = { configured: false, source: null, inboxId: null, channelAccountId: null };
  await page.route('**/api/config/hubspot**', async route => {
    const req = route.request();
    const body = req.postDataJSON();
    calls.push([req.method(), body]);
    if (req.method() === 'POST') {
      if (body.token === 'invalid-fixture') return route.fulfill({ status: 403, json: { code: 'access', error: 'Verifique as permissões.' } });
      return route.fulfill({ json: { inboxes: [{ id: '1', name: 'Cross' }, { id: '2', name: 'Outra' }],
        accounts: [{ id: '11', inboxId: '1', name: 'WhatsApp Cross' }] } });
    }
    if (req.method() === 'PUT') current = { configured: true, source: 'local', inboxId: body.inboxId, channelAccountId: body.channelAccountId };
    if (req.method() === 'DELETE') current = { configured: false, source: null, inboxId: null, channelAccountId: null };
    return route.fulfill({ json: current });
  });
  await page.route('**/api/hubspot/threads?*', route => route.fulfill({ json: { threads: [], updatedAt: '', total:0, openCount:0, closedCount:0, nextCursor:null } }));
  await page.goto(url);
  await page.getByRole('link', { name: 'Configurações' }).click();
  const token = page.locator('#hub-token');
  const check = page.getByRole('button', { name: 'Testar conexão' });
  const save = page.getByRole('button', { name: 'Salvar configuração' });
  assert.equal(await token.getAttribute('type'), 'password');
  await token.fill('invalid-fixture');
  await check.click();
  await page.getByRole('alert').filter({ hasText: 'Verifique as permissões.' }).waitFor();
  await token.fill('test-fixture');
  await check.click();
  await page.locator('#hub-inbox').selectOption('2');
  assert.equal(await page.locator('#hub-account').isDisabled(), true);
  await page.locator('#hub-inbox').selectOption('1');
  assert.equal(await save.isDisabled(), true);
  await page.locator('#hub-account').selectOption('11');
  await save.click();
  await page.getByText('Configuração salva.', { exact: false }).waitFor();
  assert.deepEqual(calls.at(-1), ['PUT', { token: 'test-fixture', inboxId: '1', channelAccountId: '11' }]);
  assert.equal(await token.inputValue(), '');
  await check.click();
  await page.locator('#hub-inbox').waitFor();
  assert.deepEqual(calls.at(-1), ['POST', {}]);
  await token.fill('replacement-fixture');
  assert.equal(await page.locator('#hub-inbox').count(), 0);
  await check.click();
  await page.locator('#hub-inbox').selectOption('1');
  await page.locator('#hub-account').selectOption('11');
  await save.click();
  await page.getByText('Configuração salva.', { exact: false }).waitFor();
  assert.deepEqual(calls.at(-1), ['PUT', { token: 'replacement-fixture', inboxId: '1', channelAccountId: '11' }]);
  await page.getByRole('button', { name: 'Desconectar', exact: true }).click();
  await page.getByRole('button', { name: 'Confirmar desconexão' }).click();
  await page.getByText('HubSpot desconectado.').waitFor();
  assert.equal(calls.at(-1)[0], 'DELETE');
  const storage = await page.evaluate(() => [Object.keys(localStorage), Object.keys(sessionStorage)]);
  assert.deepEqual(storage, [[], []]);
  const previousCalls = calls.length;
  await page.goto(url + '/?demo=1#configuracoes/hubspot');
  await page.locator('.row').first().waitFor();
  assert.equal(await page.locator('.row').count(), 4);
  assert.equal(calls.length, previousCalls);
});

for (const configured of [false, true]) {
  test('token de ambiente permite testar e salvar sem expor o valor, com conexão anterior ' + configured, async t => {
    const { page, url } = await openLocalPage(t);
    const calls = [];
    await page.route('**/api/config/hubspot**', route => {
      const req = route.request();
      calls.push([req.method(), req.postDataJSON()]);
      if (req.method() === 'POST') return route.fulfill({ json: { inboxes: [{ id: '1', name: 'Cross' }],
        accounts: [{ id: '11', inboxId: '1', name: 'WhatsApp' }] } });
      const saved = req.method() === 'PUT';
      return route.fulfill({ json: { configured: configured || saved, environmentTokenAvailable: true,
        credentialSource: saved ? 'environment' : configured ? 'stored' : null, source: configured || saved ? 'local' : null,
        inboxId: configured || saved ? '1' : null, channelAccountId: configured || saved ? '11' : null } });
    });
    await page.goto(url + '/#configuracoes/hubspot');
    await page.getByText('Token de ambiente disponível.', { exact: false }).waitFor();
    assert.equal(await page.locator('#hub-token').inputValue(), '');
    if (configured) await page.getByText('Token salvo na configuração', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Testar conexão' }).click();
    await page.locator('#hub-inbox').selectOption('1');
    await page.locator('#hub-account').selectOption('11');
    await page.getByRole('button', { name: 'Salvar configuração' }).click();
    await page.getByText('Token de ambiente', { exact: true }).waitFor();
    assert.deepEqual(calls.slice(-2), [['POST', {}], ['PUT', { inboxId: '1', channelAccountId: '11' }]]);
    assert.equal(await page.locator('#hub-token').inputValue(), '');
  });
}

test('a fila distingue a captura temporária e limpa o aviso após uma consulta atual', async t => {
  const { page, url } = await openLocalPage(t);
  const capturedAt = '2026-12-10T12:14:23Z';
  let stale = true;
  await page.route('**/api/hubspot/live', route => route.fulfill({status:204}));
  await page.route('**/api/hubspot/threads?*', route => route.fulfill({ json: {
    threads: [{ id: '1', name: 'Atendimento fictício', status: 'OPEN', latestMessageTimestamp: capturedAt,
      preview: stale ? '' : 'Mensagem atual', previewUnavailable: stale }],
    total:1,openCount:1,closedCount:0,nextCursor:null,updatedAt: capturedAt, stale, unavailablePreviews: stale ? 1 : 0,
  } }));
  await page.route('**/api/hubspot/threads/1/messages?*', route => route.fulfill({ json: { messages: [], nextAfter: null } }));
  await page.goto(url);
  const warning = page.getByRole('status').filter({ hasText: 'Falha temporária ao atualizar.' });
  await warning.waitFor();
  assert.equal(await warning.locator('time').getAttribute('datetime'), capturedAt);
  assert.match(await warning.innerText(), /10\/12\/2026.*09:14:23/);
  assert.match(await warning.innerText(), /1 prévia indisponível na fila/);
  assert.equal(await page.locator('.row .snippet').innerText(), 'Prévia indisponível');
  stale = false;
  await page.getByRole('button', { name: 'Atualizar' }).click();
  await page.getByText('Mensagem atual', { exact: true }).waitFor();
  assert.equal(await page.locator('.queue-read-status').count(), 0);
});
