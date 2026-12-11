import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createCopilotMiddleware } from '../server/copilot-api.mjs';
import { createMirrorClient } from '../server/mirror-client.mjs';
import { sharedCopilotStore } from '../server/shared-copilot-store.mjs';
import { generateRecommendation, modelSettings } from '../server/copilot-model.mjs';

const path = '/api/copilot/threads/19/messages/entrada-1/recommendation';
const messages = [
  { id: 'saida-2', kind: 'out', createdAt: '2026-12-11T13:01:00Z', text: 'Futuro secreto.' },
  { id: 'entrada-1', kind: 'in', createdAt: '2026-12-11T13:00:00Z', text: 'Texto fictício do cliente que não deve estar no banco.', author: 'Contato fictício' },
  { id: 'saida-1', kind: 'out', createdAt: '2026-12-11T12:59:00Z', text: 'Qual é a unidade?' },
];
const demo = env => ({ ...modelSettings(env), plan: ['Conferir unidade'], draft: null, reason: 'Falta validação.',
  tools: [{ id: 'buscar_negocio', name: 'Consultar negócio', check: 'Conferir unidade' }], next: { owner: 'Closer', event: 'Conferir cadastro' } });
async function request(handler, { method = 'POST', url = path, body = {}, headers = {} } = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  Object.assign(req, { method, url, headers: { host: 'localhost:4175', origin: 'http://localhost:4175', 'content-type': 'application/json', ...headers },
    socket: { remoteAddress: '127.0.0.1' } });
  const res = { setHeader() {}, removeHeader() {}, end(text) { this.body = text && JSON.parse(text); } };
  await handler(req, res, () => { throw new Error('Rota inesperada'); });
  return { status: res.statusCode, body: res.body };
}
const feedback = (handler, runId, changes = {}, headers = {}) => request(handler, { url: path + '/feedback', headers,
  body: { runId, target: 'model', reaction: 'negative', comment: '  Explicar a conferência.  ', operationId: 'op-1', ...changes } });
function fixture(custom = {}) {
  const env = { SOLVE_COPILOT_DIRECTORY: ':memory:', ...custom.env };
  const state = { scope: 'caixa-a', partial: false, turnMessageIds:['entrada-1'], messages: structuredClone(messages), valid: async () => true };
  const calls = [];
  const handler = createCopilotMiddleware({
    environment: () => env, transport: custom.transport ?? (() => { throw new Error('Transporte inesperado'); }),
    resolveHistory: custom.resolveHistory ?? (async () => ({ ...state })),
    generateRecommendation: async input => { calls.push(input); return custom.generate ? custom.generate(input) : demo(env); },
  });
  return { env, state, calls, handler };
}

test('versões compartilhadas aguardam o contexto e devolvem a lista com avaliações do ator', async t => {
  const org = '10000000-0000-4000-8000-000000000001', connection = '10000000-0000-4000-8000-000000000002';
  const scope = { version:'10000000-0000-4000-8000-000000000003', inboxId:'11', channelAccountId:'22' };
  const env = { SOLVE_GOVERNANCE_AUTH:'supabase', SOLVE_SUPABASE_ORG_ID:org, SOLVE_SUPABASE_CONNECTION_ID:connection,
    SOLVE_SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co', SOLVE_MIRROR_PROJECT_REF:'abcdefghijklmnopqrst',
    SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_secret_sintetica',
    SOLVE_MIRROR_ENABLED:'true', SOLVE_STORAGE:'supabase' };
  const review = { reaction:'positive', comment:'', operationId:'op-ficticia' };
  const rows = ['atual','anterior'].map((id,index)=>({...demo(env),id,feedback:index ? {next:review} : {}}));
  let actor='ficticio-a', pending=true, rpcResult=rows;
  const rpcInputs=[];
  const transport = async (url, init) => {
    if (url.pathname==='/auth/v1/user') return Response.json({id:actor,
      app_metadata:{solve_org_id:org, solve_desk_role:'closer', solve_connections:[connection]}});
    assert.equal(url.pathname,'/rest/v1/rpc/solve_mesa_run_review_v1');
    const args=JSON.parse(init.body);
    assert.equal(args.p_action,'versions');assert.equal(args.p_org,org);assert.equal(args.p_connection,connection);
    assert.deepEqual({...args.p_input,actor:null,turn:null},{...scope,threadId:'19',actor:null,turn:null});
    assert.match(args.p_input.turn,/^[a-f0-9]{64}$/);assert.match(args.p_input.actor,/^[a-f0-9]{64}$/);
    rpcInputs.push(args.p_input);
    return Response.json(rpcResult);
  };
  const mirror=createMirrorClient(env,transport);
  const handler=createCopilotMiddleware({environment:()=>env,transport,
    sharedStore:(scope,id)=>sharedCopilotStore(mirror,scope,id),
    resolveHistory:async()=>pending ? {pending:true} : {scope:'s',mirrorScope:scope,messages,turnMessageIds:['entrada-1'],valid:async()=>true}});
  t.after(()=>handler.close());
  const get=()=>request(handler,{method:'GET',url:path+'/versions',headers:{authorization:'Bearer sessao-ficticia'}});
  assert.equal((await get()).status,202); assert.equal(rpcInputs.length,0);
  pending=false;
  assert.deepEqual(await get(),{status:200,body:{versions:rows}});
  actor='ficticio-b';rpcResult=[];
  assert.deepEqual(await get(),{status:200,body:{versions:[]}});
  assert.notEqual(rpcInputs[0].actor,rpcInputs[1].actor);assert.equal(rpcInputs[0].turn,rpcInputs[1].turn);
});

test('identificador HubSpot com dois-pontos codificado na rota mantém a entrada original',async()=>{
 const {handler,state}=fixture();
 state.messages.find(message=>message.kind==='in').id='entrada:1';state.turnMessageIds=['entrada:1'];
 const result=await request(handler,{url:'/api/copilot/threads/19/messages/entrada%3A1/recommendation'});
 assert.equal(result.status,200);assert.deepEqual(result.body.turnMessageIds,['entrada:1']);
 assert.equal((await request(handler,{url:'/api/copilot/threads/19/messages/entrada%2F1/recommendation'})).status,400);
 await handler.close();
});

test('retoma a versão persistida, deduplica chamadas e preserva a avaliação concorrente por alvo', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'solve-copilot-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { handler, env, state, calls } = fixture({ env: { SOLVE_COPILOT_DIRECTORY: directory } });
  assert.equal((await request(handler, { method: 'GET' })).status, 204);
  const results = await Promise.all(Array.from({ length: 8 }, () => request(handler)));
  assert.deepEqual(results.map(r => r.status), Array(8).fill(200));
  const run = results[0].body;
  assert.deepEqual(run.turnMessageIds,['entrada-1']);
  assert.ok(results.every(r => r.body.id === run.id));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].messages.map(m => m.id), ['saida-1','entrada-1']);
  assert.equal(calls[0].messages[1].author, 'Contato fictício');
  assert.deepEqual((await Promise.all([feedback(handler, run.id), feedback(handler, run.id)])).map(r => r.status), [200,200]);
  assert.equal((await feedback(handler, run.id, { comment: 'mudou' })).status, 409);
  assert.equal((await feedback(handler, run.id, { target: 'outra', operationId: 'op-2' })).status, 404);
  assert.equal((await feedback(handler, run.id, { reaction: 'neutral', comment: ' ' })).status, 400);
  assert.equal((await feedback(handler, run.id, { closer: 'terceira pessoa' })).status, 400);
  await feedback(handler, run.id, { operationId: 'op-2', reaction: 'positive', comment: '' });
  await feedback(handler, run.id, { operationId: 'op-3', target: 'buscar_negocio' });
  const repeated = await feedback(handler, run.id);
  assert.equal(repeated.body.feedback.model.reaction, 'positive');
  assert.equal(repeated.body.feedback.buscar_negocio.comment, 'Explicar a conferência.');
  state.messages[0].text = 'O futuro mudou.';
  assert.equal((await request(handler)).body.id, run.id);
  state.partial = true;
  const newRun = (await request(handler)).body;
  assert.equal(newRun.partial, true);
  assert.notEqual(newRun.id, run.id);
  assert.deepEqual(newRun.feedback, {});
  assert.equal((await feedback(handler, run.id)).body.id, run.id, 'O snapshot anterior continua avaliável no mesmo turno.');
  state.partial = false;
  env.SOLVE_G4OS_MODEL = 'modelo-ficticio-b';
  assert.equal((await request(handler, { method: 'GET' })).status, 204);
  delete env.SOLVE_G4OS_MODEL;
  state.messages[1].text += ' Informação nova antes do corte.';
  assert.equal((await request(handler, { method: 'GET' })).status, 204);
  await handler.close();
  const restored = fixture({ env }).handler;
  assert.equal((await request(restored, { method: 'GET' })).body.feedback.model.reaction, 'positive');
  await restored.close();
  const db = new DatabaseSync(join(directory, 'recommendations.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, 3);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM runs').get().n, 2);
    for (const table of ['runs','attempts','feedback']) {
      const persisted = JSON.stringify(db.prepare('SELECT * FROM ' + table).all());
      assert.ok(!persisted.includes(messages[1].text) && !persisted.includes(messages[1].author));
    }
  } finally { db.close(); }
});

test('modelos para completar sobrevivem à leitura e versões e votos pertencem ao bloco e ao ator',async t=>{
  const template={draft:'A primeira parcela fica em [valor_parcela].',draftMode:'template',draftReason:'Conferir a simulação.',
    draftFields:[{key:'valor_parcela',label:'Valor da parcela',source:'Calculadora Cross',kind:'money',max:500}]};
  const {handler,env,state,calls}=fixture({generate:({env})=>({...demo(env),...template})});
  t.after(()=>handler.close());
  const versions=()=>request(handler,{method:'GET',url:path+'/versions'});
  assert.deepEqual((await versions()).body,{versions:[]});
  const old=(await request(handler)).body;
  for (const key of Object.keys(template)) assert.deepEqual(old[key],template[key]);
  env.SOLVE_G4OS_MODEL='outro-modelo-teste';
  const current=(await request(handler)).body;
  const vote=await feedback(handler,old.id,{target:'next',reaction:'positive',comment:'',operationId:'next-id'});
  assert.equal(vote.body.feedback.next.reaction,'positive');
  const saved=(await versions()).body.versions;
  assert.deepEqual(saved.map(r=>r.id),[current.id,old.id]);
  assert.equal(saved[1].feedback.next.reaction,'positive');
  assert.deepEqual(saved[0].feedback,{});
  assert.equal((await request(handler,{url:path+'/versions'})).status,405);
  state.scope='outra-caixa';
  assert.deepEqual((await versions()).body.versions,[]);
  assert.equal((await feedback(handler,old.id,{target:'next'})).status,404);
  assert.equal(calls.length,2);
});

test('alterar somente nota privada preserva a recomendação, o voto e o número de inferências',async t=>{
  const {handler,state,calls}=fixture();
  t.after(()=>handler.close());
  const nota={id:'nota',kind:'note',createdAt:'2026-12-11T12:58:00Z',text:'Comentário interno fictício'};
  state.messages.unshift(nota);
  const run=(await request(handler)).body;
  await feedback(handler,run.id);
  nota.text='Outro texto privado.';
  const salvo=await request(handler,{method:'GET'});
  assert.equal(salvo.status,200);assert.equal(salvo.body.id,run.id);
  assert.equal(salvo.body.feedback.model.reaction,'negative');
  assert.equal((await request(handler)).body.id,run.id);assert.equal(calls.length,1);
});

test('rotação, origem e seletor de entrada são revalidados antes de retornar', async () => {
  let release, started;
  const waiting = new Promise(resolve => { started = resolve; });
  let bound = true;
  const { handler, state, calls } = fixture({ generate: async ({ env }) => {
    started(); await new Promise(resolve => { release = resolve; }); return demo(env);
  } });
  try {
    assert.equal((await request(handler, { headers: { origin: 'https://example.test' } })).status, 403);
    assert.equal((await request(handler, { headers: { origin: '' } })).status, 403);
    assert.equal((await request(handler, { body: { transcript: 'conteúdo do navegador' } })).status, 400);
    assert.equal((await request(handler, { url: path.replace('entrada-1', 'saida-1') })).status, 404);
    assert.equal(calls.length, 0);
    state.valid = async () => bound;
    const pending = request(handler);
    await waiting; bound = false; release();
    assert.equal((await pending).status, 409);
    bound = true;
    assert.equal((await request(handler, { method: 'GET' })).status, 204);
  } finally { await handler.close(); }
});

test('a reformulação não envia contexto de um bloco revogado durante a primeira chamada',async t=>{
  let allowed=true, calls=0;
  const {handler,state}=fixture({env:{SOLVE_G4OS_API_KEY:'chave-ficticia'},generate:generateRecommendation,transport:async()=>{
    calls++;
    allowed=false;
    return Response.json({choices:[{finish_reason:'stop',message:{content:'{}'}}]});
  }});
  t.after(()=>handler.close());
  state.valid=async()=>allowed;
  assert.equal((await request(handler)).status,409);
  assert.equal(calls,1);
  allowed=true;
  assert.equal((await request(handler,{method:'GET'})).status,204);
});

test('duas instâncias SQLite reservam uma única geração e retomam a tentativa concluída', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'solve-copilot-reservation-'));
  const env = { SOLVE_COPILOT_DIRECTORY: directory };
  let started, release;
  const gate = new Promise(ok => { started = ok; });
  const first = fixture({ env, generate: async ({ env }) => {
    started(); await new Promise(ok => { release = ok; }); return demo(env);
  } });
  const second = fixture({ env });
  try {
    const pending = request(first.handler);
    await gate;
    const busy = await request(second.handler);
    assert.equal(busy.status, 202);
    assert.deepEqual(busy.body,{status:'generating',retryAfterMs:1500});
    release();
    assert.equal((await request(second.handler)).body.id, (await pending).body.id);
    assert.equal(second.calls.length, 0);
  } finally {
    release?.();
    await Promise.all([first.handler.close(), second.handler.close()]);
    await rm(directory, { recursive: true, force: true });
  }
});

test('verifica identidade e organização antes de ler histórico e conserva autoria independente', async () => {
  let actor = 'a', org = 'teste', fail = true, reads = 0;
  const env = { SOLVE_GOVERNANCE_AUTH: 'supabase', SOLVE_SUPABASE_ORG_ID: 'teste',
    SOLVE_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co', SOLVE_SUPABASE_SERVICE_ROLE_KEY: 'chave-ficticia' };
  const st = { scope: 's1', partial: false, messages, turnMessageIds:['entrada-1'], valid: async () => true };
  const { handler, calls } = fixture({ env,
    resolveHistory: async () => { reads++; return st; },
    generate: async ({ env }) => { if (fail) { fail = false; throw new Error('corpo interno fictício'); } return demo(env); },
    transport: async url => {
      assert.equal(url.pathname, '/auth/v1/user');
      return Response.json({ id: actor, app_metadata: { solve_org_id: org } });
    } });
  const headers = { authorization: 'Bearer segredo-ficticio' };
  try {
    assert.equal((await request(handler)).status, 401);
    org = 'outra';
    assert.equal((await request(handler, { headers })).status, 403);
    assert.equal(reads, 0);
    org = 'teste';
    const failure = await request(handler, { headers });
    assert.equal(failure.status, 503);
    assert.ok(!failure.body.error.includes('interno'));
    const run = (await request(handler, { headers })).body;
    assert.equal(calls.length, 2);
    await feedback(handler, run.id, {}, headers);
    actor = 'b';
    const current = (await request(handler, { headers })).body;
    assert.equal(current.id, run.id);
    assert.deepEqual(current.feedback, {});
    assert.equal((await feedback(handler, run.id, { reaction: 'positive', comment: '' }, headers)).status, 200);
    actor = 'a';
    assert.equal((await request(handler, { headers })).body.feedback.model.reaction, 'negative');
    st.scope = 's2';
    assert.equal((await request(handler, { method: 'GET', headers })).status, 204);
    assert.equal((await feedback(handler, run.id, {}, headers)).status, 404);
  } finally { await handler.close(); }
});

test('orienta o bloco inteiro uma vez, exige a cauda e separa avaliações quando o bloco cresce', async t => {
  const {handler,state,calls}=fixture();
  t.after(()=>handler.close());
  const first=(await request(handler)).body;
  await feedback(handler,first.id);
  const related={id:'entrada-2',kind:'in',createdAt:messages[1].createdAt,text:'Correção: prefiro avaliar sem entrada.'};
  state.messages.unshift(related);
  state.turnMessageIds=['entrada-1','entrada-2'];
  state.superseded=true;
  assert.deepEqual((await request(handler)).body.code,'turn_superseded');
  assert.equal((await request(handler)).status,409);
  delete state.superseded;
  const url=path.replace('entrada-1','entrada-2');
  const later=(await Promise.all([request(handler,{url}),request(handler,{url})])).map(r=>r.body);
  assert.deepEqual(later[0].turnMessageIds,state.turnMessageIds);
  assert.deepEqual(calls.at(-1).turnMessageIds,state.turnMessageIds);
  assert.equal(calls.at(-1).messages.at(-1).text,related.text);
  assert.equal(calls.length,2);
  assert.equal(later[0].id,later[1].id);
  assert.notEqual(first.id,later[0].id);
  assert.deepEqual(later[0].feedback,{});
  const inherited=await request(handler,{url:url+'/feedback',body:{runId:first.id,target:'model',reaction:'positive',operationId:'novo-voto'}});
  assert.equal(inherited.status,404);
  state.turnIncomplete=true;
  for(const method of ['GET','POST']) {
    const blocked=await request(handler,{url,method});
    assert.equal(blocked.status,409);
    assert.equal(blocked.body.code,'turn_incomplete');
  }
  state.turnIncomplete=false;
  state.turnMessageIds=['ausente','entrada-2'];
  assert.equal((await request(handler,{url})).body.code,'turn_incomplete');
  state.turnMessageIds=['entrada-1','entrada-2'];
  related.text='t'.repeat(12001);
  assert.equal((await request(handler,{url})).body.code,'turn_too_large');
  assert.equal(calls.length,2);
});
