import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import {createMirrorWake} from '../server/governance-realtime.mjs';
import {createLiveFeed} from '../server/live-feed.mjs';

const org='11111111-1111-4111-8111-111111111111',connection='22222222-2222-4222-8222-222222222222';
const scope={inboxId:'12',channelAccountId:'13',version:'33333333-3333-4333-8333-333333333333'};
const env={SOLVE_MIRROR_ENABLED:'true',SOLVE_SUPABASE_ORG_ID:org,SOLVE_SUPABASE_CONNECTION_ID:connection,
  SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_secret_synthetic',SOLVE_SUPABASE_URL:'http://127.0.0.1:54321'};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate){for(let i=0;i<300;i++){if(predicate())return;await pause(3);}assert.fail('O evento esperado não chegou.');}
class MockSocket extends EventTarget {
  frames=[];closed=false;
  send(text){this.frames.push(JSON.parse(text));}
  close(){this.closed=true;this.dispatchEvent(new Event('close'));}
  frame(data){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)}));}
  join(){
    this.dispatchEvent(new Event('open'));
    const j=this.frames[0];
    this.frame({topic:j.topic,event:'phx_reply',ref:j.ref,payload:{status:'ok'}});
    return j;
  }
  notify(){this.frame({topic:this.frames[0].topic,event:'broadcast',payload:{event:'wake',payload:{threadId:'INJETADO'}}});}
}
function fixture(options={}) {
  const sockets=[],jobs=[],dialArgs=[];
  const governance={runJob:async(name,work)=>{const row={name};jobs.push(row);try{await work();row.ok=true;}catch{row.ok=false;throw Error('Falha registrada');}}};
  const wake=createMirrorWake(env,governance,{dial:(url,headers)=>{dialArgs.push({url:String(url),headers});const s=new MockSocket();sockets.push(s);return s;},
    retryMs:5,heartbeatMs:1000,joinMs:1000,...options});
  return {sockets,jobs,wake,dialArgs};
}
function startFeed(feed,last) {
  const req={method:'GET',url:'/api/hubspot/live',socket:{remoteAddress:'127.0.0.1'},headers:{host:'localhost',...(last?{'last-event-id':last}:{})}};
  const res=Object.assign(new EventEmitter(),{text:'',writeHead(status){this.status=status;this.headersSent=true;},
    write(text){this.text+=text;},end(){if(!this.writableEnded){this.writableEnded=true;this.emit('close');}}});
  const done=feed(req,res,()=>assert.fail());
  return {res,done};
}

test('uma conexão privada por escopo, chave somente em header e reconexão com trilha sem segredo',async t=>{
  const {sockets,jobs,wake,dialArgs}=fixture();t.after(()=>wake.close());
  let wakes=0;
  const a=wake.subscribe(scope,()=>wakes++), b=wake.subscribe(scope,()=>wakes++);
  assert.equal(wake.subscribe({...scope,version:'versao-sem-espelho'},()=>{}),null);
  await until(()=>sockets.length===1);
  assert.equal(dialArgs[0].url,'ws://127.0.0.1:54321/realtime/v1/websocket?vsn=1.0.0');
  assert.equal(dialArgs[0].headers.apikey,env.SOLVE_SUPABASE_SERVICE_ROLE_KEY);
  const join=sockets[0].join();
  assert.ok(join.payload.config.private);
  assert.equal(join.topic,'realtime:solve-mirror:v1:'+org+':'+connection+':'+scope.version+':12:13');
  assert.deepEqual(join.payload.config.postgres_changes,[]);
  assert.equal(a.healthy(),true);assert.equal(b.healthy(),true);
  sockets[0].frame({topic:'realtime:outra-caixa',event:'broadcast',payload:{event:'wake'}});
  sockets[0].frame({topic:join.topic,event:'broadcast',payload:{event:'outro'}});
  assert.equal(wakes,2);
  sockets[0].notify();assert.equal(wakes,4);
  a.close();assert.ok(!sockets[0].closed);
  sockets[0].close();assert.equal(b.healthy(),false);
  await until(()=>sockets.length===2);sockets[1].join();
  await until(()=>jobs[1]?.ok);
  assert.deepEqual(jobs.map(x=>x.name),['mirror.realtime.connect','mirror.realtime.reconnect']);
  assert.ok(!JSON.stringify([jobs,join]).includes(env.SOLVE_SUPABASE_SERVICE_ROLE_KEY));
  b.close();assert.ok(sockets[1].closed);
});

test('upgrade WebSocket do Node envia a credencial sintética no header ao servidor de loopback',async t=>{
  const server=createServer(), peers=new Set();
  const topic=['realtime:solve-mirror:v1',org,connection,scope.version,'12','13'].join(':');
  let upgrade;
  server.on('upgrade',(req,socket)=>{
    peers.add(socket);socket.on('close',()=>peers.delete(socket));
    upgrade={url:req.url,apiKey:req.headers.apikey};
    const accept=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
    socket.once('data',()=>{
      const body=Buffer.from(JSON.stringify({topic,event:'phx_reply',ref:'1',payload:{status:'ok'}}));
      const frame=Buffer.alloc(4);frame[0]=0x81;frame[1]=126;frame.writeUInt16BE(body.length,2);
      socket.write(Buffer.concat([frame,body]));
    });
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));t.after(()=>new Promise(ok=>{server.close(ok);for(const peer of peers)peer.destroy();}));
  const wake=createMirrorWake({...env,SOLVE_SUPABASE_URL:'http://127.0.0.1:'+server.address().port},{runJob:(_op,fn)=>fn()});
  t.after(()=>wake.close());
  const handle=wake.subscribe(scope,()=>{});await until(()=>handle.healthy());
  assert.equal(upgrade.url,'/realtime/v1/websocket?vsn=1.0.0');assert.equal(upgrade.apiKey,env.SOLVE_SUPABASE_SERVICE_ROLE_KEY);
  handle.close();
});

test('aviso durante a leitura acorda SSE, descarta conteúdo do socket, reconcilia avisos perdidos e retoma pelo cursor',async t=>{
  const {sockets,wake}=fixture();const changes=[],reads=[],deferred={};
  let delayed=true,requestScope=scope;
  const mirror={changes:async(s,c)=>{
    reads.push(c);const n=c?Number(c):0;
    const page={changes:changes.slice(n),cursor:String(changes.length)};
    if(delayed){delayed=false;await new Promise(ok=>deferred.release=ok);}
    return page;
  }};
  const feed=createLiveFeed({mirror,activeScope:async()=>requestScope,wake,pollMs:8,reconcileMs:150});
  t.after(()=>feed.close());
  const {res,done}=startFeed(feed);await until(()=>sockets.length && deferred.release);
  sockets[0].join();
  changes.push({kind:'incoming',threadId:'19',revision:1});sockets[0].notify();
  deferred.release();await until(()=>res.text.includes('"revision":"1"'));
  assert.ok(!res.text.includes('INJETADO'));
  const last=res.text.match(/id: ([a-f0-9]+)\.0/)[1]+'.1';
  await pause(15);const count=reads.length; await pause(35);
  assert.equal(reads.length,count,'Socket saudável não repete o polling curto');
  changes.push({kind:'outgoing',threadId:'19',revision:2});
  await until(()=>res.text.includes('"revision":"2"'));
  res.end();await done;
  const other=startFeed(feed,last);await until(()=>other.res.text.includes('"revision":"2"'));
  assert.ok(!other.res.text.includes('"revision":"1"'));
  requestScope={...scope,inboxId:'99'};
  await until(()=>other.res.text.includes('event: reset'));
  await other.done;
});

test('perda de heartbeat reativa polling e admite novo socket sem perder revisões',async t=>{
  const {sockets,wake}=fixture({heartbeatMs:10});t.after(()=>wake.close());
  const handle=wake.subscribe(scope,()=>{});
  await until(()=>sockets.length);sockets[0].join();
  await until(()=>sockets[0].frames.some(m=>m.event==='heartbeat'));
  await until(()=>sockets.length===2);assert.equal(handle.healthy(),false);
  sockets[1].join();assert.ok(handle.healthy());
  handle.close();
});

test('recusa acesso de imediato e revalida a sessão expirada depois da RPC antes de publicar/resetar',async t=>{
  const mirror={changes:async()=>assert.fail('Não deve consultar dados sem autorização')};
  const rejected=createLiveFeed({mirror,activeScope:async()=>scope,authorize:async()=>false});
  const first=startFeed(rejected);await first.done;assert.equal(first.res.status,403);
  let now=Date.now(),checks=0;
  t.mock.method(Date,'now',()=>now);
  mirror.changes=async()=>{now+=15001;return {cursor:'1',reset:true,changes:[{kind:'incoming',threadId:'99',revision:1}]};};
  const feed=createLiveFeed({mirror,activeScope:async()=>scope,authorize:async()=>++checks===1});
  const client=startFeed(feed);await client.done;
  assert.equal(checks,2);assert.equal(client.res.status,200);
  assert.doesNotMatch(client.res.text,/event: (change|reset|checkpoint)/);
});

test('SQL PostgreSQL restringe o tópico mesmo com uma política permissiva e envia somente aviso privado',{skip:!process.env.SOLVE_TEST_PGLITE_MODULE},async()=>{
  const {PGlite}=await import(pathToFileURL(process.env.SOLVE_TEST_PGLITE_MODULE).href);
  const db=new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema realtime; create schema solve_mesa_private;
      create table realtime.messages(topic text,payload jsonb,event text,private boolean);
      create function realtime.topic() returns text language sql stable as $$select current_setting('realtime.topic',true)$$;
      create function realtime.send(jsonb,text,text,boolean) returns void language sql as $$insert into realtime.messages values($3,$1,$2,$4)$$;
      alter table realtime.messages enable row level security;
      create policy broad on realtime.messages for all using(true) with check(true);
      grant usage on schema realtime to anon,authenticated,service_role; grant select,insert on realtime.messages to anon,authenticated,service_role;
      create table solve_mesa_private.mirror_scopes(org_id uuid,connection_id uuid,version uuid,inbox_id text,channel_id text);
      create table solve_mesa_private.mirror_feed(org_id uuid,connection_id uuid,version uuid);
      insert into realtime.messages values('room:open','{}','ok',false);`);
    await db.exec(await readFile(new URL('../supabase/migrations/202612110003_aviso_privado.sql',import.meta.url),'utf8'));
    await db.query('insert into solve_mesa_private.mirror_scopes values($1,$2,$3,$4,$5)',[org,connection,scope.version,'12','13']);
    await db.query('insert into solve_mesa_private.mirror_feed values($1,$2,$3)',[org,connection,scope.version]);
    const topic='solve-mirror:v1:'+org+':'+connection+':'+scope.version+':12:13';
    for(const role of ['anon','authenticated']) {
      await db.exec('set role '+role);
      assert.equal((await db.query('select * from realtime.messages where topic=$1',[topic])).rows.length,0);
      assert.equal((await db.query('select * from realtime.messages')).rows.length,1);
      await db.query("select set_config('realtime.topic',$1,false)",[topic]);
      assert.equal((await db.query('select * from realtime.messages')).rows.length,0);
      await assert.rejects(db.query("insert into realtime.messages values($1,'{}','wake',true)",[topic]));
      await db.exec("reset role; reset realtime.topic");
    }
    await db.exec('set role service_role');
    assert.deepEqual((await db.query('select * from realtime.messages where topic=$1',[topic])).rows,[{topic,payload:{},event:'wake',private:true}]);
  } finally {await db.close();}
});
