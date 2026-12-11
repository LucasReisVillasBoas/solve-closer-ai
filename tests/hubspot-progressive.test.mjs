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
    calls.push([path,url.searchParams.get('limit'),url.searchParams.get('after'),url.searchParams.get('sort'),url.searchParams.get('latestMessageTimestampAfter')]);
    if (state.hold) await state.hold;
    if (state.limited) return new Response(null,{status:429});
    if(state.deny) return new Response(null,{status:403});
    if(path==='threads') return Response.json(state.list?state.list(url,rows):{results:rows});
    const [,id,sub]=path.split('/');
    if(!sub) return Response.json({...thread(Number(id)),...(state.transfer===id?{inboxId:'99'}:{})});
    const after=url.searchParams.get('after');
    return Response.json(state.messages?state.messages(id,after):{results:[rawMessage(Number(id))],...(after?{}:{paging:{next:{after:'origem-proxima'}}})});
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
  assert.deepEqual(calls.filter(([path])=>path.endsWith('/messages')).map(c=>c.slice(1,3)),[['15',null],['15','origem-proxima']]);
  const count=calls.length;
  assert.equal((await get(url+'&after=mirror:123')).status,409);
  assert.equal(calls.length,count);
  assert.equal((await get(queue+'/2/messages?limit=21')).status,400);
});

test('fresh recupera a mensagem nova da origem, mantém cursores nativos e bloqueia acesso revogado',async()=>{
  let historyReads=0,excluded=false;
  const {get,calls,state}=setup({queue:async()=>({threads:[thread(2)],updatedAt:stamp(10)}),
    visible:async(_scope,ids)=>excluded?[]:ids,history:async()=>{historyReads++;return {messages:[],nextAfter:null};}});
  await get(queue+cold);
  const head=queue+'/2/messages?limit=15&fresh=1';
  const result=await get(head);
  assert.equal(result.status,200);assert.equal(result.source,'hubspot');
  assert.equal(result.messages[0].id,'m2');assert.equal(result.nextAfter,'origem-proxima');
  assert.equal((await get(head+'&after=origem-proxima')).nextAfter,null);
  const count=calls.length;
  assert.equal((await get(head+'&after=mirror:velho')).status,409);
  assert.equal(calls.length,count);assert.equal(historyReads,0);
  state.limited=true;assert.equal((await get(head)).status,429);state.limited=false;
  excluded=true;assert.equal((await get(head)).status,404);
});

test('fresh sobrepõe atividade da fila, compartilha a leitura e não recarrega catálogo ou todas as prévias',async()=>{
  const old=Array.from({length:27},(_,i)=>thread(i+1));
  let visible=true;
  const {get,calls,state}=setup({queue:async()=>({threads:old,updatedAt:stamp(40)}),
    visible:async(_scope,ids)=>visible?ids:ids.filter(id=>id!=='37')});
  const first=await get(queue+cold);
  const fresh=queue+cold+'&fresh=1';
  let release;state.hold=new Promise(done=>release=done);
  const together=Promise.all([get(fresh),get(fresh+'&status=OPEN')]);
  await new Promise(done=>setImmediate(done));release();state.hold=null;
  const [current,open]=await together;
  assert.equal(current.status,200);assert.equal(current.threads[0].id,'37');
  assert.equal(open.threads[0].id,'37');assert.equal(open.threads.every(r=>r.status==='OPEN'),true);
  assert.deepEqual(calls.map(call=>call[3]),['latestMessageTimestamp','id']);assert.ok(calls[0][4]);
  const next=await get(following(first.nextCursor));
  assert.equal(next.threads[0].id,'17');
  await get(fresh);
  assert.equal(calls.length,2);
  visible=false;
  assert.ok((await get(fresh)).threads.every(t=>t.id!=='37'));
});

test('aos cinco segundos a fila consulta a origem; 429 não mascara a falha e a busca reaproveita prévias por revisão',async t=>{
  const {get,calls,rows,state}=setup();
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const fresh=queue+cold+'&fresh=1';
  await get(fresh);
  const search=fresh+'&q=alvaro&status=OPEN';
  assert.deepEqual((await get(search)).threads.map(t=>t.id),['1']);
  const count=calls.length, reads=calls.filter(([p])=>p.endsWith('/messages')).length;
  now+=4999;await get(fresh);assert.equal(calls.length,count);
  now++;
  state.limited=true;
  assert.equal((await get(fresh)).status,429);
  state.limited=false;
  rows.unshift(thread(50));
  assert.equal((await get(fresh)).threads[0].id,'50');
  now+=65_000;
  await get(search);
  assert.equal(calls.filter(([p])=>p.endsWith('/messages')).length,reads+1);
  assert.equal(calls.slice(count).filter(([, , ,sort])=>sort==='id').length,0);
});

test('históricos fresh simultâneos da mesma página compartilham a leitura sem reutilizá-la na próxima atualização',async()=>{
  const {get,calls,state}=setup();
  await get(queue+cold);
  const url=queue+'/2/messages?limit=15&fresh=1';
  let release;state.hold=new Promise(done=>release=done);
  const together=Promise.all([get(url),get(url)]);
  await new Promise(done=>setImmediate(done));release();state.hold=null;
  assert.ok((await together).every(response=>response.source==='hubspot'));
  assert.equal(calls.filter(([p])=>p.endsWith('/messages')).length,1);
  await get(url);
  assert.equal(calls.filter(([p])=>p.endsWith('/messages')).length,2);
});

test('anexos fresh mantêm o arquivo já armazenado, sem misturar textos ou anexos retirados, com uma leitura por página',async()=>{
  const mirrored=[];
  const stored=id=>({fileId:id,name:'nome antigo',status:'stored',object:'nao-expor'});
  const {get,state}=setup({queue:async()=>({threads:[thread(2)],updatedAt:stamp(10)}),visible:async(_s,ids)=>ids,
    history:async(_scope,id,after)=>{
      mirrored.push(after);
      return {messages:[{id:after?'old':'m2',text:'Mensagem obsoleta',attachments:[stored('11'),stored('22')]}]};
    }});
  const files=[{fileId:11,fileName:'documento-teste.pdf',url:'nao-expor'},{fileId:'33',name:'recente.pdf'}];
  state.messages=(_id,after)=>({results:[{...rawMessage(2),id:after?'old':'m2',attachments:files,text:'Mensagem atual'}],
    ...(after?{}:{paging:{next:{after:'nativa'}}})});
  await get(queue+cold);
  const url=queue+'/2/messages?limit=15&fresh=1';
  const page=await get(url);
  assert.deepEqual(page.messages[0].attachments,[{fileId:'11',name:'documento-teste.pdf',status:'stored'},
    {fileId:'33',name:'recente.pdf',status:'unavailable'}]);
  assert.equal(page.messages[0].text,'Mensagem atual'); assert.ok(!JSON.stringify(page).includes('nao-expor'));
  assert.deepEqual((await get(url+'&after=nativa')).messages[0].attachments,page.messages[0].attachments);
  assert.equal(mirrored.length,2);assert.equal(mirrored[0],null);assert.match(mirrored[1],/^mirror:.*:2:m2$/);
  state.messages=()=>({results:[rawMessage(2)]});
  assert.equal((await get(url)).messages[0].attachments,undefined);assert.equal(mirrored.length,2);
});

test('falta de cópia ou indisponibilidade de metadados preserva o texto fresh; revogação nega a página',async()=>{
  let failure=0;
  const {get,state}=setup({queue:async()=>({threads:[thread(2)],updatedAt:stamp(10)}),visible:async(_scope,ids)=>ids,
    history:async()=>{if(failure)throw Object.assign(new Error(),{status:failure});return null;}});
  state.messages=()=>({results:[{...rawMessage(2),attachments:[{fileId:'23',name:'texto.pdf'}]}]});
  await get(queue+cold);
  const url=queue+'/2/messages?limit=15&fresh=1';
  for(failure of [0,503]) {
    const page=await get(url);
    assert.equal(page.status,200);assert.equal(page.messages[0].text,'Mensagem 2');
    assert.deepEqual(page.messages[0].attachments,[{fileId:'23',name:'texto.pdf',status:'unavailable'}]);
  }
  failure=403;assert.equal((await get(url)).status,403);
});

test('janela saturada avança por atividade com sobreposição e descobre a última thread sem varrer o portal',async()=>{
  const {rows,get,calls,state}=setup({queue:async()=>({threads:[thread(1)],updatedAt:stamp(2)})});
  rows.splice(0,rows.length,...Array.from({length:620},(_,i)=>thread(i+1)));
  state.list=(url,all)=>{
    assert.equal(url.searchParams.get('sort'),'latestMessageTimestamp');
    const after=Date.parse(url.searchParams.get('latestMessageTimestampAfter'));
    const window=all.filter(r=>Date.parse(r.latestMessageTimestamp)>after);
    return {results:window.slice(0,500),...(window.length>500?{paging:{next:{after:'cursor-inaplicável'}}}:{})};
  };
  const result=await get(queue+cold+'&fresh=1');
  assert.equal(result.status,200);assert.equal(result.threads[0].id,'620');assert.equal(result.total,100);
  assert.equal(calls.length,2);assert.equal(Date.parse(calls[1][4]),Date.parse(stamp(500))-1);
});

test('espelho com só as dez mais novas não limita as cinquenta threads na primeira atualização direta',async t=>{
  const all=Array.from({length:50},(_,i)=>thread(i+1));
  const {rows,get,calls,state}=setup({queue:async()=>({threads:all.slice(-10),updatedAt:stamp(55)})});
  rows.splice(0,rows.length,...all);
  state.list=(url,records)=>{
    const after=url.searchParams.get('latestMessageTimestampAfter');
    return {results:after?records.filter(r=>Date.parse(r.latestMessageTimestamp)>Date.parse(after)):records};
  };
  let now=Date.now();t.mock.method(Date,'now',()=>now);
  assert.equal((await get(queue+cold)).total,10);
  const fresh=queue+cold+'&fresh=1';
  const first=await get(fresh);
  assert.equal(first.total,50);assert.equal(first.threads[0].id,'50');assert.ok(first.nextCursor);
  assert.equal((await get(following(first.nextCursor))).threads[0].id,'40');
  assert.deepEqual((await get(fresh+'&q=alvaro')).threads.map(r=>r.id),['1']);
  const scans=calls.filter(call=>call[3]==='id').length;
  assert.equal(scans,1);
  now+=5000;
  assert.equal((await get(fresh)).total,50);assert.equal(calls.filter(call=>call[3]==='id').length,scans);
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
