import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { createCopilotMiddleware } from '../server/copilot-api.mjs';
import { createGovernance } from '../server/governance.mjs';
import { createHistoryWindow } from '../server/copilot-history.mjs';
import { createCheckpointMiddleware } from '../server/checkpoint.mjs';
import { endpoint, summarizable, side } from '../server/governance-policy.mjs';

const message = (id, kind, when) => ({ id, kind, createdAt: new Date(when).toISOString(), text:'Texto fictício' });
test('contexto autorizado usa páginas contíguas, corta na entrada e ignora o futuro ou horários empatados', () => {
  let now = 0;
  const window = createHistoryWindow(() => now);
  window.remember('10','',{ messages:[message('a','in',3000),message('b','out',3000),message('c','note',5000)],nextAfter:'p2' });
  assert.deepEqual(window.prefix('10','a').messages.map(m=>m.id), ['a']);
  assert.ok(window.prefix('10','a').partial);
  window.remember('10','fora',{messages:[message('f','in',100)],nextAfter:null});
  assert.equal(window.prefix('10','f'),null);
  window.remember('10','p2',{messages:[message('d','in',250)],nextAfter:null});
  assert.deepEqual(window.prefix('10','a').messages.map(m=>m.id),['d','a']);
  assert.equal(window.prefix('10','a').partial,false);
  assert.equal(window.prefix('10','b'),null);
  assert.equal(window.prefix('11','a'),null);
  now += 610_000;
  assert.equal(window.prefix('10','a'),null);
});

test('trocar a credencial ou perder a thread invalida o acesso à recomendação em andamento',async()=>{
  const env={SOLVE_HUBSPOT_TOKEN:'token-do-teste',SOLVE_HUBSPOT_INBOX_ID:'1',SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID:'2'};
  const row={id:'30',inboxId:'1',originalChannelAccountId:'2',status:'OPEN',latestMessageTimestamp:'2026-12-10T12:00:00Z'};
  let token=env.SOLVE_HUBSPOT_TOKEN, mostrar=true, chamadas=0;
  const upstream=async url=>{
    chamadas++;
    const r=url.pathname.split('/conversations/v3/conversations/')[1];
    if(r==='threads')return Response.json({results:mostrar?[row]:[]});
    if(r==='threads/30')return Response.json(row);
    if(r==='threads/30/messages')return Response.json({results:[{id:'msg-a',type:'MESSAGE',direction:'INCOMING',
      createdAt:row.latestMessageTimestamp,channelAccountId:'2',senders:[{name:'Pessoa fictícia'}],text:'Quero comparar as parcelas.'}]});
    throw Error('Consulta inesperada');
  };
  const m=createCheckpointMiddleware(env,upstream,()=>token);
  const req={method:'GET',url:'',socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:4175'}};
  async function get(path) {
    const receiver={statusCode:200,setHeader(){},removeHeader(){},end(){}};
    await m({...req,url:path},receiver,()=>{});assert.equal(receiver.statusCode,200);
  }
  await get('/api/hubspot/threads');await get('/api/hubspot/threads/30/messages');
  const inicio=chamadas,context=await m.resolveHistory(req,'30','msg-a');
  assert.equal(await context.valid(),true);assert.equal(chamadas,inicio);
  assert.equal(context.messages.at(-1).id,'msg-a');
  await assert.rejects(m.resolveHistory(req,'30','inventada'),{status:409});
  token='outra-credencial';assert.equal(await context.valid(),false);
  token=env.SOLVE_HUBSPOT_TOKEN;mostrar=false;
  await get('/api/hubspot/threads');assert.equal(await context.valid(),false);
});

test('governança identifica G4OS, geração e feedback sem capturar prompt, conteúdo ou chave',()=>{
  for(const [url,direction,operation] of [
    ['https://llmgateway.g4oscloud.com/v1/chat/completions','out','g4os.completion'],
    ['http://localhost/api/copilot/threads/1/messages/id-secreto/recommendation','in','copilot.recommendation'],
    ['http://localhost/api/copilot/threads/1/messages/id-secreto/recommendation/feedback','in','copilot.feedback'],
  ]) {
    const meta=endpoint(new URL(url),direction);
    assert.equal(meta.operation,operation);assert.equal(summarizable(meta),false);
    const report=side(meta,{Authorization:'Bearer token-confidencial'},new URL(url));
    assert.doesNotMatch(JSON.stringify([meta,report]),/id-secreto|token-confidencial/);
  }
});

test('HTTP integrado da mesa carrega a thread, gera uma vez, registra feedback e permite auditar a chamada',async t=>{
  const env={SOLVE_HUBSPOT_TOKEN:'hs-sintetico',SOLVE_HUBSPOT_INBOX_ID:'1',SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID:'2',
    SOLVE_G4OS_API_KEY:'chave-ficticia',SOLVE_COPILOT_DIRECTORY:':memory:'};
  const row={id:'40',inboxId:'1',originalChannelAccountId:'2',status:'OPEN',latestMessageTimestamp:'2026-12-10T12:00:00Z'};
  const msg={type:'MESSAGE',direction:'INCOMING',id:'in-a',text:'Preciso do boleto. CPF 123.456.789-00',
    channelAccountId:'2',senders:[{name:'Pessoa fictícia'}],createdAt:row.latestMessageTimestamp};
  let completions=0;
  async function upstream(url,options){
    if(url.hostname==='api.hubapi.com'){
      if(url.pathname.endsWith('/messages'))return Response.json({results:[msg]});
      return Response.json(url.pathname.endsWith('/threads/40')?row:{results:[row]});
    }
    assert.equal(url.href,'https://llmgateway.g4oscloud.com/v1/chat/completions');
    assert.equal(options.headers.Authorization,'Bearer chave-ficticia');
    assert.ok(!options.body.includes('123.456.789-00'));
    completions++;
    const content={plan:['Conferir o negócio e a cobrança indicada.'],draft:'Vou conferir a situação do boleto e te orientar por aqui.',
      reason:'A pessoa pediu o boleto.',next:{owner:'Closer',event:'Conferir o cadastro.'},tools:[{id:'buscar_negocio',check:'Conferir o vínculo da unidade.'}]};
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}],usage:{prompt_tokens:120,completion_tokens:80}});
  }
  const governance=createGovernance(env,{fetchImpl:upstream,directory:':memory:',remote:null});
  const checkpoint=createCheckpointMiddleware(env,governance.fetch,undefined,governance.share);
  const copilot=createCopilotMiddleware({environment:()=>env,transport:governance.fetch,resolveHistory:checkpoint.resolveHistory});
  const server=createServer((req,res)=>governance.middleware(req,res,()=>governance.api(req,res,()=>checkpoint(req,res,()=>
    copilot(req,res,()=>res.writeHead(404).end())))));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});await copilot.close();await governance.close();});
  const base='http://127.0.0.1:'+server.address().port;
  async function call(path,body){
    const r=await fetch(base+path,{method:body?'POST':'GET',headers:{Origin:base,'Content-Type':'application/json'},body:body && JSON.stringify(body)});
    return {code:r.status,data:r.status!==204?await r.json():null};
  }
  assert.equal((await call('/api/hubspot/threads')).code,200);
  assert.equal((await call('/api/hubspot/threads/40/messages')).code,200);
  const route='/api/copilot/threads/40/messages/in-a/recommendation';
  assert.equal((await call(route)).code,204);
  const r=await call(route,{});
  assert.equal(r.code,200,JSON.stringify(r.data));assert.ok(r.data.draft);
  assert.equal((await call(route,{})).data.id,r.data.id);assert.equal(completions,1);
  const vote=await call(route+'/feedback',{runId:r.data.id,target:'buscar_negocio',reaction:'neutral',comment:'Falta conferir a unidade.',operationId:'op-a'});
  assert.equal(vote.code,200);assert.equal((await call(route)).data.feedback.buscar_negocio.reaction,'neutral');
  const log=(await call('/api/governance/requests?provider=g4os&direction=out')).data.events;
  assert.equal(log.length,1);assert.equal(log[0].rootOperation,'copilot.recommendation');
  const detail=(await call('/api/governance/requests/'+log[0].id)).data;
  assert.equal(detail.request.body,null);assert.equal(detail.response.body,null);
  assert.doesNotMatch(JSON.stringify(detail),/chave-ficticia|Preciso do boleto|123.456.789-00|Conferir o cadastro/);
});
