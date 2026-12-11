import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createGovernanceCapture} from '../server/governance-capture.mjs';
import {discoverHubSpot} from '../server/discovery.mjs';

const secret = 'NEVER-PERSIST-XYZ';
const hub = 'https://api.hubapi.com/conversations/v3/conversations/';
const db = 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co/rest/v1/rpc/solve_mesa_store_v1';
const connection = '00000000-0000-4000-b000-000000000002';
const organization = '00000000-0000-4000-b000-000000000001';
function setup(fetchImpl, options = {}) {
  const events = [];
  const capture = createGovernanceCapture({fetchImpl, record: async event => {events.push(structuredClone(event));},
    env:{SOLVE_SUPABASE_ORG_ID:organization,SOLVE_SUPABASE_CONNECTION_ID:connection}, ...options});
  return {capture,events};
}
async function serve(t, capture, handler) {
  const server = createServer((req,res) => capture.middleware(req,res, () => handler(req,res)));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  return 'http://127.0.0.1:' + server.address().port;
}
const final = events => events.filter(event=>event.revision===2);

test('descoberta real com provedor fictício tem uma entrada e três saídas, preservando o contrato do fetch',async t=>{
  const seen = [];
  const {capture,events} = setup(async (url,init)=>{
    const resource=url.pathname.split('/').at(-1);
    seen.push(resource);
    assert.equal(init.headers.Authorization,'Bearer '+secret);
    assert.ok(events.some(row=>row.revision===1 && row.route===url.pathname));
    const rows={inboxes:[{id:'43',name:secret}],channels:[{id:'7',name:'WhatsApp'}],
      'channel-accounts':[{id:'9',name:secret,inboxId:'43',channelId:'7'}]};
    return Response.json({results:rows[resource]});
  });
  const origin=await serve(t,capture,async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const input=JSON.parse(raw);
    capture.observeRequest(input);
    const data=await discoverHubSpot(input.token,capture.fetch);
    res.writeHead(200,{'Content-Type':'application/json','Set-Cookie':secret});
    res.end(JSON.stringify(data));
  });
  const response=await fetch(origin+'/api/config/hubspot/test?private='+secret,{
    method:'POST',headers:{'Content-Type':'application/json',Cookie:secret},body:JSON.stringify({token:secret})});
  assert.equal((await response.json()).accounts[0].name,secret);
  assert.equal(seen.length,3);
  const done=final(events);
  assert.equal(done.length,4);
  const parent=done.find(x=>x.direction==='in');
  assert.deepEqual(parent.request.body,{hasToken:true,hasInboxSelection:false,hasChannelSelection:false});
  assert.equal(events.find(x=>x.id===parent.id && x.revision===1).request.bodyState,'protected');
  assert.deepEqual(parent.response.body,{inboxes:1,accounts:1});
  assert.equal(done.filter(x=>x.parentId===parent.id && x.traceId===parent.traceId).length,3);
  assert.ok(done.every(x=>x.orgId===organization && x.connectionId===null));
  assert.ok(done.filter(x=>x.direction==='out').every(x=>x.response.body.count===1));
  assert.equal(JSON.stringify(events).includes(secret),false);
  for(const event of done)assert.deepEqual(events.filter(x=>x.id===event.id).map(x=>x.revision),[1,2]);
});

test('normaliza IDs, queries e cabeçalhos, separa tentativas e distingue timeout de resposta HTTP',async()=>{
  let hits=0;
  const {capture,events}=setup(async()=>{
    if(++hits===1)return Response.json({category:'RATE_LIMITS',message:secret},{status:429,
      headers:{'Retry-After':'12','x-hubspot-ratelimit-remaining':secret}});
    if(hits===2)throw new DOMException(secret,'TimeoutError');
    return Response.json({results:[{type:'COMMENT',text:secret},{type:'MESSAGE',direction:'INCOMING',senders:[secret]}]});
  });
  await capture.runJob('discovery',async()=>{
    const url=hub+'threads/'+secret+'/messages?after='+secret+'&sort=-createdAt&limit=30';
    assert.equal((await capture.fetch(url)).status,429);
    await assert.rejects(capture.fetch(url),{name:'TimeoutError'});
    assert.equal((await (await capture.fetch(url)).json()).results.length,2);
  },{origin:'cli'});
  const calls=final(events).filter(x=>x.direction==='out');
  assert.deepEqual(calls.map(x=>x.attempt),[1,2,3]);
  assert.deepEqual(calls.map(x=>x.status),[429,null,200]);
  assert.equal(calls[1].response.bodyState,'no_response');
  assert.equal(calls[1].transportError,'timeout');
  assert.deepEqual(calls[0].response.body,{code:'RATE_LIMITS'});
  assert.deepEqual(calls[0].response.headers,{'content-type':'application/json','retry-after':12});
  assert.deepEqual(calls[0].request.query,{limit:30,sort:'-createdAt',hasCursor:true});
  assert.deepEqual(calls[2].response.body,{count:2,hasNextPage:false,incoming:1,outgoing:0,notes:1});
  assert.equal(calls[0].route,'/conversations/v3/conversations/threads/:id/messages');
  assert.ok(calls.every(x=>x.origin==='cli'));
  assert.equal(JSON.stringify(events).includes(secret),false);
});

test('proíbe conteúdo de RPC, Auth, endpoints desconhecidos e detalhes de auditoria',async t=>{
  const {capture,events}=setup(async()=>Response.json({token:secret,access_token:secret,results:[secret]}));
  const rpc=await capture.fetch(db,{method:'POST',headers:{apikey:secret,'Content-Type':'application/json'},
    body:JSON.stringify({p_op:'load',p_token:secret,p_org:secret})});
  assert.equal((await rpc.json()).token,secret);
  for(const suffix of ['/auth/v1/user','/rest/v1/rpc/solve_governance_query_v1','/rest/v1/rpc/'+secret]){
    await capture.fetch(new URL(suffix,db));
  }
  await capture.fetch('https://'+secret.toLowerCase()+'.example/'+secret);
  const origin=await serve(t,capture,(_,res)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({secret}));});
  await (await fetch(origin+'/api/governance/requests/'+secret)).text();
  await (await fetch(origin+'/playbook-operacional.html')).text();
  await (await fetch(origin+'/api/'+secret)).text();
  await (await fetch(origin+'/assets/a.js')).text();
  const done=final(events);
  assert.equal(done.length,8);
  assert.deepEqual(done.map(x=>x.operation),['storage.load','auth.user','governance.query','rpc.unknown','http.unknown',
    'governance.requests.detail','playbook.read','api.unknown']);
  assert.ok(done.every(x=>x.response.bodyState==='protected'));
  assert.deepEqual(done[0].request.body,{operation:'load'});
  assert.equal(JSON.stringify(events).toLowerCase().includes(secret.toLowerCase()),false);
});

test('limita JSON grande ou detalhamento acima do limite e preserva a leitura original',async()=>{
  const big=JSON.stringify({results:[{text:secret.repeat(30000)}]});
  const {capture,events}=setup(async(url)=>url.endsWith('threads') ? new Response(big,{headers:{'Content-Type':'application/json'}}) : Response.json({results:[]}),
    {env:{SOLVE_GOVERNANCE_MAX_BODY_BYTES:'2'}});
  assert.equal((await (await capture.fetch(hub+'threads')).text()).length,big.length);
  await capture.fetch(hub+'channels');
  assert.ok(final(events).every(x=>x.response.bodyState==='truncated' && x.response.body===null));
  assert.equal(JSON.stringify(events).includes(secret),false);
});

test('duas atualizações compartilham um transporte e os traces indicam o vínculo',async t=>{
  const sent=Promise.withResolvers(), release=Promise.withResolvers(), joined=Promise.withResolvers();
  let hits=0,incoming=0;
  const {capture,events}=setup(async()=>{
    hits++;sent.resolve();await release.promise;
    return Response.json({results:[]});
  });
  const origin=await serve(t,capture,async(_,res)=>{
    const result=capture.share('fila-da-conexao-de-teste',()=>capture.fetch(hub+'threads'));
    if(++incoming===2)joined.resolve();
    await result;
    res.end();
  });
  const a=fetch(origin+'/api/hubspot/threads');await sent.promise;
  const b=fetch(origin+'/api/hubspot/threads');await joined.promise;release.resolve();
  await Promise.all([a,b]);
  const entries=final(events);
  const parents=entries.filter(x=>x.direction==='in');
  const out=entries.find(x=>x.direction==='out');
  assert.equal(hits,1);assert.equal(entries.length,3);
  assert.equal(parents.length,2);
  assert.deepEqual(new Set([out.traceId,...out.relatedTraceIds]),new Set(parents.map(x=>x.traceId)));
});

test('falha no início impede despacho; falha na finalização preserva a resposta e sinaliza saúde',async t=>{
  let dispatched=0;
  const blocked=setup(()=>{dispatched++;}, {record:async()=>{throw Error(secret);},
    canReadHealth:req=>req.headers['x-authorized-fixture']==='local',
    getHealth:()=>({degraded:true,capacityExceeded:true,pending:15,storage:'local',private:secret})});
  await assert.rejects(blocked.capture.fetch(hub+'threads'));
  assert.equal(dispatched,0);
  const origin=await serve(t,blocked.capture,()=>assert.fail('A operação não deve executar'));
  const denied=await fetch(origin+'/api/governance/summary');
  assert.deepEqual(Object.keys(await denied.json()).sort(),['code','error']);
  const cross=await fetch(origin+'/api/governance/summary',{headers:{'x-authorized-fixture':'local',origin:'https://outro.invalid'}});
  assert.deepEqual(Object.keys(await cross.json()).sort(),['code','error']);
  const stopped=await fetch(origin+'/api/governance/summary',{headers:{'x-authorized-fixture':'local'}});
  assert.equal(stopped.status,503);
  const health=await stopped.json();assert.equal(health.health.pending,15);
  assert.equal(JSON.stringify(health).includes(secret),false);
  let failed=0;
  const finishing=setup(async()=>new Response(null,{status:204}),{record:async event=>{
    if(event.revision===2)throw Error(secret);
  },onRecordError:()=>{failed++;}});
  assert.equal((await finishing.capture.fetch(hub+'threads')).status,204);
  assert.equal(failed,1);
});

test('registra as seleções da entrada e a quantidade de threads da RPC sem duplicar conteúdo',async t=>{
  const {capture,events}=setup(async()=>Response.json(true));
  const origin=await serve(t,capture,async(req,res)=>{
    let raw='';for await(const part of req)raw+=part;
    capture.observeRequest(JSON.parse(raw));
    await capture.fetch(db,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({p_op:'cache_write',p_token:secret,p_org:secret,p_payload:{
        threads:[{id:secret,name:secret,preview:secret}]
      }})});
    res.writeHead(200,{'content-type':'application/json'});res.end('{"configured":true}');
  });
  await (await fetch(origin+'/api/config/hubspot',{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({inboxId:secret,channelAccountId:secret,nested:{token:secret}})})).text();
  const done=final(events);
  assert.deepEqual(done[0].request.body,{operation:'cache_write',threads:1});
  assert.deepEqual(done[0].response.body,{completed:true});
  assert.deepEqual(done[1].request.body,{hasToken:false,hasInboxSelection:true,hasChannelSelection:true});
  assert.equal(JSON.stringify(events).includes(secret),false);
});
