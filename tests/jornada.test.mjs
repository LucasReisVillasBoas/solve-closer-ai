import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createServer, preview } from 'vite';
import config from '../vite.config.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const cases = [
  ['Marina Costa', ['in', 'out', 'note', 'in'], 'R$ 4.800,00', 'CROSS-DEMO-024', '09:42', 'Consigo começar em janeiro.'],
  ['Rafael Moura', ['in', 'out', 'note'], 'A conferir', 'CROSS-DEMO-031', '09:24', 'Supervisão acionada'],
  ['Sofia Almeida', ['out', 'in'], 'R$ 3.200,00', 'CROSS-DEMO-017', '09:12', 'Você consegue me enviar o detalhamento'],
  ['André Nunes', ['in', 'out'], 'A conferir', 'Em identificação', '08:50', 'Pode confirmar o bloco'],
];
const evidence = process.env.SOLVE_EVIDENCIAS;
let browser, app, baseURL;

async function isolatedServer(create, playbookPath = join(root, 'demo', 'playbook-operacional.html')) {
  // O servidor de teste usa estado em memória mesmo quando existe uma configuração do operador.
  const isolated = {
    SOLVE_PLAYBOOK_PATH: playbookPath,
    SOLVE_GOVERNANCE_DIRECTORY: ':memory:', SOLVE_GOVERNANCE_SUPABASE_ENABLED: 'false', SOLVE_GOVERNANCE_AUTH: 'local',
    SOLVE_SUPABASE_ENABLED: 'false', SOLVE_CHECKPOINT_KEY: '',
    SOLVE_HUBSPOT_TOKEN: '', SOLVE_REVIEW_INMEM: '',
    SOLVE_HUBSPOT_INBOX_ID: '', SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID: '',
  };
  const previous = new Map(Object.keys(isolated).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, isolated);
    return await create();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

before(async () => {
  app = await isolatedServer(() => preview({ root, configLoader: 'native', logLevel: 'silent',
    build:{outDir:process.env.SOLVE_COPILOT_TEST_DIST || 'dist'},
    preview: { host: '127.0.0.1', port: 0 } }));
  baseURL = 'http://127.0.0.1:' + app.httpServer.address().port;
  if (evidence) await mkdir(evidence, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (app) await app.close();
});

async function getBrowser() {
  browser ??= await chromium.launch();
  return browser;
}

async function openPage(t, width, height = 840) {
  const context = await (await getBrowser()).newContext({ viewport: { width, height }, hasTouch: width <= 760, locale: 'pt-BR' });
  t.after(() => context.close());
  const errors = [];
  await context.route('**/*', async route => {
    if (new URL(route.request().url()).hostname === '127.0.0.1') return route.continue();
    errors.push('Acesso externo: ' + route.request().url());
    await route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()); });
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(baseURL + '/?demo=1');
  await page.locator('.row').first().waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}

async function focused(locator) {
  assert.ok(await locator.evaluate(el => el === document.activeElement), 'O foco deve estar em ' + locator);
}

test('o preview expõe o estado da integração sem devolver credenciais', async () => {
  const status = await fetch(baseURL + '/api/config/hubspot');
  assert.equal(status.status, 200);
  assert.match(status.headers.get('content-type'), /application\/json/);
  assert.match(status.headers.get('cache-control'), /no-store/);
  const data = await status.json();
  assert.equal(data.configured, false);
  for (const field of ['token', 'accessToken', 'authorization', 'secret']) {
    assert.ok(!Object.hasOwn(data, field), 'O status expõe somente metadados');
  }
});

test('o plugin de build emite exclusivamente o playbook fictício mesmo com caminho privado configurado', async () => {
  const expected = await readFile(join(root, 'demo', 'playbook-operacional.html'));
  const files = [];
  await isolatedServer(async () => {
    const plugin = config({ command: 'build', mode: 'production' }).plugins.find(entry => entry.name === 'solve-local-assets');
    plugin.generateBundle.call({ emitFile: file => files.push(file) });
  }, join(root, '.local', 'arquivo-inexistente.html'));
  const emitted = new Map(files.map(file => [file.fileName, file.source]));
  assert.deepEqual([...emitted.keys()].sort(), ['assets/Montserrat-OFL.txt', 'playbook-operacional.html']);
  assert.deepEqual(emitted.get('playbook-operacional.html'), expected);
  assert.deepEqual(emitted.get('assets/Montserrat-OFL.txt'), await readFile(join(root, 'src/design-system/Montserrat-OFL.txt')));
});

test('o servidor de desenvolvimento protege .local e serve o playbook configurado apenas em loopback', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'solve-vite-teste-'));
  let server;
  try {
    const privateDir = join(fixture, '.local');
    const file = join(privateDir, 'teste.txt');
    const privatePlaybook = join(privateDir, 'roteiro.html');
    await mkdir(privateDir);
    await writeFile(file, 'Marcador fictício do teste');
    await writeFile(privatePlaybook, '<title>Roteiro fictício do operador</title>');
    server = await isolatedServer(() => createServer({ root: fixture, configFile: join(root, 'vite.config.js'),
      configLoader: 'native', logLevel: 'silent', optimizeDeps: { noDiscovery: true },
      server: { host: '127.0.0.1', port: 0, hmr: false, fs: { allow: [fixture] } },
    }), privatePlaybook);
    await isolatedServer(() => server.listen(), privatePlaybook);
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    const fsPath = file.replaceAll('\\', '/');
    for (const path of ['/.local/teste.txt', '/@fs/' + fsPath]) {
      const response = await fetch(origin + encodeURI(path));
      assert.equal(response.status, 403, path);
      assert.ok(!(await response.text()).includes('Marcador fictício do teste'));
    }
    const localPlaybook = await fetch(origin + '/playbook-operacional.html');
    assert.equal(localPlaybook.status, 200);
    assert.match(await localPlaybook.text(), /Roteiro fictício do operador/);
    const externalPlaybook = await fetch(origin + '/playbook-operacional.html', {
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(externalPlaybook.status, 403);
  } finally {
    await server?.close();
    await rm(fixture, { recursive: true, force: true });
  }
});

test('o servidor exige uma conexão configurada antes de consultar a fila de WhatsApp', async () => {
  const threads = await fetch(baseURL + '/api/hubspot/threads');
  assert.equal(threads.status, 503);
  assert.match(threads.headers.get('content-type'), /application\/json/);
  assert.match(threads.headers.get('cache-control'), /no-store/);
  assert.equal((await threads.json()).code, 'configuration');
});

test('a fila entrega 10 + 10, busca além da página e preserva a conversa e o histórico em lotes', async t => {
  const page = await (await getBrowser()).newPage({ viewport: { width: 1366, height: 840 } });
  t.after(() => page.close());
  const threads = Array.from({ length: 100 }, (_, index) => ({
    id: String(index + 1), name: 'Atendimento ' + (index + 1), preview: 'Mensagem de teste',
    latestMessageTimestamp: '2026-12-08T11:00:00Z', status: index % 2 ? 'CLOSED' : 'OPEN',
  }));
  const secondBatch = Promise.withResolvers();
  const historyBatch = Promise.withResolvers();
  const previewsReady = Promise.withResolvers();
  const previewReads = [];
  const historyReads = [];
  const unexpected = [];
  // Toda consulta que não consta da fixture falha localmente antes de alcançar uma conta configurada.
  await page.route('**/api/**', route => {
    unexpected.push(route.request().method() + ' ' + new URL(route.request().url()).pathname);
    return route.abort();
  });
  t.after(() => assert.deepEqual(unexpected, []));
  await page.route('**/api/session',route=>route.fulfill({json:{mode:'local',authenticated:false}}));
  await page.route('**/api/config/hubspot', route => route.fulfill({ json: {
    configured: true, source: 'local', inboxId: '100', channelAccountId: '200',
  } }));
  await page.route('**/api/hubspot/live',route=>route.fulfill({status:204}));
  await page.route('**/api/hubspot/threads?*', async route => {
    const params = new URL(route.request().url()).searchParams;
    assert.equal(params.get('limit'),'10');
    const start = Number(params.get('cursor') || 0);
    if (start===10) await secondBatch.promise;
    const filtered = threads.filter(row=>!params.get('q') || row.name.includes(params.get('q')));
    const next = start+10;
    return route.fulfill({ json: {
      threads: filtered.slice(start,next).map(row=>({...row,preview:''})),nextCursor:next<filtered.length ? String(next) : null,
      total:threads.length,openCount:50,closedCount:50,
      updatedAt: new Date().toISOString(),
    } });
  });
  await page.route('**/api/hubspot/threads/previews?*', async route => {
    const ids = new URL(route.request().url()).searchParams.get('ids').split(',');
    assert.ok(ids.length > 0 && ids.length <= 10);
    previewReads.push(...ids);
    await previewsReady.promise;
    return route.fulfill({json:{threads:threads.filter(row=>ids.includes(row.id))}});
  });
  await page.route('**/api/hubspot/threads/*/messages*', async route => {
    const url = new URL(route.request().url());
    const id = url.pathname.split('/').at(-2);
    const start = Number(url.searchParams.get('after') || 0);
    if (id==='100') historyReads.push(start);
    if (id==='100' && start===15) await historyBatch.promise;
    return route.fulfill({ json: {
      messages:Array.from({length:15},(_,i)=>({
        id:id+'-'+(60-start-i),author:'Equipe',kind:'out',
        createdAt:new Date(Date.UTC(2026,11,8,11,60-start-i)).toISOString(),text:'Mensagem '+(60-start-i)
      })).reverse(),
      nextAfter:start+15<60?String(start+15):null,
    } });
  });
  await page.goto(baseURL);
  await page.waitForFunction(()=>document.querySelectorAll('.row').length===10);
  secondBatch.resolve();
  await page.waitForFunction(()=>document.querySelectorAll('.row').length===20);
  await page.waitForFunction(()=>document.querySelectorAll('#stream article').length===20);
  previewsReady.resolve();
  await page.waitForFunction(()=>document.querySelector('.row .snippet')?.textContent==='Mensagem de teste');
  assert.ok(previewReads.length>0 && previewReads.length<20);
  assert.equal(new Set(previewReads).size,previewReads.length);
  await page.locator('#list').evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await page.waitForFunction(()=>document.querySelectorAll('.row').length===40);
  await page.locator('#search').fill('Atendimento 100');
  await page.waitForFunction(()=>document.querySelector('.chat-head h2')?.textContent==='Atendimento 100');
  await page.waitForFunction(()=>document.querySelectorAll('#stream article').length===15);
  historyBatch.resolve();
  await page.waitForFunction(()=>document.querySelectorAll('#stream article').length===20);
  assert.deepEqual(historyReads,[0,15]);
  await page.getByRole('button', { name: 'Carregar mensagens anteriores' }).focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.querySelectorAll('#stream article').length===40);
  assert.deepEqual(historyReads,[0,15,30]);
  assert.equal(await page.locator('#stream article p').first().innerText(),'Mensagem 21');
  await page.getByRole('button', { name: /Atualizar/i }).click();
  await page.waitForFunction(() => document.querySelector('.row strong')?.textContent === 'Atendimento 100');
  assert.equal(await page.locator('.chat-head h2').textContent(), 'Atendimento 100');
  assert.equal(await page.locator('.row[aria-current=true] strong').textContent(), 'Atendimento 100');
});

test('os quatro históricos fictícios apresentam a ficha, a prévia e o playbook da demo', async t => {
  const page = await openPage(t, 1366);
  assert.equal(await page.title(), 'Solve · Copilot Negociador');
  assert.equal(await page.locator('.chat-head h2').textContent(), 'Marina Costa');
  let notes = 0;
  let messages = 0;
  for (const [name, kinds, balance, processId, latestTime, latestText] of cases) {
    const row = page.locator('.row').filter({ hasText: name });
    await row.click();
    assert.equal(await page.locator('.chat-head h2').textContent(), name);
    assert.equal(await row.locator('time').textContent(), latestTime);
    assert.ok((await row.locator('.snippet').textContent()).includes(latestText));
    assert.deepEqual(await page.locator('.metrics dd').allTextContents(), ['4', '2', '2']);
    assert.deepEqual(await page.locator('.message').evaluateAll(messages =>
      messages.map(message => message.classList.contains('note') ? 'note' : message.classList.contains('out') ? 'out' : 'in')), kinds);
    assert.equal(await page.locator('.message time').last().textContent(), latestTime);
    assert.ok((await page.locator('.message p').last().textContent()).includes(latestText));
    assert.ok((await page.locator('.fact dd').allTextContents()).includes(processId));
    assert.equal(await page.locator('.amount').innerText().then(v => v.replaceAll('\u00a0', ' ')), balance);
    notes += await page.locator('.message.note').count();
    messages += await page.locator('.message.in,.message.out').count();
  }
  assert.equal(notes, 2);
  assert.equal(messages, 9);
  const [playbook] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/playbook-operacional.html'),
    page.getByRole('link', { name: 'Consultar playbook' }).click(),
  ]);
  await page.waitForLoadState();
  assert.match(await playbook.headerValue('content-security-policy'), /default-src 'none'/);
  assert.equal(await page.title(), 'Playbook demonstrativo · Mesa de negociação');
  assert.ok(await page.getByRole('heading', { name: 'Quando o primeiro vencimento muda' }).isVisible());
});

test('busca e filtros mantêm seleção e posição, com recuperação do estado vazio', async t => {
  const page = await openPage(t, 1366, 575);
  const search = page.getByRole('searchbox');
  const selected = page.locator('.row[aria-current="true"] strong');
  for (const [query, name] of [['andre', 'André Nunes'], ['CROSS-DEMO-031', 'Rafael Moura'], ['Torre Sul', 'Sofia Almeida']]) {
    await search.fill(query);
    assert.equal(await selected.textContent(), name);
    assert.equal(await page.locator('.row').count(), 1);
  }
  await search.fill('');
  await page.getByRole('button', { name: 'Negociação', exact: true }).click();
  assert.equal(await selected.textContent(), 'Sofia Almeida');
  await page.getByRole('button', { name: 'Aguardando', exact: true }).click();
  assert.equal(await selected.textContent(), 'Rafael Moura');
  await search.fill('residencial alameda');
  assert.equal(await page.locator('.row').count(), 0);
  assert.ok(await page.getByText('Nenhuma conversa encontrada.').isVisible());
  await page.getByRole('button', { name: 'Limpar busca e filtros' }).click();
  await focused(search);
  assert.equal(await page.locator('.row').count(), 4);
  assert.equal(await selected.textContent(), 'Marina Costa');
  const stream = page.locator('.stream');
  await stream.evaluate(el => { el.scrollTop = 0; });
  await search.fill('marina');
  assert.equal(await stream.evaluate(el => el.scrollTop), 0);
  assert.deepEqual(await page.locator('.metrics dd').allTextContents(), ['4', '2', '2']);
});

test('celular percorre menu, fila, histórico e ficha por toque e teclado', async t => {
  const page = await openPage(t, 390);
  const menu = page.getByRole('button', { name: 'Menu principal' });
  const conversations = page.getByRole('link', { name: 'Conversas' });
  await menu.tap();
  await focused(conversations);
  await page.keyboard.press('Tab');
  await focused(menu);
  await page.keyboard.press('Shift+Tab');
  await focused(conversations);
  await page.keyboard.press('Escape');
  await focused(menu);
  const row = page.locator('.row').filter({ hasText: 'Rafael Moura' });
  await row.tap();
  const back = page.getByRole('button', { name: 'Voltar à fila' });
  await focused(back);
  const trigger = page.getByRole('button', { name: 'Abrir ficha do caso' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Ficha do caso' });
  const close = dialog.getByRole('button', { name: 'Fechar ficha' });
  const playbook = dialog.getByRole('link', { name: 'Consultar playbook' });
  await focused(close);
  await page.keyboard.press('Shift+Tab');
  await focused(playbook);
  await page.keyboard.press('Tab');
  await focused(close);
  await page.keyboard.press('Escape');
  await focused(trigger);
  await trigger.tap();
  await close.tap();
  await focused(trigger);
  await back.tap();
  await focused(row);
  assert.ok(await page.locator('.queue').isVisible());
});

test('a ficha responde ao fundo e à mudança de largura', async t => {
  const page = await openPage(t, 1024);
  const trigger = page.getByRole('button', { name: 'Abrir ficha do caso' });
  await trigger.click();
  await page.locator('.record-scrim').click({ position: { x: 5, y: 5 } });
  await focused(trigger);
  await trigger.click();
  await page.setViewportSize({ width: 1200, height: 840 });
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.ok(await page.locator('#record').isVisible());
  await page.setViewportSize({ width: 1199, height: 840 });
  await page.locator('#record').waitFor({ state: 'hidden' });
});

for (const width of [390, 760, 761, 1024, 1199, 1200, 1366]) {
  test('layout em ' + width + ' px', async t => {
    const page = await openPage(t, width);
    assert.equal(await page.locator('.conversation').isVisible(), width > 760);
    assert.equal(await page.locator('.side-nav').isVisible(), width > 760);
    assert.equal(await page.locator('.record').isVisible(), width >= 1200);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (![390, 1024, 1366].includes(width)) return;
    const visiblePanels = width <= 760 ? ['.queue'] : ['.queue', '.conversation'];
    if (width >= 1200) visiblePanels.push('.record');
    let previous = null;
    for (const selector of visiblePanels) {
      const box = await page.locator(selector).boundingBox();
      assert.ok(box && box.width > 0 && box.height > 0, selector);
      assert.ok(box.x >= -1 && box.x + box.width <= width + 1, selector + ' cabe na tela');
      if (previous) assert.ok(box.x >= previous.x + previous.width - 1, selector + ' ao lado do painel anterior');
      previous = box;
    }
    if (evidence) {
      await page.screenshot({ path: join(evidence, width + '-fila.png') });
      if (width <= 760) await page.locator('.row').first().tap();
      if (width < 1200) {
        await page.screenshot({ path: join(evidence, width + '-conversa.png') });
        await page.locator('.panel-button').click();
        await page.screenshot({ path: join(evidence, width + '-ficha.png') });
      }
    }
  });
}
