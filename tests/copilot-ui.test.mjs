import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {preview} from 'vite';

const history = [
  ['1','in','Preciso de uma orientação.'], ['2','out','Posso conferir o cadastro.'],
  ['3','in','Pode conferir a última parcela?'], ['4','note','Nota privada da fixture.']
].map(([id,kind,text]) => ({id,kind,text,author:kind === 'in' ? 'Cliente de teste' : 'Equipe de teste',createdAt:'2026-12-11T12:0'+id+':00Z'}));
const initial = {
  id:'run-3', model:'Modelo de teste', version:'v1', cutoff:history[2].createdAt, plan:['Consultar o cadastro de teste.'],
  draft:'Vou conferir a última parcela.', reason:'O pedido depende da parcela vigente.', next:{owner:'Closer',event:'Validar a referência.'},
  tools:[{id:'billing',name:'Cadastro de parcelas',check:'Checar a parcela vigente.'}], partial:true, feedback:{},
  trace:[
    {id:'policy',name:'Preparar contexto',status:'Concluída',durationMs:3,input:{messages:3},output:{partial:true}},
    {id:'model',name:'Gerar orientação',status:'Concluída',durationMs:780,input:{model:'Modelo de teste'},output:{inputTokens:42,outputTokens:23}},
    {id:'validation',name:'Validar saída',status:'Concluída',durationMs:2,input:{steps:1},output:{suggestedTools:1}}
  ]
};

async function screenshot(page, name) {
  const directory = process.env.SOLVE_EVIDENCIAS;
  if (!directory) return;
  await mkdir(directory,{recursive:true});
  await page.screenshot({path:join(directory,name+'.png')});
}

async function openFixture(t, mobile = false, holdModel = false, conversation = history, live = false, mirror = false, options = {}) {
  const clients = new Set();
  let eventId = 0;
  const feed = {name:'fluxo-sse-de-teste',configurePreviewServer(server) {
    server.middlewares.use('/api/hubspot/live',(req,res)=>{
      res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
      res.write(': connected\n\n');
      clients.add(res);
      req.on('close',()=>clients.delete(res));
      if (req.headers['last-event-id']) res.write('event: reset\ndata: {}\n\n');
    });
  }};
  const app = await preview({root:fileURLToPath(new URL('../', import.meta.url)), configFile:false, envDir:false,
    plugins:live ? [feed] : [],
    build:{outDir:process.env.SOLVE_COPILOT_TEST_DIST || 'dist'},
    logLevel:'silent',preview:{host:'127.0.0.1',port:0}});
  t.after(() => {for(const res of clients) res.end();return app.close();});
  const origin = 'http://127.0.0.1:' + app.httpServer.address().port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const ctx = await browser.newContext({viewport:mobile ? {width:390,height:844} : {width:1280,height:850}, hasTouch:mobile,serviceWorkers:'block'});
  const calls = [], unexpected = [], runs = new Map();
  let failFeedback = true, missingModel = false, expanded = false;
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  const threads = ['12','13','14'].map((id,i) => ({
    id,name:'Atendimento fictício '+id,status:i===2?'CLOSED':'OPEN',latestMessageTimestamp:history[3].createdAt,preview:'Mensagem de teste'
  }));
  await ctx.route('**/*', async route => {
    const req = route.request(), {origin:target,pathname,search} = new URL(req.url());
    const fulfill = json => route.fulfill({json});
    if (target === origin && pathname==='/api/session' && req.method()==='GET') return fulfill({mode:'local',authenticated:false});
    if (target === origin && req.method() === 'GET' && !pathname.startsWith('/api/')) return route.continue();
    if (target === origin && pathname === '/api/hubspot/live') return live ? route.continue() : route.fulfill({status:204});
    if (target === origin && pathname === '/api/hubspot/threads') {
      await options.read?.(new URL(req.url()),threads);
      if (options.queuePage) return route.fulfill(options.queuePage(new URL(req.url())));
      return fulfill({threads,updatedAt:'2026-12-11T15:00:00Z',total:3, openCount:2, closedCount:1, nextCursor:null});
    }
    if (target === origin && /^\/api\/hubspot\/threads\/1[234]\/messages$/.test(pathname)) {
      await options.read?.(new URL(req.url()),threads);
      if (options.historyPage) return fulfill(options.historyPage(new URL(req.url())));
      expanded = new URLSearchParams(search).has('after');
      const paged = !pathname.includes('/13/') && conversation === history;
      const earlierNotes = Array.from({length:16},(_,i)=>({...history[3],id:'note-'+i,
        createdAt:new Date(Date.UTC(2026,11,11,10,i)).toISOString()}));
      return fulfill(expanded ? {messages:[{...history[0],id:'0',text:'Mensagem mais antiga.',createdAt:'2026-12-10T10:00:00Z'}],nextAfter:null}
        : {messages:pathname.includes('/13/') ? history.slice(0,2) : paged ? [...earlierNotes,...history] : conversation,
          nextAfter:paged?'anterior':null,source:mirror?'mirror':'hubspot'});
    }
    const path = /^\/api\/copilot\/threads\/(\d+)\/messages\/(\d+)\/recommendation(\/feedback|\/versions)?$/.exec(pathname);
    if (target === origin && path) {
      const [,thread,id,action] = path;
      const key = thread + ':' + id + (expanded ? ':expanded' : '');
      if (action==='/versions' && req.method()==='GET') return fulfill({versions:[runs.get(key),...(options.previous||[])].filter(Boolean)});
      const feedback=action==='/feedback';
      const body = req.postDataJSON();
      calls.push({thread,id,method:req.method(),feedback:Boolean(feedback),body});
      if (feedback) {
        if (failFeedback) {
          failFeedback = false;
          return route.fulfill({status:503,json:{code:'unavailable',error:'Gravação de teste indisponível.'}});
        }
        const run = [runs.get(key),...(options.previous||[])].find(v=>v?.id===body.runId);
        run.feedback[body.target] = {...body,updatedAt:run.cutoff};
        return fulfill(run);
      }
      if (req.method() === 'GET') return runs.has(key) ? fulfill(runs.get(key)) : route.fulfill({status:204});
      const err=options.generationError?.(id);
      if (err) return route.fulfill({status:409,json:err});
      if (holdModel && thread==='12' && id==='3') await release.promise;
      if (missingModel) return route.fulfill({status:503,json:{code:'model_configuration',error:'Configure a chave do G4OS.'}});
      const run = {...structuredClone(initial),id:'run-'+id+(expanded?'-expanded':''),partial:!expanded,
        ...(options.suggestion || {}),
        ...(expanded?{reason:'Histórico ampliado conferido.'}:{}),...(id==='1'?{draft:null}:{})};
      runs.set(key,run);
      return fulfill(run);
    }
    unexpected.push(req.method()+' '+target+pathname);
    return route.abort();
  });
  const page = await ctx.newPage();
  if (options.clock) {
    await page.clock.install({time:new Date('2026-12-11T12:00:00Z')});
  }
  page.on('pageerror',e => unexpected.push(e.message));
  await page.addInitScript(() => Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}}));
  page.setDefaultTimeout(7000);
  t.after(() => assert.deepEqual(unexpected,[]));
  await page.goto(origin + '/#mesa');
  return {page,calls,setMissing:v=>{missingModel=v;},release:release.resolve,
    notify(kind) {
      eventId++;
      for(const res of clients) res.write('id: '+eventId+'\nevent: change\ndata: '+JSON.stringify({threadId:'12',kind})+'\n\n');
    },
    disconnect() {for(const res of clients) res.end();}
  };
}

test('mesa conectada gera uma única orientação, recupera a versão e avalia os três tipos de alvo', async t => {
  const {page,calls} = await openFixture(t);
  const card = page.getByRole('region',{name:'Orientação do copiloto'});
  await card.getByText(initial.draft,{exact:true}).waitFor();
  assert.deepEqual(calls.map(c=>[c.method,c.id]),[['GET','3'],['POST','3']]);
  assert.deepEqual(calls[1].body,{});
  await screenshot(page,'copiloto-desktop');
  await card.getByText('Ver linha do tempo').click();
  const timeline = card.getByRole('list',{name:'Etapas executadas nesta recomendação'});
  await timeline.waitFor();
  assert.equal(await timeline.getByRole('listitem').count(),3);
  await timeline.getByText('Gerar orientação',{exact:true}).click();
  await timeline.getByText('Chamada ao modelo G4OS').waitFor();
  assert.match(await timeline.locator('pre:visible').last().innerText(),/'?outputTokens"?\s*:\s*23/);
  assert.match(await timeline.innerText(),/780 ms/);
  assert.equal(await timeline.getByText('Cadastro de parcelas').count(),0);
  await card.getByRole('checkbox',{name:/Revisei o texto/}).check();
  await card.getByRole('button',{name:'Copiar rascunho'}).click();
  assert.equal(await page.evaluate(()=>window.copied),initial.draft);
  await card.getByText('Histórico parcial.').waitFor();
  await card.getByText('Avaliar orientação',{exact:true}).click();
  await card.getByRole('radio',{name:'Neutra'}).check();
  const comment = card.getByLabel('O que precisa ser ajustado?');
  await comment.fill('  ');
  const save = card.getByRole('button',{name:'Salvar avaliação'});
  await save.click();
  await card.getByText('Descreva o que precisa ser ajustado.').waitFor();
  assert.equal(calls.length,2);
  await comment.fill('Conferir o mês.');
  await save.click();
  await card.getByText('Gravação de teste indisponível.').waitFor();
  await save.click();
  await card.getByText('Avaliação salva.').waitFor();
  assert.deepEqual(calls[2].body,calls[3].body);
  assert.equal(calls[3].body.target,'run-3');
  for (const target of ['model','billing']) {
    await card.getByRole('combobox').selectOption(target);
    await card.getByRole('radio',{name:'Positiva'}).check();
    await save.click();
    await card.getByText('Avaliação salva.').waitFor();
    assert.equal(calls.at(-1).body.target,target);
  }
  await page.reload();
  await card.getByText(initial.draft,{exact:true}).waitFor();
  assert.equal(calls.filter(c=>c.method==='POST'&&!c.feedback).length,1);
  await card.getByText('Avaliar orientação',{exact:true}).click();
  assert.equal(await card.getByRole('radio',{name:'Neutra'}).isChecked(),true);
  assert.equal(await card.getByRole('textbox').inputValue(),'Conferir o mês.');
  await page.getByRole('button',{name:'Ver orientação desta entrada'}).first().click();
  await page.getByText('Sem rascunho para envio').waitFor();
  assert.deepEqual(calls.slice(-2).map(c=>[c.method,c.id]),[['GET','1'],['POST','1']]);
});

test('reavalia apenas o turno solicitado depois da ampliação do histórico e mantém o plano anterior na falha', async t => {
  const {page,calls,setMissing} = await openFixture(t);
  const card = page.getByRole('region',{name:'Orientação do copiloto'});
  await card.getByText(initial.draft,{exact:true}).waitFor();
  await card.getByRole('button',{name:'Carregar histórico anterior'}).click();
  await page.getByText('Mensagem mais antiga.').waitFor();
  assert.equal(calls.length,2);
  const reavaliar = card.getByRole('button',{name:'Reavaliar com histórico ampliado'});
  setMissing(true);
  await reavaliar.click();
  await card.getByRole('status').filter({hasText:'.env.local'}).waitFor();
  assert.equal(await card.getByText(initial.draft,{exact:true}).isVisible(),true);
  setMissing(false);
  await reavaliar.click();
  await card.getByText('Histórico ampliado conferido.').waitFor();
  assert.equal(await reavaliar.count(),0);
  assert.deepEqual(calls.map(c=>c.id),Array(6).fill('3'));
});

test('celular exige abrir a conversa; falha de configuração tem recuperação e conversa respondida ou encerrada fica sob demanda', async t => {
  const {page,calls,setMissing} = await openFixture(t,true,false,history,false,true);
  setMissing(true);
  const first = page.locator('.row[data-id="12"]');
  await first.waitFor();
  await page.waitForTimeout(2250);
  assert.equal(calls.length,0);
  await first.click();
  const card = page.getByRole('region',{name:'Orientação do copiloto'});
  await card.getByRole('alert').filter({hasText:'.env.local'}).waitFor();
  assert.equal(calls.length,2);
  setMissing(false);
  await card.getByRole('button',{name:'Tentar novamente'}).click();
  await card.getByText(initial.draft,{exact:true}).waitFor();
  assert.equal(await card.evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1),true);
  await screenshot(page,'copiloto-mobile');
  const count = calls.length;
  for (const id of ['13','14']) {
    await page.locator('.mobile-back').click();
    await page.locator('.row[data-id="'+id+'"]').click();
    await page.getByRole('button',{name:'Ver orientação desta entrada'}).first().waitFor();
    await page.waitForTimeout(2250);
    assert.equal(calls.length,count);
  }
});

test('trocar de conversa durante a geração descarta a resposta atrasada na interface', async t => {
  const {page,calls,release} = await openFixture(t,false,true);
  await page.getByText('Preparando orientação com o G4OS…').waitFor();
  await page.locator('.row[data-id="13"]').click();
  await page.getByRole('button',{name:'Ver orientação desta entrada'}).waitFor();
  release();
  await page.waitForTimeout(350);
  assert.equal(await page.getByText(initial.draft,{exact:true}).count(),0);
  assert.deepEqual(calls.map(c=>c.thread),['12','12']);
});

test('o bloco de mensagens recebe um único cartão até a resposta pública da closer', async t => {
  function event(id, kind, text, author = 'Equipe de teste') {
    return {id:String(id), kind, text, author, createdAt:new Date(Date.UTC(2026,11,11,12,id)).toISOString()};
  }
  const messages = [
    event(1,'in','Posso parcelar?', 'Cliente de teste'), event(2,'in','Sem entrada.', 'Cliente de teste'),
    event(3,'out','Qual o vencimento?', 'Closer de teste'),
    event(4,'in','Consigo dia dez.', 'Cliente de teste'), event(5,'note','Registrar preferência.'),
    event(6,'out','Recebi sua mensagem.', 'Assistente Solve Cross'),
    event(7,'in','Corrigindo, dia doze.', 'Cliente de teste')
  ];
  const {page,calls} = await openFixture(t,false,false,messages);
  const card = page.getByRole('region',{name:'Orientação do copiloto'});
  await card.getByText(initial.draft,{exact:true}).waitFor();
  await card.getByText('Orientação para as 2 mensagens do cliente').waitFor();
  assert.equal(await page.locator('#stream article').count(),7);
  assert.match(await card.evaluate(el => el.previousElementSibling.textContent),/Corrigindo, dia doze/);
  assert.deepEqual(calls.map(c=>[c.method,c.id]),[['GET','7'],['POST','7']]);
  const firstTurn = page.getByRole('button',{name:'Ver orientação para as 2 mensagens'});
  await firstTurn.focus();
  await page.keyboard.press('Enter');
  await page.getByText(initial.draft,{exact:true}).nth(1).waitFor();
  assert.deepEqual(calls.slice(-2).map(c=>[c.method,c.id]),[['GET','2'],['POST','2']]);

  messages.push(event(8,'in','E sem juros?', 'Cliente de teste'));
  await page.reload();
  await card.getByText('Orientação para as 3 mensagens do cliente').waitFor();
  await card.getByText(initial.draft,{exact:true}).waitFor();
  assert.equal(await card.count(),1);
  assert.deepEqual(calls.slice(-2).map(c=>[c.method,c.id]),[['GET','8'],['POST','8']]);
  messages.push(event(9,'out','Vou verificar as duas condições.', 'Closer de teste'));
  await page.reload();
  await page.getByRole('button',{name:'Ver orientação para as 3 mensagens'}).waitFor();
  assert.equal(await card.count(),0);
  assert.equal(calls.length,6);
});

test('duas abas recebem SSE, mantêm avaliação em edição e recuperam a conversa após reconectar',async t=>{
  function example(i, kind) {
    return {id:String(i),kind,author:'Pessoa fictícia',text:'Mensagem de teste '+i,
      createdAt:new Date(Date.UTC(2026,11,11,12,i)).toISOString()};
  }
  const messages=Array.from({length:19},(_,i)=>example(i+1,'out'));
  messages.push(example(20,'in'));
  const {page,calls,notify,disconnect}=await openFixture(t,false,false,messages,true);
  const second=await page.context().newPage();
  await second.goto(page.url());
  const cards=tab=>tab.getByRole('region',{name:'Orientação do copiloto'});
  await Promise.all([cards(page).getByText(initial.draft,{exact:true}).waitFor(),cards(second).getByText(initial.draft,{exact:true}).waitFor()]);
  await cards(page).getByText('Avaliar orientação',{exact:true}).click();
  await cards(page).getByRole('radio',{name:'Neutra'}).check();
  const observation=cards(page).getByRole('textbox');
  await observation.fill('Conferir a informação do cadastro.');
  const before=await page.locator('#stream').evaluate(el=>{el.scrollTop=200;return el.scrollTop;});
  messages.push(example(21,'note')); notify('note');
  await Promise.all([page.getByText('Mensagem de teste 21',{exact:true}).waitFor(),second.getByText('Mensagem de teste 21',{exact:true}).waitFor()]);
  await page.getByRole('button',{name:'Novas mensagens'}).waitFor();
  assert.ok(Math.abs(await page.locator('#stream').evaluate(el=>el.scrollTop)-before)<3);
  assert.equal(await observation.inputValue(),'Conferir a informação do cadastro.');
  await page.getByRole('button',{name:'Novas mensagens'}).click();
  disconnect();
  messages.push(example(22,'out'));
  await page.getByText('Mensagem de teste 22',{exact:true}).waitFor();
  assert.equal(await page.locator('#stream article[data-message-id="21"]').count(),1);
  assert.ok(calls.every(c=>c.id==='20'));
});

test('no espelho visível a geração do bloco anterior é descartada quando chega outro bloco via SSE',async t=>{
  const messages = [...history];
  const {page,calls,notify,release} = await openFixture(t,false,true,messages,true,true);
  const pending = await page.waitForRequest(r=>r.method()==='POST' && r.url().includes('/messages/3/recommendation'));
  const cancelled = page.waitForEvent('requestfailed',{predicate:req=>req===pending});
  messages.push({...history[2],id:'5',text:'Recebi a confirmação.',createdAt:'2026-12-11T12:05:00Z'});
  notify('incoming');
  await page.getByText('Recebi a confirmação.',{exact:true}).waitFor();
  release();
  await cancelled;
  messages.push({...history[2],id:'6',text:'Tenho urgência na conferência.',createdAt:'2026-12-11T12:06:00Z'});
  notify('incoming');
  await page.getByText('Tenho urgência na conferência.',{exact:true}).waitFor();
  const card = page.getByRole('region',{name:'Orientação do copiloto'});
  await card.getByText(initial.draft,{exact:true}).waitFor();
  assert.equal(await card.count(),1);
  assert.equal(await page.getByRole('button',{name:'Ver orientação desta entrada'}).count(),1);
  assert.deepEqual(calls.map(c=>[c.method,c.id]),[['GET','3'],['POST','3'],['GET','6'],['POST','6']]);
  await page.reload();
  await card.getByText(initial.draft,{exact:true}).waitFor();
  assert.deepEqual(calls.slice(4).map(c=>[c.method,c.id]),[['GET','6']]);
});

test('polling de cinco segundos sem SSE usa a cabeça nativa, mantém seleção e invalida apenas o prefixo afetado',async t=>{
  const messages=structuredClone(history), reads=[];
  let moveHead=false;
  const {page,calls}=await openFixture(t,false,false,messages,false,true,{read(url,threads){
    reads.push({path:url.pathname,params:url.searchParams,time:Date.now()});
    if (moveHead) threads.find(x=>x.id==='13').latestMessageTimestamp='2026-12-12T15:00:00Z';
  }});
  const card=page.getByRole('region',{name:'Orientação do copiloto'});
  await card.getByText(initial.draft,{exact:true}).waitFor();
  const rendered=await card.elementHandle();
  const pollingHead=()=>page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/12/messages')&&new URL(r.url()).searchParams.has('fresh'));
  moveHead=true;
  await pollingHead();
  await page.waitForFunction(()=>document.querySelector('.row')?.getAttribute('data-id')==='13');
  assert.equal(await page.locator('.row[aria-current=true]').getAttribute('data-id'),'12');
  assert.equal(await rendered.evaluate(el=>el.isConnected),true);
  assert.deepEqual(calls.map(c=>c.method),['GET','POST']);
  const headReads=reads.filter(r=>r.path.endsWith('/12/messages'));
  assert.ok(headReads[1].time-headReads[0].time>=4300 && headReads[1].time-headReads[0].time<7000);
  messages[2].text='Contestação corrigida no mesmo ID.';
  await page.getByText(messages[2].text,{exact:true}).waitFor();
  await card.getByText(initial.draft,{exact:true}).waitFor();
  assert.equal(await rendered.evaluate(el=>el.isConnected),false);
  assert.deepEqual(calls.map(c=>[c.id,c.method]),[['3','GET'],['3','POST'],['3','GET']]);
  messages.push({...messages[2],id:'5',text:'Ainda aguardo retorno.',createdAt:'2026-12-11T12:05:00Z'});
  await page.getByText(messages.at(-1).text,{exact:true}).waitFor();
  await card.getByText(initial.draft,{exact:true}).waitFor();
  assert.deepEqual(calls.slice(-2).map(c=>[c.id,c.method]),[['5','GET'],['5','POST']]);
  const newest=await card.elementHandle();
  messages.push({...messages[3],id:'6',text:'Nota posterior.',createdAt:'2026-12-11T12:06:00Z'});
  await page.getByText('Nota posterior.',{exact:true}).waitFor();
  assert.equal(await newest.evaluate(el=>el.isConnected),true);
  messages.splice(messages.findIndex(m=>m.id==='3'),1);
  await page.getByText('Orientação para as 2 mensagens do cliente',{exact:true}).waitFor({state:'hidden'});
  assert.equal(await page.getByText('Contestação corrigida no mesmo ID.',{exact:true}).count(),0);
  assert.ok(reads.every(r=>r.params.get('fresh')==='1'));
  assert.ok(reads.filter(r=>r.path.endsWith('/threads')).every(r=>Number(r.params.get('limit'))<=10));
});

test('polling sem sobreposição cancela uma leitura lenta ao ocultar e retoma imediatamente ao voltar',async t=>{
  const reads=[],hold=Promise.withResolvers(),started=Promise.withResolvers();
  let block=false;
  t.after(()=>hold.resolve());
  const {page}=await openFixture(t,false,false,structuredClone(history),false,false,{async read(url) {
    reads.push(url.pathname);
    if (block && url.pathname.endsWith('/12/messages')) {started.resolve();await hold.promise;}
  }});
  await page.getByText(initial.draft,{exact:true}).waitFor();
  block=true;
  const inFlight=await page.waitForRequest(r=>new URL(r.url()).pathname.endsWith('/12/messages'));
  await started.promise;
  const count=reads.filter(p=>p.endsWith('/12/messages')).length;
  await page.waitForTimeout(5300);
  assert.equal(reads.filter(p=>p.endsWith('/12/messages')).length,count);
  const failed=page.waitForEvent('requestfailed',{predicate:r=>r===inFlight});
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
  block=false;hold.resolve();await failed;
  const hidden=reads.length;
  await page.waitForTimeout(5300);
  assert.equal(reads.length,hidden);
  const resumed=page.waitForRequest(r=>new URL(r.url()).pathname.endsWith('/12/messages'),{timeout:2000});
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
  await resumed;
  await page.locator('.row[data-id="13"]').click();
  await page.getByText('Posso conferir o cadastro.',{exact:true}).waitFor();
  const before=reads.filter(p=>p.endsWith('/12/messages')).length;
  await page.waitForTimeout(5200);
  assert.equal(reads.filter(p=>p.endsWith('/12/messages')).length,before);
});

test('turno substituído no servidor relê o histórico e orienta a entrada atual sem clique',async t=>{
  const messages=structuredClone(history);
  const {page,calls}=await openFixture(t,false,false,messages,false,true,{generationError(id){
    if(id!=='3') return;
    messages.push({...messages[2],id:'5',text:'Complemento mais recente.',createdAt:'2026-12-11T12:05:00Z'});
    return {code:'turn_superseded',error:'O bloco mudou.'};
  }});
  await page.getByText('Complemento mais recente.',{exact:true}).waitFor();
  await page.getByText(initial.draft,{exact:true}).waitFor();
  assert.deepEqual(calls.map(c=>[c.id,c.method]),[['3','GET'],['3','POST'],['5','GET'],['5','POST']]);
});

test('polling da fila filtrada e da conversa preserva páginas antigas carregadas e posição da leitura',async t=>{
  const msgs=Array.from({length:31},(_,i)=>({...history[1],id:String(i+1),text:'Resposta '+(i+1),
    createdAt:new Date(Date.UTC(2026,11,11,12,i)).toISOString()}));
  const reads=[];
  const {page}=await openFixture(t,false,false,msgs,false,false,{
    read(url){ reads.push(url); },
    historyPage(url) {
      return url.searchParams.has('after') ? {messages:msgs.slice(0,11),nextAfter:null} : {messages:msgs.slice(-20),nextAfter:'anteriores'};
    }
  });
  await page.getByRole('searchbox').fill('Atendimento');
  await page.locator('.filters button').filter({hasText:'Abertas'}).click();
  await page.getByRole('button',{name:'Carregar mensagens anteriores'}).click();
  const old=page.locator('#stream [data-message-id="1"]');
  await old.waitFor();
  const stream=page.locator('#stream');
  const top=await stream.evaluate(el=>{el.scrollTop=350;return el.scrollTop;});
  const mark=reads.length;
  const response=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/12/messages')&&new URL(r.url()).searchParams.has('fresh'));
  await response;
  await page.waitForTimeout(350);
  assert.equal(await old.isVisible(),true);
  assert.equal(await stream.locator('article').count(),31);
  assert.ok(Math.abs(await stream.evaluate(el=>el.scrollTop)-top)<4);
  const head=reads.slice(mark).filter(u=>u.pathname==='/api/hubspot/threads');
  assert.ok(head.length);
  assert.ok(head.every(u=>u.searchParams.get('fresh')==='1' && u.searchParams.get('status')==='OPEN' &&
    u.searchParams.get('q')==='Atendimento' && Number(u.searchParams.get('limit'))<=10));
});

test('polling por mais de cinco minutos renova o cursor e recupera uma continuação expirada sem limpar a seleção',async t=>{
  let snapshot=0, expired=0, evictNext=false;
  const threads=Array.from({length:47},(_,i)=>({id:String(i+12),name:'Teste '+i,status:'OPEN',preview:'Mensagem',
    latestMessageTimestamp:new Date(Date.UTC(2026,11,11,12,0,-i)).toISOString()}));
  const {page}=await openFixture(t,false,false,[history[1]],false,false,{clock:true,queuePage(url){
    const cursor=url.searchParams.get('cursor');
    const [version,offset]=cursor ? cursor.split(':').map(Number) : [++snapshot,0];
    if (cursor && (evictNext || snapshot-version>=60)) {
      evictNext=false; expired++;
      return {status:409,json:{code:'queue_cursor',error:'Snapshot expirado de teste.'}};
    }
    const last=offset+10;
    return {json:{threads:threads.slice(offset,last),total:threads.length,openCount:47,closedCount:0,
      updatedAt:'2026-12-11T12:10:00Z',nextCursor:last<threads.length ? version+':'+last : null}};
  }});
  await page.locator('.row[data-id="31"]').waitFor();
  await page.clock.pauseAt(new Date('2026-12-11T12:01:00Z'));
  for (let i=0;i<65;i++) {
    const read=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname==='/api/hubspot/threads'&&u.searchParams.has('fresh');});
    await page.clock.runFor(5000);await read;
  }
  assert.ok(snapshot>=66);
  await page.evaluate(()=>{
    window.lostSelection=false;
    const check=()=>{if(!document.querySelector('.row[aria-current=true][data-id="12"]')) window.lostSelection=true;};
    new MutationObserver(check).observe(document.querySelector('.queue'),{childList:true,subtree:true,attributes:true});
  });
  const more=page.getByRole('button',{name:'Carregar mais conversas'});
  await more.dispatchEvent('click');
  await page.locator('.row[data-id="51"]').waitFor();
  assert.equal(expired,0);
  evictNext=true;
  await more.dispatchEvent('click');
  await page.locator('.row[data-id="58"]').waitFor();
  assert.equal(expired,1);
  assert.equal(await page.locator('.row').count(),47);
  assert.equal(await page.evaluate(()=>window.lostSelection),false);
});

const negotiation = {
  draftMode:'template',
  draft:'Sem entrada. São [parcelas] parcelas de R$ [valor_parcela], total de R$ [total], a partir de [primeiro_vencimento]. Essa condição funciona para você?',
  draftFields:[
    {key:'parcelas',label:'Quantidade de parcelas',kind:'count',source:'Calculadora Cross · quantidade aprovada'},
    {key:'valor_parcela',label:'Valor de cada parcela',kind:'money',source:'Calculadora Cross · parcela aprovada',max:500},
    {key:'total',label:'Total da proposta',kind:'money',source:'Calculadora Cross · total da mesma versão'},
    {key:'primeiro_vencimento',label:'Primeiro vencimento',kind:'date',source:'Calculadora Cross · data vigente'}
  ],
  tools:[
    {id:'buscar_negocio',name:'HubSpot · buscar negócio',check:'Conferir titular e unidade.'},
    {id:'consultar_calculadora_cross',name:'Calculadora Cross · simular',check:'Conferir teto e versão vigente.'}
  ]
};

test('no celular a closer preenche o modelo, recusa uma condição acima do teto e confere valores, total e data antes de copiar',async t=>{
  const {page,calls}=await openFixture(t,true,false,history,false,false,{suggestion:negotiation});
  await page.clock.setFixedTime(new Date('2026-12-11T12:00:00Z'));
  await page.locator('.row[data-id="12"]').click();
  const card=page.getByRole('region',{name:'Orientação do copiloto'});
  const copy=card.getByRole('button',{name:'Copiar resposta pronta'});
  await card.getByText('Modelo para completar após consulta').waitFor();
  assert.equal(await copy.isDisabled(),true);
  assert.deepEqual(await card.locator('.cop-tools strong').allTextContents(),negotiation.tools.map(tool=>tool.name));
  await card.getByRole('button',{name:'Copiar modelo com campos'}).click();
  assert.equal(await page.evaluate(()=>window.copied),negotiation.draft);
  const monthly=card.getByLabel('Valor de cada parcela',{exact:true});
  const total=card.getByLabel('Total da proposta',{exact:true});
  const quantity=card.getByLabel('Quantidade de parcelas',{exact:true});
  const date=card.getByLabel('Primeiro vencimento',{exact:true});
  await quantity.fill('0');
  await card.getByText(/inteiro maior que zero/).waitFor();
  await quantity.fill('6');
  await monthly.fill('510,00');
  await total.fill('2.883,00');
  await date.fill('2027-01-30');
  await card.getByText(/Suspenda a oferta/).waitFor();
  assert.equal(await copy.isDisabled(),true);
  await monthly.fill('0,00');
  await card.getByText(/O valor precisa ser maior que zero/).waitFor();
  await monthly.fill('480,50');
  await total.fill('0');
  await card.getByText(/O valor precisa ser maior que zero/).waitFor();
  await total.fill('2.882,99');
  await card.getByText(/O total diverge/).waitFor();
  assert.equal(await copy.isDisabled(),true);
  await total.fill('2.883,00');
  await date.fill('2027-01-25');
  await card.getByText(/Use o dia 10, 20 ou 30/).waitFor();
  assert.equal(await copy.isDisabled(),true);
  await date.fill('2027-01-30');
  const denied=card.getByRole('checkbox',{name:/A consulta não confirmou/});
  await denied.check();
  assert.equal(await copy.isDisabled(),true);
  await denied.uncheck();
  const check=card.getByRole('checkbox',{name:/Conferi os dados/});
  await check.focus();
  await page.keyboard.press('Space');
  await screenshot(page,'rascunho-conferido-celular');
  await copy.click();
  assert.equal(await page.evaluate(()=>window.copied),'Sem entrada. São 6 parcelas de R$ 480,50, total de R$ 2.883,00, a partir de 30/01/2027. Essa condição funciona para você?');
  await date.fill('2027-01-20');
  await card.getByText(/O vencimento mudou/).waitFor();
  assert.equal(await check.isChecked(),false);
  assert.equal(await copy.isDisabled(),true);
  await card.getByText('Avaliar orientação',{exact:true}).click();
  await card.getByText(/Preencher os campos previstos/).waitFor();
  await card.getByRole('radio',{name:/usaria após edição/}).waitFor();
  assert.equal(calls.filter(c=>c.method==='POST').length,1);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});

test('retira a opção reprovada do modelo e confere a entrada e o total apenas da opção elegível',async t=>{
  const fields=[...negotiation.draftFields,{key:'entrada',label:'Entrada da proposta',kind:'money',source:'Calculadora Cross'}];
  const comparison={...negotiation,draftMode:'template',
    draft:'Com entrada de [entrada], a primeira fica em [parcelas] de [valor_parcela], total [total], em [primeiro_vencimento]. A segunda, com entrada de [entrada_2], fica em [parcelas_2] de [valor_parcela_2], total [total_2], em [primeiro_vencimento_2].',
    draftFields:[...fields,...fields.map(f=>({...f,key:f.key+'_2',label:f.label+' (segunda)'}))]};
  const {page}=await openFixture(t,false,false,history,false,false,{suggestion:comparison});
  await page.clock.setFixedTime(new Date('2026-12-11T12:00:00Z'));
  const card=page.getByRole('region',{name:'Orientação do copiloto'});
  const eligible=card.getByLabel('Opções elegíveis na consulta');
  await eligible.selectOption('second');
  assert.equal(await card.getByLabel('Quantidade de parcelas',{exact:true}).count(),0);
  await card.getByRole('button',{name:'Copiar modelo com campos'}).click();
  assert.doesNotMatch(await page.evaluate(()=>window.copied),/\[parcelas\]|primeira opção/i);
  await card.getByLabel('Quantidade de parcelas (segunda)').fill('2');
  await card.getByLabel('Valor de cada parcela (segunda)').fill('100');
  await card.getByLabel('Entrada da proposta (segunda)').fill('300');
  await card.getByLabel('Primeiro vencimento (segunda)').fill('2027-01-10');
  await card.getByLabel('Total da proposta (segunda)').fill('501');
  await card.getByText(/O total diverge/).waitFor();
  await card.getByLabel('Total da proposta (segunda)').fill('500');
  await card.getByRole('checkbox',{name:/Conferi os dados/}).check();
  const copy=card.getByRole('button',{name:'Copiar resposta pronta'});
  await copy.click();
  assert.match(await page.evaluate(()=>window.copied),/entrada de R\$ 300,00.*2 parcelas de R\$ 100,00.*total de R\$ 500,00/);
  await eligible.selectOption('none');
  await card.getByText(/Nenhuma das opções pode ser apresentada/).waitFor();
  assert.equal(await copy.isDisabled(),true);
  assert.equal(await card.getByRole('button',{name:'Copiar modelo com campos'}).count(),0);
});

test('compara versões, preserva a edição atual e avalia o próximo passo da versão histórica isoladamente',async t=>{
  const previous={...structuredClone(initial),id:'run-antiga',draft:'Vou verificar o cadastro anterior.',version:1,feedback:{}};
  const {page,calls}=await openFixture(t,false,false,history,false,false,{suggestion:{...negotiation,version:2},previous:[previous]});
  const card=page.getByRole('region',{name:'Orientação do copiloto'});
  const quantity=card.getByLabel('Quantidade de parcelas',{exact:true});
  await quantity.fill('12');
  await card.getByText('Comparar versões da orientação',{exact:true}).click();
  const historical=card.getByRole('region',{name:'Versão histórica'});
  await historical.getByText(previous.draft,{exact:true}).waitFor();
  assert.equal(await historical.getByRole('button',{name:/Copiar/}).count(),0);
  const comparison=card.locator('.cop-comparison');
  await comparison.getByText('Avaliar versão histórica',{exact:true}).click();
  await comparison.getByLabel('O que você quer avaliar?').selectOption('next');
  await comparison.getByRole('radio',{name:'Negativa'}).check();
  await comparison.getByLabel('O que precisa ser ajustado?').fill('A nova condição ainda não foi aprovada.');
  await comparison.getByRole('button',{name:'Salvar avaliação'}).click();
  await comparison.getByText('Gravação de teste indisponível.').waitFor();
  await comparison.getByRole('button',{name:'Salvar avaliação'}).click();
  await historical.getByText(/Próximo passo · Negativa/).waitFor();
  assert.equal(calls.at(-1).body.runId,previous.id);
  assert.equal(calls.at(-1).body.target,'next');
  await comparison.getByRole('region',{name:'Versão atual'}).getByText('Nenhuma avaliação registrada.').waitFor();
  assert.equal(await quantity.inputValue(),'12');
  await screenshot(page,'comparacao-de-versoes-mesa');
});

test('espera comercial mantém responsável e retomada, sem copiar texto',async t=>{
  const {page}=await openFixture(t,false,false,history,false,false,{suggestion:{
    draftMode:'wait',draft:null,draftFields:[],draftReason:'A espera já foi comunicada.',
    next:{owner:'Financeiro',event:'Retomar ao identificar o crédito.'}
  }});
  const card=page.getByRole('region',{name:'Orientação do copiloto'});
  await card.getByText('Aguardar retorno',{exact:true}).waitFor();
  await card.getByText('A espera já foi comunicada.',{exact:true}).waitFor();
  await card.getByText(/Retomar ao identificar o crédito/).waitFor();
  assert.equal(await card.getByRole('button',{name:/Copiar/}).count(),0);
});

test('consulta histórico salvo mesmo quando o G4OS está indisponível, sem nova tentativa',async t=>{
  const old={...structuredClone(initial),id:'anterior',draft:'Vou conferir o extrato da unidade.'};
  const {page,calls,setMissing}=await openFixture(t,false,false,history,false,false,{previous:[old]});
  setMissing(true);
  const card=page.getByRole('region',{name:'Orientação do copiloto'});
  await card.getByRole('alert').waitFor();
  const attempts=calls.filter(req=>req.method==='POST').length;
  await card.getByText('Consultar orientações salvas',{exact:true}).click();
  await card.getByRole('region',{name:'Versão histórica'}).getByText(old.draft,{exact:true}).waitFor();
  assert.equal(calls.filter(req=>req.method==='POST').length,attempts);
});

test('o boleto conferido preserva o vencimento original fora do calendário de nova simulação',async t=>{
  const {page}=await openFixture(t,false,false,history,false,false,{suggestion:{
    draftMode:'template',draft:'Esse boleto vence em [vencimento]. É a parcela que você pediu?',
    draftFields:[{key:'vencimento',label:'Vencimento do boleto',kind:'date',source:'Pós-venda · boleto do acordo'}]
  }});
  const card=page.getByRole('region',{name:'Orientação do copiloto'});
  await card.getByLabel('Vencimento do boleto',{exact:true}).fill('2026-12-17');
  await card.getByRole('checkbox',{name:/Conferi os dados/}).check();
  await card.getByRole('button',{name:'Copiar resposta pronta'}).click();
  assert.equal(await page.evaluate(()=>window.copied),'Esse boleto vence em 17/12/2026. É a parcela que você pediu?');
});

test('um marcador sem fonte retorna falha técnica recuperável, preservando o histórico',async t=>{
  const {page}=await openFixture(t,false,false,history,false,false,{suggestion:{
    draftMode:'template',draft:'O valor é [valor_aprovado].',draftFields:[]
  }});
  const card=page.getByRole('region',{name:'Orientação do copiloto'});
  await card.getByRole('alert').filter({hasText:/conferência segura/}).waitFor();
  assert.equal(await card.getByRole('button',{name:'Tentar novamente'}).isVisible(),true);
  assert.equal(await card.getByText('Aguardar retorno',{exact:true}).count(),0);
  assert.equal(await card.getByRole('button',{name:/Copiar/}).count(),0);
  await page.getByText(history[2].text,{exact:true}).waitFor();
});
