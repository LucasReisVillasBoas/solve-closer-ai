import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createGovernance } from '../../server/governance.mjs';
import { createCheckpointMiddleware } from '../../server/checkpoint.mjs';

const localModule = process.env.SOLVE_TEST_PGLITE_MODULE;
const { PGlite } = await import(localModule ? pathToFileURL(resolve(localModule)).href : '@electric-sql/pglite');
const db = await PGlite.create();
const root = await mkdtemp(join(tmpdir(),'solve-governance-flow-'));
const secrets = ['SENTINELA_TOKEN_HUB_FICTICIO','SENTINELA_TEXTO_RESPOSTA_PRIVADA','sb_secret_chave_de_teste'];
const org = '71cb925e-a6bf-4ce1-a0da-d4a5c700516c';
const env = {SOLVE_GOVERNANCE_SUPABASE_ENABLED:'true',SOLVE_SUPABASE_ENABLED:'false',
  SOLVE_SUPABASE_URL:'http://127.0.0.1:54321',SOLVE_SUPABASE_SERVICE_ROLE_KEY:secrets[2],
  SOLVE_SUPABASE_ORG_ID:org,SOLVE_GOVERNANCE_ENVIRONMENT:'test'};
const hubCalls=[], rpcCounts={write:0,query:0};
let denyChannels=false;
const catalog = {
  inboxes:[{id:'42',name:'Caixa sintética'}], channels:[{id:'3',name:'WhatsApp'}],
  'channel-accounts':[{id:'51',name:'Conta sintética',channelId:'3',inboxId:'42'}]
};

// The test transport replaces only the network hop. Each RPC runs the migrated SQL as
// service_role. Neither the DB results nor the governance read/write adapters are mocked.
async function transport(url, init) {
  if (url.hostname==='api.hubapi.com') {
    const name=url.pathname.split('/').at(-1);
    assert.ok(Object.hasOwn(catalog,name));
    assert.equal(init.method ?? 'GET','GET');
    assert.equal(init.headers.Authorization,'Bearer '+secrets[0]);
    hubCalls.push(name);
    if (denyChannels && name==='channels') {
      return Response.json({category:'MISSING_SCOPES',message:secrets[1],token:secrets[0]},{status:403});
    }
    return Response.json({results:catalog[name],unapprovedPrivateText:secrets[1]});
  }
  assert.equal(url.origin,env.SOLVE_SUPABASE_URL);
  assert.equal(init.method,'POST');
  assert.equal(init.headers.apikey,secrets[2]);
  const p=JSON.parse(init.body);
  assert.equal(p.p_org,org);
  return db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    let result;
    if (url.pathname==='/rest/v1/rpc/solve_governance_write_v1') {
      rpcCounts.write++;
      result=await tx.query('select public.solve_governance_write_v1($1::uuid,$2::text,$3::jsonb,$4::int,$5::int) value',
        [p.p_org,p.p_environment,JSON.stringify(p.p_events),p.p_metadata_days,p.p_payload_days]);
    } else {
      assert.equal(url.pathname,'/rest/v1/rpc/solve_governance_query_v1');
      rpcCounts.query++;
      result=await tx.query('select public.solve_governance_query_v1($1::text,$2::uuid,$3::text[],$4::jsonb) value',
        [p.p_kind,p.p_org,p.p_environments,JSON.stringify(p.p_params)]);
    }
    return Response.json(result.rows[0].value);
  });
}

async function openDesk(directory) {
  const governance=createGovernance(env,{fetchImpl:transport,directory});
  const checkpoint=createCheckpointMiddleware(env,governance.fetch,()=>undefined,governance.share,governance.observeRequest);
  const http=createServer((req,res)=>governance.middleware(req,res,()=>governance.api(req,res,
    ()=>checkpoint(req,res,()=>res.writeHead(404).end()))));
  await new Promise((resolve,reject)=>{http.on('error',reject); http.listen(0,'127.0.0.1',resolve);});
  const origin='http://127.0.0.1:'+http.address().port;
  async function read(path,body) {
    const response=await fetch(origin+path,{method:body ? 'POST' : 'GET',headers:{Origin:origin,
      ...(body ? {'Content-Type':'application/json'} : {})},body:body ? JSON.stringify(body) : undefined});
    return {status:response.status,data:await response.json()};
  }
  return {read,flush:governance.flush,async close() {
    await new Promise(resolve=>{http.close(resolve);http.closeAllConnections();});
    await governance.close();
  }};
}

function checkSanitization(value) {
  for (const marker of secrets) assert.ok(!JSON.stringify(value).includes(marker),'Conteúdo privado chegou ao histórico auditado');
}
const requestList='/api/governance/requests?direction=out&provider=hubspot';
let first, restarted;
try {
  await db.exec('create role anon; create role authenticated; create role service_role; create schema solve_mesa_private; grant usage on schema solve_mesa_private to service_role;');
  await db.exec(await readFile(new URL('../migrations/202612100002_governanca.sql',import.meta.url),'utf8'));
  first=await openDesk(join(root,'first'));
  const ok=await first.read('/api/config/hubspot/test',{token:secrets[0]});
  assert.equal(ok.status,200);
  assert.equal(ok.data.accounts[0].id,'51');
  const list=await first.read(requestList);
  assert.equal(list.status,200);
  assert.equal(list.data.events.length,3);
  const goodTraceId=list.data.events[0].traceId;
  const trace=await first.read('/api/governance/traces/'+goodTraceId);
  assert.equal(trace.status,200);
  const goodTrace=trace.data.events;
  assert.equal(goodTrace.length,4);
  const parent=goodTrace.find(e=>e.direction==='in');
  assert.equal(parent.operation,'hubspot.test');
  assert.equal(parent.status,200);
  const children=goodTrace.filter(e=>e.direction==='out');
  assert.deepEqual(children.map(e=>e.operation).sort(),['accounts.list','channels.list','inboxes.list']);
  assert.ok(children.every(e=>e.parentId===parent.id && e.status===200 && e.provider==='hubspot'));
  assert.deepEqual([...hubCalls].sort(),Object.keys(catalog).sort());

  denyChannels=true;
  const failed=await first.read('/api/config/hubspot/test',{token:secrets[0]});
  assert.equal(failed.status,403);
  checkSanitization(failed.data);
  await first.flush();
  const secondList=await first.read(requestList);
  const denied=secondList.data.events.find(e=>e.status===403);
  assert.ok(denied && denied.traceId!==goodTraceId);
  const detail=await first.read('/api/governance/requests/'+denied.id);
  assert.equal(detail.data.event.status,403);
  assert.equal(detail.data.event.outcome,'error');
  checkSanitization(detail);
  const deniedTrace=(await first.read('/api/governance/traces/'+denied.traceId)).data.events;
  assert.equal(deniedTrace.filter(e=>e.direction==='out').length,3);
  assert.equal(deniedTrace.find(e=>e.direction==='in').status,403);
  const ids=secondList.data.events.map(e=>e.id).sort();
  assert.equal(ids.length,6);
  await first.close(); first=null;

  const stored=await db.query('select e.id,e.metadata,p.request,p.response from solve_mesa_private.api_request_events e left join solve_mesa_private.api_request_payloads p using(org_id,environment,id) where e.org_id=$1::uuid',[org]);
  assert.deepEqual(stored.rows.filter(r=>r.metadata.provider==='hubspot').map(r=>r.id).sort(),ids);
  checkSanitization(stored.rows);
  const before=rpcCounts.query;
  const freshDir=await mkdtemp(join(root,'empty-'));
  assert.deepEqual(await readdir(freshDir),[]);
  restarted=await openDesk(freshDir);
  const fromDb=await restarted.read(requestList);
  assert.deepEqual(fromDb.data.events.map(e=>e.id).sort(),ids);
  const restored=(await restarted.read('/api/governance/traces/'+goodTraceId)).data.events;
  assert.deepEqual(restored.map(e=>e.id).sort(),goodTrace.map(e=>e.id).sort());
  assert.ok(rpcCounts.query>=before+2);
  assert.equal(hubCalls.length,6);
  const dbVersion=(await db.query('show server_version')).rows[0].server_version;
  console.log('PostgreSQL '+dbVersion+' · 1 entrada e 3 saídas na descoberta; 403 sanitizado; 6 IDs de saídas preservados em SQLite nova; 0 novas chamadas ao HubSpot na retomada.');
} finally {
  try { if (first) await first.close(); if (restarted) await restarted.close(); }
  finally { await db.close(); await rm(root,{recursive:true,force:true}); }
}
