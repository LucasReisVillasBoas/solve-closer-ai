import assert from 'node:assert/strict';
import test from 'node:test';
import { createSupabaseStore } from '../server/supabase-store.mjs';

const org = '00000000-0000-4000-8000-000000000001';
const conn = '00000000-0000-4000-8000-000000000002';
const version = '00000000-0000-4000-8000-000000000003';
const env = { SOLVE_SUPABASE_ENABLED:'true', SOLVE_SUPABASE_URL:'http://127.0.0.1:54321',
  SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_secret_ficticia', SOLVE_SUPABASE_ORG_ID:org, SOLVE_SUPABASE_CONNECTION_ID:conn };
const sample = {token:'token-ficticio-de-teste',inboxId:'12',channelAccountId:'33'};
const now = new Date().toISOString();
const row = { id:'321', name:'Contato fictício', preview:'Exemplo fictício', latestMessageTimestamp:now, status:'OPEN', previewUnavailable:false };
const listing = {threads:[row],updatedAt:now,unavailablePreviews:0};

function api(serve, overrides) {
  const calls = [];
  const adapter = createSupabaseStore({...env,...overrides}, async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(url.href,'http://127.0.0.1:54321/rest/v1/rpc/solve_mesa_store_v1');
    assert.equal(init.method,'POST');
    assert.equal(init.redirect,'error');
    assert.equal(init.cache,'no-store');
    assert.equal(body.p_org,org);
    assert.equal(body.p_connection,conn);
    calls.push(body);
    return Response.json(await serve(body,init));
  });
  return { adapter, calls };
}

test('desativado por padrão, valida destino e configuração antes de qualquer tráfego', () => {
  const unused = () => assert.fail();
  assert.equal(createSupabaseStore({},unused),null);
  assert.equal(createSupabaseStore({...env,SOLVE_SUPABASE_ENABLED:'false'},unused),null);
  for (const change of [{SOLVE_SUPABASE_URL:'https://example.org'}, {SOLVE_SUPABASE_URL:'http://127.0.0.1.example.org'},
    {SOLVE_SUPABASE_URL:'https://example:@localhost'}, {SOLVE_SUPABASE_URL:'http://localhost/other'},
    {SOLVE_SUPABASE_ENABLED:'tru'}, {SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_publishable_fake'}, {SOLVE_SUPABASE_ORG_ID:''}]) {
    assert.throws(() => createSupabaseStore({...env,...change},unused));
  }
});

test('só envia a credencial HubSpot após o reconhecimento do projeto e recupera falha de verificação', async () => {
  let registered = false;
  const {adapter,calls} = api(body => body.p_op === 'probe' ? (registered ? 'solve-mesa/v1' : 'outro') : version);
  await assert.rejects(adapter.saveConfig(sample));
  assert.deepEqual(calls,[{p_op:'probe',p_org:org,p_connection:conn}]);
  registered = true;
  assert.deepEqual(await adapter.saveConfig(sample),{...sample,version});
  assert.equal(calls[2].p_token,sample.token);
});

test('contrato REST de leitura, troca e remoção usa só credencial do servidor e escopo do ambiente', async () => {
  let config = null;
  const {adapter,calls} = api((args,init) => {
    assert.equal(init.headers.apikey,env.SOLVE_SUPABASE_SERVICE_ROLE_KEY);
    assert.equal(init.headers.Authorization,undefined);
    switch(args.p_op) {
    case 'probe': return 'solve-mesa/v1';
    case 'load': return config;
    case 'remove': config=null; return true;
    case 'save': config={token:args.p_token,inboxId:args.p_inbox,channelAccountId:args.p_channel,version}; return version;
    default: assert.fail();
    }
  });
  assert.equal(await adapter.loadConfig(),null);
  await adapter.saveConfig({...sample,orgId:'malicioso'});
  assert.deepEqual(await adapter.loadConfig(),{...sample,version});
  await adapter.removeConfig();
  assert.equal(await adapter.loadConfig(),null);
  assert.deepEqual(calls.map(x => x.p_op),['probe','load','save','load','remove','load']);
  await assert.rejects(adapter.saveConfig({...sample,inboxId:'1/foo'}));
});

test('cache elimina campos extras, limita a amostra e repassa falha de versão e expiração', async () => {
  let cached;
  const {adapter,calls} = api(body => {
    if (body.p_op === 'probe') return 'solve-mesa/v1';
    if (body.p_op === 'cache_write') {
      if (body.p_channel !== '33') return false;
      cached = body.p_payload;
      return true;
    }
    if (body.p_op === 'cache_read') return body.p_channel === '33' ? cached : null;
  });
  assert.equal(await adapter.saveCache(version,'12','33',{...listing,extra:sample,threads:[{...row,token:sample.token}]}),true);
  assert.equal(await adapter.saveCache(version,'12','34',listing),false);
  assert.deepEqual(await adapter.loadCache(version,'12','33'),listing);
  assert.equal(await adapter.loadCache(version,'12','34'),null);
  assert.ok(calls.slice(1).every(b => b.p_version===version && b.p_inbox==='12'));
  assert.ok(!JSON.stringify(calls).includes(sample.token));
  await assert.rejects(adapter.saveCache(version,'12','33',{...listing,threads:Array(101).fill(row)}));
  await assert.rejects(adapter.loadCache('wrong','12','33'));
});

test('legacy JWT service_role é enviado como bearer e respostas remotas nunca vazam segredos', async () => {
  const key = 'test.' + Buffer.from(JSON.stringify({role:'service_role'})).toString('base64url') + '.signature';
  const {adapter} = api((body,init) => {
    assert.equal(init.headers.Authorization,'Bearer '+key);
    if (body.p_op==='probe') return 'solve-mesa/v1';
    throw new Error(sample.token);
  },{SOLVE_SUPABASE_SERVICE_ROLE_KEY:key});
  await assert.rejects(adapter.loadConfig(),error => !error.message.includes(sample.token) && !error.message.includes(key));
});

test('limpeza versionada é idempotente e uma versão substituída não é aceita', async () => {
  const {adapter,calls} = api(body => body.p_op === 'probe' ? 'solve-mesa/v1' : body.p_version === version);
  assert.equal(await adapter.clearCache(version,'12','33'),true);
  assert.equal(await adapter.clearCache(version,'12','33'),true);
  assert.equal(await adapter.clearCache(conn,'12','33'),false);
  assert.deepEqual(calls[1],{p_op:'cache_clear',p_org:org,p_connection:conn,p_version:version,p_inbox:'12',p_channel:'33'});
});
