import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGovernance } from '../server/governance.mjs';
import { createCheckpointMiddleware } from '../server/checkpoint.mjs';

const queue = '/api/hubspot/threads';
const gov = '/api/governance/';
const text = 'Canário de conversa fictícia sem identificação';
const credential = 'FICTICIO_QUEUE_GOVERNANCE';
const org = 'a0000000-0000-4000-8000-000000000001';
const connection = 'c0000000-0000-4000-8000-000000000001';
const stamp = '2026-12-01T18:35:00.000Z';
const record = { id:'3101',inboxId:'42',originalChannelAccountId:'17',latestMessageTimestamp:stamp,status:'OPEN' };

async function fixture(t,{persistent=false}={}) {
  const dir = await mkdtemp(join(tmpdir(),'solve-gov-fila-'));
  const env = { SOLVE_HUBSPOT_TOKEN:credential,SOLVE_HUBSPOT_INBOX_ID:'42',SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID:'17',
    SOLVE_SUPABASE_ORG_ID:org,SOLVE_SUPABASE_CONNECTION_ID:connection,SOLVE_GOVERNANCE_ENVIRONMENT:'test' };
  if (persistent) Object.assign(env,{SOLVE_SUPABASE_ENABLED:'true',SOLVE_SUPABASE_URL:'http://127.0.0.1:54321',
    SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_secret_queue_fixture'});
  const calls=[];
  const state={ status:200,withActor:true,transferred:false };
  const enteredPreview=Promise.withResolvers(), allowPreview=Promise.withResolvers(), secondCaller=Promise.withResolvers();
  const enteredSave=Promise.withResolvers(), allowSave=Promise.withResolvers(), transferSeen=Promise.withResolvers();
  let shared=0;
  const fakeHub = async (url,init) => {
    if (url.hostname==='127.0.0.1' && persistent) {
      const args=JSON.parse(init.body);
      if (args.p_op==='probe') return Response.json('solve-mesa/v1');
      if (args.p_op==='load') return Response.json({token:credential,inboxId:'42',channelAccountId:'17',version:connection});
      if (args.p_op==='cache_write') {
        if (state.pauseSave) { enteredSave.resolve(); await allowSave.promise; }
        state.snapshot=args.p_payload;
        return Response.json(true);
      }
      if (args.p_op==='cache_read') return Response.json(state.snapshot ?? null);
      if (args.p_op==='cache_clear') { state.snapshot=null; return Response.json(true); }
      throw new Error('RPC inesperada');
    }
    assert.equal(url.hostname,'api.hubapi.com');
    assert.equal(init.headers.Authorization,'Bearer '+credential);
    const operation=url.pathname.split('/conversations/v3/conversations/')[1];
    const after=url.searchParams.get('after');
    calls.push({operation,after});
    if (operation==='threads') {
      if (state.status!==200) return Response.json({category:'RATE_LIMITS'},{status:state.status});
      return Response.json({results:[record]});
    }
    if (operation==='threads/3101') {
      if (state.transferred) transferSeen.resolve();
      return Response.json({...record, inboxId:state.transferred?'99':'42'});
    }
    if (operation==='actors/V-24') return Response.json({name:'Pessoa da fixture'});
    if (operation==='threads/3101/messages') {
      if (state.pausePreview) { enteredPreview.resolve(); await allowPreview.promise; }
      const event = {id:after?'msg-0':'msg-2',createdAt:stamp,type:'MESSAGE',direction:'INCOMING',channelAccountId:'17',
        senders:[state.withActor ? {actorId:'V-24'} : {name:'Pessoa da fixture'}],text};
      return Response.json(after ? {results:[event]} : {results:[event,{...event,id:'msg-1',type:'COMMENT'}],paging:{next:{after:'page-synthetic'}}});
    }
    throw new Error('Recurso inesperado no simulador');
  };
  const capture=createGovernance(env,{fetchImpl:fakeHub,remote:null,directory:dir});
  const checkpoint=createCheckpointMiddleware(env,capture.fetch,()=>credential,(key,fn)=>{
    const work=capture.share(key,fn);
    if (++shared===2) secondCaller.resolve();
    return work;
  },capture.observeRequest);
  const desk=createServer((req,res)=>capture.middleware(req,res,()=>capture.api(req,res,()=>checkpoint(req,res,()=>res.writeHead(404).end()))));
  await new Promise((resolve,reject)=>{desk.on('error',reject);desk.listen(0,'127.0.0.1',resolve);});
  t.after(async()=>{
    allowPreview.resolve();
    allowSave.resolve();
    await new Promise(resolve=>{desk.close(resolve);desk.closeAllConnections();});
    await capture.close();
    await rm(dir,{recursive:true,force:true});
  });
  const origin='http://127.0.0.1:'+desk.address().port;
  const read=async path=>{
    const response=await fetch(origin+path,{headers:{Origin:origin}});
    return {status:response.status,data:await response.json()};
  };
  const provider=async()=>(await read(gov+'requests?provider=hubspot&direction=out&limit=100')).data.events;
  return {state,calls,read,provider,enteredPreview,allowPreview,secondCaller,enteredSave,allowSave,transferSeen};
}

test('fila, prévia em cache, histórico paginado e fallback 429 refletem o transporte real',async t=>{
  const f=await fixture(t);
  const initial=await f.read(queue);
  assert.equal(initial.status,200);
  assert.deepEqual(initial.data.threads.map(row=>[row.id,row.preview]),[['3101',text]]);
  const firstEvents=await f.provider();
  assert.equal(firstEvents.length,f.calls.length);
  assert.deepEqual(firstEvents.map(e=>e.operation).sort(),['actor.get','messages.list','threads.list','threads.list']);
  assert.ok(firstEvents.every(e=>e.connectionId===connection && e.outcome==='success'));
  assert.equal(new Set(firstEvents.map(e=>e.traceId)).size,1);

  await f.read(queue);
  const warm=await f.provider();
  const previously=new Set(firstEvents.map(e=>e.id));
  assert.deepEqual(warm.filter(e=>!previously.has(e.id)).map(e=>e.operation),['threads.list','threads.list']);
  const history=await f.read(queue+'/3101/messages');
  assert.deepEqual(history.data.messages.map(m=>[m.id,m.kind]),[['msg-1','note'],['msg-2','in']]);
  const earlier=await f.read(queue+'/3101/messages?after='+encodeURIComponent(history.data.nextAfter));
  assert.deepEqual(earlier.data.messages.map(m=>m.id),['msg-0']);
  assert.equal(earlier.data.nextAfter,null);
  assert.ok(f.calls.some(c=>c.operation.endsWith('/messages') && c.after==='page-synthetic'));
  const audits=await f.provider();
  assert.equal(audits.length,f.calls.length);
  assert.equal(audits.filter(e=>e.operation==='thread.get').length,2);
  assert.equal(audits.filter(e=>e.operation==='messages.list').length,3);
  for(const event of audits.filter(e=>e.operation==='messages.list')) {
    const detail=(await f.read(gov+'requests/'+event.id)).data;
    const captured=JSON.stringify(detail);
    for(const blocked of [text,credential,'page-synthetic','/3101/','Pessoa da fixture']) assert.equal(captured.includes(blocked),false);
  }

  const before429=(await f.provider()).length;
  f.state.status=429;
  const cached=await f.read(queue);
  assert.equal(cached.status,200);
  assert.equal(cached.data.stale,true);
  const failure=(await f.provider()).find(e=>e.status===429);
  assert.equal(failure.outcome,'error');
  const trace=(await f.read(gov+'traces/'+failure.traceId)).data.events;
  assert.ok(trace.some(e=>e.direction==='in' && e.status===200));
  assert.equal(trace.filter(e=>e.direction==='out').length,1);
  const totals=(await f.read(gov+'summary?provider=hubspot&direction=out')).data;
  assert.equal(totals.rateLimited,1);
  assert.equal(totals.failures,1);
  assert.equal(totals.outgoing,before429+1);
  assert.equal(totals.outgoing,f.calls.length);
});

test('fallback omite a prévia quando o histórico já demonstrou transferência para outra caixa',async t=>{
  const f=await fixture(t);
  assert.equal((await f.read(queue)).data.threads[0].preview,text);
  f.state.transferred=true;
  assert.equal((await f.read(queue+'/3101/messages')).status,404);
  f.state.status=429;
  const fallback=await f.read(queue);
  assert.ok(!fallback.data.threads?.some(e=>e.id===record.id),'Fila em cache expôs conversa transferida');
  assert.ok(!JSON.stringify(fallback.data).includes(text),'Fila em cache expôs texto de outra caixa');
  f.state.transferred=false;
  f.state.status=200;
  assert.equal((await f.read(queue)).data.threads[0].id,record.id);
  assert.equal((await f.read(queue+'/3101/messages')).status,200);
});

test('remoção confirmada limpa o cache persistente após gravação concorrente e rejeita a resposta anterior', {timeout:12000},async t=>{
  const f=await fixture(t,{persistent:true});
  await f.read(queue);
  assert.equal(f.state.snapshot.threads[0].id,record.id);
  assert.equal((await f.read(queue+'/9876/messages')).status,404);
  assert.equal(f.state.snapshot.threads[0].id,record.id,'ID desconhecido não invalida a seleção');
  f.state.pauseSave=true;
  const refreshing=f.read(queue);
  await f.enteredSave.promise;
  f.state.transferred=true;
  const moved=f.read(queue+'/3101/messages');
  await f.transferSeen.promise;
  const audits=await f.provider();
  assert.ok(audits.some(event=>event.operation==='thread.get' && event.outcome==='success'));
  f.allowSave.resolve();
  assert.equal((await moved).status,404);
  assert.equal((await refreshing).status,409);
  assert.equal(f.state.snapshot,null);
  f.state.status=429;
  const stale=await f.read(queue);
  assert.ok(!stale.data.threads?.some(row=>row.id===record.id));
});

test('duas entradas simultâneas compartilham uma leitura e ambas permitem encontrar as tentativas reais', {timeout:12000},async t=>{
  const f=await fixture(t);
  f.state.pausePreview=true;
  const first=f.read(queue);
  await f.enteredPreview.promise;
  const second=f.read(queue);
  await f.secondCaller.promise;
  f.allowPreview.resolve();
  const responses=await Promise.all([first,second]);
  assert.deepEqual(responses[0].data,responses[1].data);
  const outbound=await f.provider();
  assert.equal(outbound.length,4);
  assert.equal(new Set(outbound.map(e=>e.id)).size,4);
  assert.equal(f.calls.length,4);
  const incoming=(await f.read(gov+'requests?provider=api&direction=in&limit=100')).data.events.filter(e=>e.route===queue);
  assert.equal(incoming.length,2);
  assert.notEqual(incoming[0].traceId,incoming[1].traceId);
  for(const entry of incoming) {
    const trace=(await f.read(gov+'traces/'+entry.traceId)).data.events;
    const related=trace.filter(e=>e.direction==='out').map(e=>e.id).sort();
    assert.deepEqual(related,outbound.map(e=>e.id).sort(),'Ambos os operadores conseguem ver toda a leitura compartilhada');
  }
});
