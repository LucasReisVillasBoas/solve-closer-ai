import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';

const cutoff = '2026-12-10T18:20:22.000Z';
const sample = (id, overrides = {}) => ({
  id, traceId: 'trace-fixture', parentId: 'parent', startedAt: cutoff, finishedAt: cutoff, durationMs: 12,
  method: 'GET', route: '/channels', provider: 'hubspot', operation: 'discovery', direction: 'out', status: 200,
  attempt: 1, outcome: 'success', environment: 'local', origin: 'backend', rootOperation: 'hubspot.test', ...overrides,
});
const child = sample('child');
const parent = sample('parent', { parentId: null, method: 'POST', route: '/api/config/hubspot/test', direction: 'in', provider: 'api' });
const request = { host: 'api.example.test', bytes: 0, query: { limit: 20 }, headers: {}, body: null, bodyState: 'empty' };
const response = { ...request, query: {}, bytes: 100, body: { items: 3 }, bodyState: 'available' };

test('governança e recorte HubSpot preservam filtros, corte, foco e correlação', async t => {
  const app = await preview({ root: fileURLToPath(new URL('../', import.meta.url)), configFile: false,
    build:{outDir:process.env.SOLVE_COPILOT_TEST_DIST || 'dist'},
    logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => app.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 860 } });
  page.setDefaultTimeout(6000);
  const base = 'http://127.0.0.1:' + app.httpServer.address().port;
  const hits = [];
  let recorderFull = false;
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/governance/', '');
    if (path==='/api/session') return route.fulfill({json:{mode:'local',authenticated:false}});
    if (path==='mirror') return route.fulfill({json:{enabled:false,health:null}});
    const query = Object.fromEntries(url.searchParams);
    hits.push([path, query]);
    if (path === '/api/hubspot/threads') return route.fulfill({json: {threads: [], updatedAt: cutoff}});
    if (path === '/api/config/hubspot') return route.fulfill({json: {configured: false, environmentTokenAvailable: false}});
    if (recorderFull) return route.fulfill({status: 503, json: { error: 'Registro de governança indisponível.',
      health: path === 'health' ? { degraded: true, capacityExceeded: true, pending: 20, storage: 'local',
        lastConfirmedAt: cutoff, oldestPendingAt: cutoff, lastWriteFailureAt: cutoff, expiredPending: 4 } : null }});
    if (path === 'requests') {
      const events = query.result === 'unknown' ? [] : query.cursor ? [sample('other', { route: '/inboxes' })] : [child];
      return route.fulfill({json: { events, cutoff, canReadDetail: !query.connectionId, nextCursor: query.cursor || !events.length ? null : 'page-2' }});
    }
    if (path === 'summary') return route.fulfill({json: {incoming: 1, outgoing: 3, failures: 0, rateLimited: 0, unknown: 1, p95: 12,
      byEndpoint: [{name: '/channels', count: 1}], byOperation: [{name: 'discovery', count: 3}],
      health: {pending: 0, degraded: !!query.connectionId, storage: 'local', lastConfirmedAt: cutoff, oldestPendingAt: null,
        expiredPending: query.connectionId ? 2 : 0, lastWriteFailureAt: query.connectionId ? cutoff : null}}});
    if (path === 'requests/child' || path === 'requests/parent') return route.fulfill({json: {
      event: path.endsWith('child') ? child : parent, request, response }});
    if (path === 'traces/trace-fixture') return route.fulfill({json: {events: [parent, child]}});
    return route.fulfill({status: 404, json: { error: 'Fixture indisponível' }});
  });
  await page.goto(base);
  await page.getByRole('link', { name: 'Governança' }).click();
  await page.getByText('Entradas na API', { exact: true }).waitFor();
  const listQuery = hits.find(([path]) => path === 'requests')[1];
  assert.equal(await page.getByRole('cell', {name:'Testar conexão', exact:true}).count(), 1);
  assert.deepEqual(hits.find(([path]) => path === 'summary')[1], { ...listQuery, cutoff });
  assert.equal(Date.parse(listQuery.to) - Date.parse(listQuery.from), 24 * 3600_000);
  await page.getByRole('button', {name:'Carregar mais requisições'}).click();
  await page.getByRole('cell', {name:'GET /inboxes',exact:true}).waitFor();
  assert.deepEqual(hits.filter(([path]) => path === 'requests').at(-1)[1], { ...listQuery, cutoff, cursor: 'page-2' });

  const trigger = page.getByRole('button', {name:'Abrir requisição discovery, GET /channels'});
  await trigger.focus();
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Corpo vazio', {exact: true}).waitFor();
  await dialog.getByRole('tab', {name:'Request', exact:true}).press('ArrowRight');
  await dialog.getByText('"items": 3', { exact: false }).waitFor();
  await dialog.getByRole('tab', {name:'Chamadas relacionadas'}).click();
  await dialog.getByRole('button', {name:'POST /api/config/hubspot/test'}).click();
  await dialog.getByRole('heading', {name:'POST /api/config/hubspot/test'}).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await trigger.evaluate(el => document.activeElement === el), true);
  assert.equal(await page.locator('.gov-table tbody tr').count(), 2);

  await page.getByRole('combobox', {name:/^Resultado/}).selectOption('unknown');
  await page.getByRole('button', {name:'Aplicar filtros'}).click();
  await page.getByText('Nenhuma requisição encontrada', {exact:false}).waitFor();
  await page.getByRole('link', {name:'Configurações'}).click();
  await page.getByRole('link', {name:'Requisições', exact:true}).click();
  await page.getByText('Saídas para HubSpot', {exact:true}).waitFor();
  const hubQuery = hits.filter(([path]) => path === 'requests').at(-1)[1];
  assert.equal(hubQuery.provider, 'hubspot');
  assert.equal(hubQuery.direction, 'out');
  await page.getByRole('combobox', {name:/^Conexão/}).selectOption('unconfigured');
  await page.getByRole('button', {name:'Aplicar filtros'}).click();
  await page.getByText('Perfil de consulta.', {exact:false}).waitFor();
  assert.equal(hits.filter(([path]) => path === 'requests').at(-1)[1].connectionId, 'unconfigured');
  assert.equal(await page.locator('.gov-table button').count(), 0);
  await page.getByText('Armazenamento local', {exact:true}).waitFor();
  await page.getByText('Pendências expiradas: 2', {exact:true}).waitFor();
  await page.getByText('Última falha de gravação:', {exact:false}).waitFor();
  await page.getByText('O histórico pode estar incompleto.', {exact:false}).waitFor();
  await page.getByText('Indeterminados', {exact:true}).waitFor();
  recorderFull = true;
  await page.getByRole('button', {name:'Aplicar filtros'}).click();
  await page.getByText('Fila de gravação no limite.', {exact:true}).waitFor();
  await page.getByText('Pendências expiradas: 4', {exact:true}).waitFor();
  assert.equal(await page.locator('.gov-metrics').count(), 0);
  assert.equal(hits.filter(([path]) => path === '/api/hubspot/threads').length, 1);
});
