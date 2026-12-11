import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createCheckpointMiddleware } from '../server/checkpoint.mjs';
import { createLocalConnection } from '../server/local-connection.mjs';
import { createServerEnvironment } from '../server/environment.mjs';

const settings = '/api/config/hubspot';
const queue = '/api/hubspot/threads';
const first = {token:'ficticio-checkpoint-111',inboxId:'11',channelAccountId:'101'};
const second = {token:'ficticio-checkpoint-222',inboxId:'22',channelAccountId:'202'};
const envFirst = {SOLVE_HUBSPOT_TOKEN:first.token,SOLVE_HUBSPOT_INBOX_ID:first.inboxId,
  SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID:first.channelAccountId};
const errorToken = 'ficticio-erro-portal';

function upstream(intercept) {
  return async (url, init) => {
    const token = init.headers.Authorization?.slice(7);
    const resource = url.pathname.split('/conversations/v3/conversations/')[1];
    assert.equal(url.origin,'https://api.hubapi.com');
    assert.equal(init.method ?? 'GET','GET');
    if (intercept) {
      const special = await intercept(resource,token);
      if (special) return special;
    }
    if (![first.token,second.token].includes(token)) return Response.json({detail:token},{status:401});
    const data = token === first.token ? first : second;
    const id = data === first ? '1001' : '2002';
    const row = {id,inboxId:data.inboxId,originalChannelAccountId:data.channelAccountId,status:'OPEN',latestMessageTimestamp:'2026-01-05T15:00:00Z'};
    if (resource === 'inboxes') return Response.json({results:[{id:data.inboxId,name:'Caixa fictícia'}]});
    if (resource === 'channels') return Response.json({results:[{id:'77',name:'WhatsApp'},{id:'78',name:'Email'}]});
    if (resource === 'channel-accounts') return Response.json({results:[
      {id:data.channelAccountId,inboxId:data.inboxId,channelId:'77',name:'Canal fictício'},
      {id:'999',inboxId:data.inboxId,channelId:'78',name:'Email fictício'}]});
    if (resource === 'threads') return Response.json({results:[row]});
    if (resource === 'threads/'+id) return Response.json(row);
    if (resource === 'threads/'+id+'/messages') return Response.json({results:[
      {id:'msg-'+id,createdAt:row.latestMessageTimestamp,type:'MESSAGE',direction:'INCOMING',
        channelAccountId:data.channelAccountId,senders:[{name:'Pessoa fictícia'}],text:'Mensagem fictícia '+id}]});
    throw new Error('Recurso fora da simulação');
  };
}

async function local(t,env={},api=upstream(),readEnvironmentToken) {
  const handler = createCheckpointMiddleware(env,api,readEnvironmentToken);
  const server = createServer((req,res) => handler(req,res,() => { res.writeHead(404); res.end(); }));
  await new Promise((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const origin = 'http://127.0.0.1:'+server.address().port;
  return async (method,route,body,headers={}) => {
    const response = await fetch(origin+route,{method,headers:{Origin:origin,'Sec-Fetch-Site':'same-origin',
      ...(body ? {'Content-Type':'application/json'} : {}),...headers},body:body ? JSON.stringify(body) : undefined});
    const text = await response.text();
    assert.ok([first.token,second.token,errorToken].every(s => !text.includes(s)),'Resposta HTTP não deve devolver a credencial');
    return {status:response.status,body:JSON.parse(text),headers:response.headers};
  };
}

test('HTTP de configuração testa sem salvar, valida a conta WhatsApp e mantém fila e histórico coerentes', async t => {
  const call = await local(t);
  const initial = await call('GET',settings);
  assert.equal(initial.status,200);
  assert.equal(initial.body.configured,false);
  assert.equal(initial.headers.get('cache-control'),'no-store');
  const discovery = await call('POST',settings+'/test',{token:first.token});
  assert.equal(discovery.status,200);
  assert.deepEqual(discovery.body.accounts.map(a=>a.id),[first.channelAccountId]);
  assert.equal((await call('GET',settings)).body.configured,false);
  const saved = await call('PUT',settings,first);
  assert.equal(saved.status,200);
  assert.equal(saved.body.inboxId,first.inboxId);
  assert.equal((await call('POST',settings+'/test',{})).status,200);
  assert.deepEqual((await call('GET',queue)).body.threads.map(t=>t.id),['1001']);
  assert.equal((await call('GET',queue+'/1001/messages')).body.messages[0].text,'Mensagem fictícia 1001');
  const denied = await call('PUT',settings,{...second,channelAccountId:'999'});
  assert.ok(denied.status>=400 && denied.status<500);
  assert.equal((await call('GET',settings)).body.channelAccountId,first.channelAccountId);
  assert.deepEqual((await call('GET',queue)).body.threads.map(t=>t.id),['1001']);
  assert.equal((await call('PUT',settings,second)).status,200);
  assert.equal((await call('GET',queue+'/1001/messages')).status,404);
  assert.deepEqual((await call('GET',queue)).body.threads.map(t=>t.id),['2002']);
  assert.equal((await call('DELETE',settings)).body.configured,false);
  assert.ok((await call('GET',queue)).status>=400);
});

test('origem cruzada e POST de formulário não alteram conexão nem enviam tokens ao provedor', async t => {
  let calls = 0;
  const call = await local(t,envFirst,upstream(async () => { calls++; }));
  for (const [method,route,body] of [['GET',settings],['POST',settings+'/test',first],['PUT',settings,second],
    ['DELETE',settings],['GET',queue]]) {
    const response = await call(method,route,body,{Origin:'https://origem-ficticia.invalid','Sec-Fetch-Site':'cross-site'});
    assert.equal(response.status,403);
    assert.equal(response.headers.get('access-control-allow-origin'),null);
  }
  const form = await call('POST',settings+'/test',{token:first.token},{'Content-Type':'text/plain'});
  assert.ok(form.status>=400 && form.status<500);
  assert.equal(calls,0);
  assert.equal((await call('GET',settings)).body.inboxId,first.inboxId);
  assert.equal((await call('DELETE',settings)).body.configured,false);
  assert.equal((await call('GET',settings)).body.configured,false);
});

test('somente o token de ambiente permite descobrir, selecionar e ler; desconexão exige nova seleção', async t => {
  const call = await local(t, { SOLVE_HUBSPOT_TOKEN: first.token });
  const selection = { inboxId: first.inboxId, channelAccountId: first.channelAccountId };
  const initial = (await call('GET', settings)).body;
  assert.equal(initial.environmentTokenAvailable, true);
  assert.equal(initial.configured, false);
  assert.equal((await call('GET', queue)).status, 503);
  assert.deepEqual((await call('POST', settings + '/test', {})).body.accounts.map(a => a.id), [first.channelAccountId]);
  assert.equal((await call('PUT', settings, selection)).body.credentialSource, 'environment');
  assert.deepEqual((await call('GET', queue)).body.threads.map(row => row.id), ['1001']);
  assert.equal((await call('DELETE', settings)).body.environmentTokenAvailable, true);
  assert.equal((await call('GET', queue)).status, 503);
  assert.equal((await call('PUT', settings, second)).body.credentialSource, 'stored');
  assert.deepEqual((await call('GET', queue)).body.threads.map(row => row.id), ['2002']);
  assert.equal((await call('POST', settings + '/test', {})).body.accounts[0].id, first.channelAccountId);
  assert.equal((await call('GET', settings)).body.inboxId, second.inboxId);
});

test('mesa já aberta detecta edição do .env.local e descarta descoberta em voo com o token anterior', {timeout: 10000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'solve-env-ficticio-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, '.env.local');
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  let pause = false;
  const provider = upstream(async resource => {
    if (resource === 'inboxes' && pause) { started.resolve(); await release.promise; }
  });
  const environment = createServerEnvironment('production', dir, {});
  const call = await local(t, {}, provider, () => environment().SOLVE_HUBSPOT_TOKEN);
  assert.equal((await call('GET', settings)).body.environmentTokenAvailable, false);
  await writeFile(file, 'SOLVE_HUBSPOT_TOKEN=' + first.token);
  const selection = { inboxId: first.inboxId, channelAccountId: first.channelAccountId };
  assert.equal((await call('PUT', settings, selection)).status, 200);
  pause = true;
  const testInFlight = call('POST', settings + '/test', {});
  await started.promise;
  try { await writeFile(file, '# rotação\nSOLVE_HUBSPOT_TOKEN=' + second.token); }
  finally { release.resolve(); }
  assert.equal((await testInFlight).status, 409);
  assert.equal((await call('GET', settings)).body.configured, false);
  assert.equal((await call('GET', queue)).status, 503);
  assert.equal((await call('POST', settings + '/test', {})).body.accounts[0].id, second.channelAccountId);
  await rm(file);
  assert.equal((await call('GET', settings)).body.environmentTokenAvailable, false);
});

test('a seleção por ambiente no Supabase guarda referência, persiste após reinício e exige confirmação após rotação', async t => {
  const env = {
    SOLVE_SUPABASE_ENABLED: 'true', SOLVE_SUPABASE_URL: 'http://127.0.0.1:54321',
    SOLVE_SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_fixture',
    SOLVE_SUPABASE_ORG_ID: '27c70913-ada4-4a18-a6ea-b88984c27aca',
    SOLVE_SUPABASE_CONNECTION_ID: '3d52b445-4c0c-490a-b54f-31aba2c65816',
  };
  const remote = upstream();
  const version = '31685894-de75-4163-af79-f76d21e49933';
  let stored = null;
  async function withStore(url, init) {
    if (url.hostname !== '127.0.0.1') return remote(url, init);
    for (const secret of [first.token, second.token]) assert.equal(init.body.includes(secret), false);
    const params = JSON.parse(init.body);
    switch (params.p_op) {
      case 'probe': return Response.json('solve-mesa/v1');
      case 'load': return Response.json(stored);
      case 'save':
        stored = { token: params.p_token, inboxId: params.p_inbox, channelAccountId: params.p_channel, version };
        return Response.json(version);
      case 'cache_write': return Response.json(true);
      default: throw new Error('RPC inesperada');
    }
  }
  const start = token => local(t, { ...env, SOLVE_HUBSPOT_TOKEN: token }, withStore);
  const original = await start(first.token);
  assert.equal((await original('POST', settings + '/test', {})).status, 200);
  const selection = { inboxId: first.inboxId, channelAccountId: first.channelAccountId };
  assert.equal((await original('PUT', settings, selection)).body.source, 'supabase');
  const restarted = await start(first.token);
  assert.equal((await restarted('GET', settings)).body.credentialSource, 'environment');
  assert.deepEqual((await restarted('GET', queue)).body.threads.map(row => row.id), ['1001']);
  const without = await start('');
  assert.equal((await without('GET', settings)).body.configured, false);
  assert.equal((await without('GET', queue)).status, 503);
  const rotated = await start(second.token);
  assert.equal((await rotated('GET', queue)).status, 503);
  assert.equal((await rotated('PUT', settings, selection)).status, 400);
  assert.equal((await rotated('PUT', settings, { inboxId: second.inboxId, channelAccountId: second.channelAccountId })).status, 200);
  assert.deepEqual((await rotated('GET', queue)).body.threads.map(row => row.id), ['2002']);
});

test('falha de credencial e exceção inesperada são sanitizadas e preservam conexão anterior', async t => {
  const api = upstream(async (_resource,token) => {
    if (token===errorToken) throw new Error('Resposta privada '+errorToken);
  });
  const call = await local(t,envFirst,api);
  assert.equal((await call('POST',settings+'/test',{token:'invalido-ficticio'})).status,401);
  const failed = await call('PUT',settings,{...second,token:errorToken});
  assert.ok(failed.status>=500);
  assert.equal(failed.body.error.includes('Resposta privada'),false);
  assert.equal((await call('GET',settings)).body.inboxId,first.inboxId);
});

test('troca durante consulta em voo impede entrega da fila da conexão anterior', {timeout:12000}, async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  const api = upstream(async (resource,token) => {
    if (resource==='threads' && token===first.token) { started.resolve(); await release.promise; }
  });
  const call = await local(t,envFirst,api);
  const pending = call('GET',queue);
  await started.promise;
  try { assert.equal((await call('PUT',settings,second)).status,200); }
  finally { release.resolve(); }
  const response = await pending;
  assert.ok(response.status>=400 || response.body.threads?.every(t=>t.id==='2002'));
  assert.deepEqual((await call('GET',queue)).body.threads.map(t=>t.id),['2002']);
});

test('arquivo local cifra o token, rejeita chave incorreta e persiste desconexão após reinício', async t => {
  const dir = await mkdtemp(join(tmpdir(),'solve-checkpoint-ficticio-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const env = {SOLVE_CHECKPOINT_KEY:randomBytes(32).toString('base64')};
  const open = () => createLocalConnection(env,dir);
  assert.equal(await open().loadConfig(),undefined);
  const written = await open().saveConfig(first);
  assert.deepEqual(await open().loadConfig(),written);
  const bytes = await readFile(join(dir,'hubspot.enc'));
  assert.equal(bytes.includes(first.token),false);
  await assert.rejects(createLocalConnection({SOLVE_CHECKPOINT_KEY:randomBytes(32).toString('base64')},dir).loadConfig());
  await open().removeConfig();
  assert.equal(await open().loadConfig(),null);
});

test('falha temporária identifica última leitura e a revogação interrompe a reutilização da fila', async t => {
  let upstreamStatus=200;
  const api = upstream(async resource => {
    if (resource==='threads' && upstreamStatus!==200) return new Response(null,{status:upstreamStatus});
  });
  const call = await local(t,envFirst,api);
  const fresh = await call('GET',queue);
  upstreamStatus=429;
  const cached = await call('GET',queue);
  assert.equal(cached.status,200);
  assert.equal(cached.body.stale,true);
  assert.deepEqual(cached.body.threads,fresh.body.threads);
  assert.equal(cached.body.updatedAt,fresh.body.updatedAt);
  upstreamStatus=403;
  assert.equal((await call('GET',queue)).status,403);
  upstreamStatus=503;
  const afterRevocation = await call('GET',queue);
  assert.equal(afterRevocation.status,502);
  assert.equal(afterRevocation.body.threads,undefined);
});

test('Supabase recupera a seleção após reiniciar e descarta a captura persistida ao perder acesso', async t => {
  const version = '31685894-de75-4163-af79-f76d21e49933';
  const env = {
    SOLVE_SUPABASE_ENABLED: 'true', SOLVE_SUPABASE_URL: 'http://127.0.0.1:54321',
    SOLVE_SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_fixture',
    SOLVE_SUPABASE_ORG_ID: '27c70913-ada4-4a18-a6ea-b88984c27aca',
    SOLVE_SUPABASE_CONNECTION_ID: '3d52b445-4c0c-490a-b54f-31aba2c65816',
  };
  let snapshot = null;
  let status = 200;
  const remote = upstream(async resource => {
    if (resource === 'threads' && status !== 200) return new Response(null, { status });
  });
  async function withDatabase(url, init) {
    if (url.hostname !== '127.0.0.1') return remote(url, init);
    const input = JSON.parse(init.body);
    switch (input.p_op) {
      case 'probe': return Response.json('solve-mesa/v1');
      case 'load': return Response.json({ ...first, version });
      case 'cache_write': snapshot = input.p_payload; return Response.json(true);
      case 'cache_read': return Response.json(snapshot);
      case 'cache_clear': snapshot = null; return Response.json(true);
      default: throw new Error('RPC inesperada');
    }
  }
  const original = await local(t, env, withDatabase);
  assert.equal((await original('GET', queue)).status, 200);
  const restarted = await local(t, env, withDatabase);
  status = 429;
  const cached = await restarted('GET', queue);
  assert.equal(cached.body.stale, true);
  const id = cached.body.threads[0].id;
  assert.equal((await restarted('GET', queue + '/' + id + '/messages')).status, 200);
  status = 403;
  assert.equal((await restarted('GET', queue)).status, 403);
  assert.equal(snapshot, null);
  const afterDenial = await local(t, env, withDatabase);
  status = 503;
  assert.equal((await afterDenial('GET', queue)).status, 502);
});
