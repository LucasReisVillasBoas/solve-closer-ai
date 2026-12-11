import assert from 'node:assert/strict';
import test from 'node:test';
import { createGovernanceRemote } from '../server/governance-remote.mjs';

const org='10000000-0000-4000-8000-000000000001';
const ref='abcdefghijklmnopqrst';
const env={SOLVE_GOVERNANCE_SUPABASE_ENABLED:'true',SOLVE_SUPABASE_URL:'https://'+ref+'.supabase.co',
  SOLVE_GOVERNANCE_PROJECT_REF:ref,SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_secret_ficticia',SOLVE_SUPABASE_ORG_ID:org,
  SOLVE_GOVERNANCE_ENVIRONMENT:'hml'};
const stamp='2026-12-10T10:00:00.000Z';
const fixture={id:'e1',traceId:'t1',startedAt:stamp,environment:'hml',revision:1,provider:'api',outcome:'pending',
  direction:'in',request:{bodyState:'protected',body:null},response:{bodyState:'no_response',body:null}};

test('governança usa ativação própria, ref dedicado ou loopback e dispensa cadastro HubSpot', () => {
  assert.equal(createGovernanceRemote({}),null);
  assert.equal(createGovernanceRemote({...env,SOLVE_SUPABASE_ENABLED:'true',SOLVE_GOVERNANCE_SUPABASE_ENABLED:'false'}),null);
  assert.ok(createGovernanceRemote({...env,SOLVE_SUPABASE_ENABLED:'true',SOLVE_GOVERNANCE_SUPABASE_ENABLED:undefined}));
  for(const change of [{SOLVE_GOVERNANCE_PROJECT_REF:'outro'}, {SOLVE_SUPABASE_URL:'https://example.com'},
    {SOLVE_SUPABASE_URL:'http://'+ref+'.supabase.co'},{SOLVE_SUPABASE_ORG_ID:''},{SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_publishable_ficticia'},
    {SOLVE_GOVERNANCE_READ_ENVIRONMENTS:'prod;anything'}, {SOLVE_GOVERNANCE_PAYLOAD_DAYS:'50'}]) {
    assert.throws(()=>createGovernanceRemote({...env,...change}));
  }
  assert.ok(createGovernanceRemote({...env,SOLVE_SUPABASE_URL:'http://127.0.0.1:54321',SOLVE_GOVERNANCE_PROJECT_REF:''}));
});

test('o gravador isolado escreve lotes idempotentes com organização confiável e limites do ambiente',async ()=>{
  const calls=[];
  const write=async (url,init)=>{
    assert.equal(url.origin,'https://'+ref+'.supabase.co');
    assert.equal(url.pathname,'/rest/v1/rpc/solve_governance_write_v1');
    assert.equal(init.headers.apikey,env.SOLVE_SUPABASE_SERVICE_ROLE_KEY);
    assert.equal(init.redirect,'error');
    calls.push(JSON.parse(init.body));
    return Response.json(true);
  };
  const remote=createGovernanceRemote({...env,SOLVE_GOVERNANCE_METADATA_DAYS:'14',SOLVE_GOVERNANCE_PAYLOAD_DAYS:'0'},write,()=>assert.fail());
  const input=Array.from({length:33},(_,i)=>({...fixture,id:'evt'+i,orgId:'spoof',unlisted:'canary',extraSecret:'discarded'}));
  await remote.write(input);
  assert.deepEqual(calls.map(c=>c.p_events.length),[32,1]);
  assert.ok(calls.every(c=>c.p_org===org && c.p_environment==='hml' && c.p_metadata_days===14 && c.p_payload_days===0));
  assert.ok(!JSON.stringify(calls).includes('spoof') && !JSON.stringify(calls).includes('canary'));
  assert.ok(calls.every(c=>c.p_events.every(e=>!('request' in e) && !('response' in e))));
  await assert.rejects(remote.write([{...fixture,environment:'prod'}]));
  await assert.rejects(remote.write([{...fixture,revision:3}]));
  assert.equal(calls.length,2);
});

test('consultas usam transporte instrumentável, seleção de ambientes confiável, corte e cursor opaco', async()=>{
  const calls=[];
  const read=async(url,init)=>{
    assert.equal(url.pathname,'/rest/v1/rpc/solve_governance_query_v1');
    const body=JSON.parse(init.body);
    calls.push(body);
    if (body.p_kind==='list') return Response.json({events:[fixture],nextKey:[stamp,'e1','hml'],cutoff:stamp});
    if (body.p_kind==='trace') return Response.json({events:[fixture]});
    if (body.p_kind==='detail') return Response.json(null);
    return Response.json({incoming:3,unknown:1});
  };
  const remote=createGovernanceRemote({...env,SOLVE_GOVERNANCE_READ_ENVIRONMENTS:'local,hml'},()=>assert.fail(),read);
  const page=await remote.query('list',{cutoff:stamp,environment:'unlisted',p_org:'spoof',connectionId:'unconfigured',limit:1});
  assert.deepEqual(JSON.parse(Buffer.from(page.nextCursor,'base64url')),[stamp,'e1','hml']);
  await remote.query('list',{cutoff:page.cutoff,cursor:page.nextCursor});
  assert.deepEqual(calls[0].p_environments,['hml','local']);
  assert.equal(calls[0].p_params.environment,'unlisted');
  assert.equal(calls[0].p_params.connectionId,'unconfigured');
  assert.equal(calls[1].p_params.cursorEnvironment,'hml');
  assert.equal(calls[1].p_params.cursorId,'e1');
  assert.equal(await remote.query('detail',{id:'absent'}),null);
  assert.equal((await remote.query('summary')).unknown,1);
  assert.equal((await remote.query('trace',{id:'t1'})).events.length,1);
  await assert.rejects(remote.query('list',{cursor:'***'}));
  await assert.rejects(remote.query('list',{connectionId:'spoof'}));
  await assert.rejects(remote.query('detail',{}));
  assert.ok(!JSON.stringify(calls).includes('spoof'));
});

test('erros de transporte e HTTP são sanitizados em ambos os caminhos',async()=>{
  const secret='detalhe-ficticio-confidencial';
  const remote=createGovernanceRemote(env,async()=>Response.json({error:secret},{status:403}),async()=>{throw new Error(secret);});
  for (const action of [remote.write([fixture]),remote.query('summary')]) {
    await assert.rejects(action, error=>!error.message.includes(secret) && !error.message.includes(env.SOLVE_SUPABASE_SERVICE_ROLE_KEY));
  }
});
