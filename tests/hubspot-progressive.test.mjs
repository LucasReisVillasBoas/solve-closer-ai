import assert from 'node:assert/strict';
import test from 'node:test';
import {createCheckpointMiddleware} from '../server/checkpoint.mjs';

const queue='/api/hubspot/threads';
const headers={host:'127.0.0.1:4175'}, socket={remoteAddress:'127.0.0.1'};
const stamp=n=>new Date(Date.UTC(2026,2,7,12,n)).toISOString();
const scopeEnv=()=>({SOLVE_HUBSPOT_TOKEN:'apenas-para-teste',SOLVE_HUBSPOT_INBOX_ID:'13',SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID:'15'});
const thread=id=>({id:String(id),inboxId:'13',originalChannelAccountId:'15',status:id%2?'OPEN':'CLOSED',latestMessageTimestamp:stamp(id)});
const rawMessage=id=>({id:'m'+id,createdAt:stamp(id),type:'MESSAGE',direction:'INCOMING',channelAccountId:'15',
  senders:[{name:id===1?'Álvaro fictício':'Contato de teste'}],text:'Mensagem '+id});
function setup(mirror) {
  const rows=Array.from({length:37},(_,i)=>thread(i+1)), calls=[], env=scopeEnv();
  const state={deny:false,transfer:null};
  async function api(url) {
    const path=url.pathname.split('/conversations/v3/conversations/')[1];
    calls.push([path,url.searchParams.get('limit'),url.searchParams.get('after')]);
    if(state.deny) return new Response(null,{status:403});
    if(path==='threads') return Response.json({results:rows});
    const [,id,sub]=path.split('/');
    if(!sub) return Response.json({...thread(Number(id)),...(state.transfer===id?{inboxId:'99'}:{})});
    const after=url.searchParams.get('after');
    return Response.json({results:[rawMessage(Number(id))],...(after?{}:{paging:{next:{after:'origem-proxima'}}})});
  }
  const handler=createCheckpointMiddleware(env,api,undefined,undefined,undefined,{mirror});
  async function get(url) {
    const req={headers,socket,method:'GET',url};
    const res={statusCode:200,setHeader(){},removeHeader(){},end(bytes){this.body=JSON.parse(bytes);}};
    await handler(req,res,()=>assert.fail('Rota inesperada'));
    return {status:res.statusCode,...res.body};
  }
  return {handler,get,rows,calls,state,env};
}
const cold='?limit=10';
const following=cursor=>queue+cold+'&cursor='+encodeURIComponent(cursor);

test('fila fria devolve dez imediatamente sem consultar mensagens; prévias limitadas e filtros sobre o conjunto completo',async()=>{
  const {get,calls}=setup();
  const page=await get(queue+cold);
  assert.equal(page.status,200);
  assert.deepEqual(page.threads.map(r=>r.id),Array.from({length:10},(_,i)=>String(37-i)));
  assert.deepEqual([page.total,page.openCount,page.closedCount],[37,19,18]);
  assert.ok(calls.every(([resource])=>resource==='threads'));
  const enriched=await get(queue+'/previews?ids=37,36,37');
  assert.deepEqual(enriched.threads.map(r=>r.preview),['Mensagem 37','Mensagem 36']);
  assert.equal((await get(queue+'/previews?ids=1,2,3,4,5,6,7,8,9,10,11')).status,400);
  assert.equal((await get(queue+'/previews?ids=99')).status,404);
  const outside=await get(queue+cold+'&q=alvaro&status=OPEN');
  assert.deepEqual(outside.threads.map(r=>r.id),['1']);
  assert.equal(outside.openCount,1);
  assert.equal(outside.closedCount,0);
  assert.equal((await get(queue+cold+'&status=CLOSED')).threads.every(r=>r.status==='CLOSED'),true);
});

test('paginação congela a ordem e rejeita cursor adulterado, de outra consulta ou de conexão anterior',async()=>{
  const {get,rows,env}=setup();
  const first=await get(queue+cold), next=following(first.nextCursor);
  const original=await get(next);
  rows[2].latestMessageTimestamp=stamp(58);
  rows.splice(rows.findIndex(r=>r.id==='25'),1);
  await get(queue+cold);
  const frozen=await get(next);
  assert.equal(frozen.threads[0].id,original.threads[0].id);
  assert.ok(frozen.threads.every(r=>r.id!=='25' && !first.threads.some(t=>t.id===r.id)));
  assert.equal(frozen.updatedAt,first.updatedAt);
  assert.equal((await get(next+'&q=outro')).status,409);
  assert.equal((await get(next.replace('.10.','.11.'))).status,409);
  env.SOLVE_HUBSPOT_TOKEN='rotacao-ficticia';
  assert.equal((await get(next)).status,409);
});

test('caminho quente faz zero GETs HubSpot, ordena mensagens e autoriza o copiloto além da primeira página',async()=>{
  const records=Array.from({length:30},(_,i)=>({...thread(i+1),name:'Contato de teste',preview:'Resumo fictício'}));
  const asks=[];
  const mirror={queue:async scope=>{asks.push(scope);return {threads:records,updatedAt:stamp(59)};},
    history:async (scope,id,after,limit)=>{
      asks.push(scope);
      assert.equal(id,'2'); assert.equal(limit,20);
      return {messages:Array.from({length:20},(_,i)=>({id:'m'+(20-i),kind:i===19?'out':'in',author:'Teste',text:'Texto de teste',createdAt:stamp(20-i)})),
        nextAfter:null};
    }};
  const {handler,get,calls}=setup(mirror);
  const scope=await handler.activeScope({headers,socket});
  assert.ok(scope.version);assert.equal(calls.length,0);
  assert.deepEqual(Object.keys(scope).sort(),['channelAccountId','inboxId','version']);
  const first=await get(queue+cold);
  await get(following(first.nextCursor));
  const page=await get(queue+'/2/messages?limit=20');
  assert.equal(page.source,'mirror');assert.equal(page.messages.length,20);
  assert.deepEqual(page.messages.map(m=>m.id),Array.from({length:20},(_,i)=>'m'+(i+1)));
  assert.equal((await handler.resolveHistory({headers,socket},'2','m20')).turnMessageIds.length,19);
  assert.ok(asks.every(s=>JSON.stringify(s)===JSON.stringify(scope)));assert.equal(calls.length,0);
});

test('histórico frio limita a 15, preserva cursor nativo e impede propagar cursor quente sem cobertura',async()=>{
  const {get,calls}=setup({queue:async()=>null,history:async()=>null});
  await get(queue+cold);
  const url=queue+'/2/messages?limit=20', batch=await get(url);
  assert.equal(batch.status,200);assert.equal(batch.nextAfter,'origem-proxima');
  assert.equal((await get(url+'&after='+batch.nextAfter)).nextAfter,null);
  assert.deepEqual(calls.filter(([path])=>path.endsWith('/messages')).map(c=>c.slice(1)),[['15',null],['15','origem-proxima']]);
  const count=calls.length;
  assert.equal((await get(url+'&after=mirror:123')).status,409);
  assert.equal(calls.length,count);
  assert.equal((await get(queue+'/2/messages?limit=21')).status,400);
});

test('transferência no espelho entre páginas retira a conversa inclusive de um cursor anterior',async()=>{
  let rows=Array.from({length:22},(_,i)=>({...thread(i+1),preview:'Resumo de teste'}));
  const {get,calls}=setup({queue:async()=>({threads:rows,updatedAt:stamp(59)}),history:()=>assert.fail()});
  const first=await get(queue+cold);
  rows=rows.filter(r=>r.id!=='11');
  const next=await get(following(first.nextCursor));
  assert.equal(next.status,200);assert.equal(next.total,21);assert.ok(next.threads.every(r=>r.id!=='11'));
  assert.equal((await get(queue+'/11/messages?limit=20')).status,404);
  assert.equal(calls.length,0);
});

test('transferência remove a thread de páginas e histórico e nega escopo revogado até revalidar a origem',async()=>{
  const {handler,get,state,calls}=setup();
  await assert.rejects(handler.activeScope({headers:{host:'externo'},socket}),{status:403});
  const first=await get(queue+cold);
  state.transfer='25';
  assert.equal((await get(queue+'/previews?ids=25')).status,404);
  assert.ok((await get(following(first.nextCursor))).threads.every(r=>r.id!=='25'));
  assert.equal((await get(queue+'/25/messages')).status,404);
  state.deny=true;
  assert.equal((await get(queue+'/30/messages?limit=20')).status,403);
  await assert.rejects(handler.activeScope({headers,socket}),{status:403});
  const count=calls.length;
  assert.equal((await get(following(first.nextCursor))).status,409);assert.equal(calls.length,count);
  state.deny=false;
  await get(queue+cold);
  assert.ok((await handler.activeScope({headers,socket})).version);
});
