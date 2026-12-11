import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {preview} from 'vite';

let server, browser, origin;
before(async () => {
  server = await preview({root:fileURLToPath(new URL('../', import.meta.url)), configFile:false, envDir:false,
    build:{outDir:process.env.SOLVE_COPILOT_TEST_DIST || 'dist'}, logLevel:'silent', preview:{host:'127.0.0.1',port:0}});
  origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch();
});
after(async () => { try { await browser?.close(); } finally { await server?.close(); } });

const at = '2026-12-11T15:00:00Z';
const threads = ['12','13'].map(id => ({id, name:'Conversa de teste '+id, status:'OPEN', latestMessageTimestamp:at,preview:'Mensagem de teste'}));
const recommendation = {id:'run-20',version:1,model:'Modelo fictício',cutoff:at,turnMessageIds:['20'],
  plan:['Conferir a parcela.'],draft:'Vou conferir sua parcela.',reason:'Solicitação de consulta.',next:{owner:'Closer',event:'Conferir cadastro.'},tools:[],feedback:{}};
const preparing = (retryAfterMs=500) => ({status:202,json:{status:'context_loading',retryAfterMs}});

async function open(t, responses, {mirror=false, fastRetries=false}={}) {
  const context = await browser.newContext({viewport:{width:1280,height:820},serviceWorkers:'block'});
  t.after(() => context.close());
  const page = await context.newPage(), requests = [], unexpected = [];
  if (fastRetries) await page.addInitScript(() => {
    // Acelera apenas o intervalo de repetição escolhido pela fixture de esgotamento.
    const original = window.setTimeout.bind(window);
    window.setTimeout = (handler, ms, ...args) => original(handler, ms === 503 ? 0 : ms, ...args);
  });
  page.setDefaultTimeout(8000);
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === origin) {
      if (!url.pathname.startsWith('/api/')) return route.continue();
      if (url.pathname === '/api/session') return route.fulfill({json:{mode:'local',authenticated:false}});
      if (url.pathname === '/api/hubspot/live') return route.fulfill({status:204});
      if (url.pathname === '/api/hubspot/threads') return route.fulfill({json:{threads,updatedAt:at,total:2,openCount:2,closedCount:0,nextCursor:null}});
      if (/^\/api\/hubspot\/threads\/1[23]\/messages$/.test(url.pathname) && !url.searchParams.has('after')) {
        const inbound = url.pathname.includes('/12/');
        return route.fulfill({json:{messages:[{id:inbound?'20':'21',kind:inbound?'in':'out',text:inbound?'Pode verificar minha parcela?':'Retorno da equipe.',author:'Teste',createdAt:at}],
          source:mirror?'mirror':'hubspot',nextAfter:null}});
      }
      if (url.pathname === '/api/copilot/threads/12/messages/20/recommendation') {
        requests.push({method:req.method(),body:req.postDataJSON()});
        const response = responses[requests.length-1];
        if (response) return route.fulfill(response);
      }
    }
    unexpected.push(req.method()+' '+url.pathname);
    return route.abort();
  });
  page.on('pageerror', e => unexpected.push(e.message));
  t.after(() => assert.deepEqual(unexpected,[]));
  await page.goto(origin+'/#mesa');
  return {page, requests, card:page.getByRole('region',{name:'Orientação do copiloto'})};
}

test('a preparação mantém o método até 204, repete o POST pendente e exibe o resultado', async t => {
  const {card,requests} = await open(t,[preparing(),{status:204},preparing(),{json:recommendation}]);
  await card.getByRole('status').filter({hasText:'Preparando contexto da conversa…'}).waitFor();
  await card.getByText(recommendation.draft,{exact:true}).waitFor();
  assert.deepEqual(requests,[{method:'GET',body:null},{method:'GET',body:null},{method:'POST',body:{}},{method:'POST',body:{}}]);
});

test('sair da conversa cancela a repetição programada', async t => {
  const {page,card,requests} = await open(t,[preparing(900)]);
  await card.getByRole('status').filter({hasText:'Preparando contexto da conversa…'}).waitFor();
  await page.locator('.row[data-id="13"]').click();
  await page.getByText('Retorno da equipe.',{exact:true}).waitFor();
  await page.waitForTimeout(1050);
  assert.deepEqual(requests,[{method:'GET',body:null}]);
});

test('no espelho sem orientação, gera automaticamente e acompanha o 202 de geração concorrente', async t => {
  const generating = {status:202,json:{status:'generating',retryAfterMs:500}};
  const {card,requests} = await open(t,[{status:204},generating,{json:recommendation}],{mirror:true});
  await card.getByRole('status').filter({hasText:'Preparando orientação com o G4OS…'}).waitFor();
  await card.getByText(recommendation.draft,{exact:true}).waitFor();
  assert.deepEqual(requests,[{method:'GET',body:null},{method:'POST',body:{}},{method:'POST',body:{}}]);
});

test('perda de permissão durante a recuperação encerra a repetição e apresenta o erro', async t => {
  const {page,card,requests} = await open(t,[preparing(),{status:403,json:{error:'Acesso à conversa revogado.',code:'access'}}]);
  await card.getByRole('alert').filter({hasText:'Acesso à conversa revogado.'}).waitFor();
  await page.waitForTimeout(650);
  assert.deepEqual(requests.map(r=>r.method),['GET','GET']);
  assert.equal(await card.getByRole('button',{name:'Tentar novamente'}).isEnabled(),true);
});

test('respostas pendentes sucessivas chegam ao limite e liberam uma tentativa manual', async t => {
  const pending = Array.from({length:64}, () => preparing(503));
  const {card,requests} = await open(t,[...pending,{json:recommendation}],{mirror:true,fastRetries:true});
  await card.getByRole('alert').filter({hasText:'A preparação demorou mais que o esperado.'}).waitFor();
  assert.equal(requests.length,64);
  await card.getByRole('button',{name:'Tentar novamente'}).click();
  await card.getByText(recommendation.draft,{exact:true}).waitFor();
  assert.deepEqual(new Set(requests.map(r=>r.method)),new Set(['GET']));
});
