import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createCheckpointMiddleware } from '../server/checkpoint.mjs';
import { createGovernance } from '../server/governance.mjs';
import { openJournal } from '../server/governance-journal.mjs';

const orgA = '00000000-0000-4000-8000-000000000001';
const orgB = '00000000-0000-4000-8000-000000000002';
const token = 'SENTINELA_HUBSPOT_FICTICIA_938';
const raw = 'CONTEUDO_PRIVADO_FIXTURE_548';
const prefix = '/api/governance/';
const testRoute = '/api/config/hubspot/test';
const correlationId = '00000000-0000-4000-8000-123456789012';

async function listen(callback) {
  const server = createServer(callback);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { origin: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'solve-governance-it-'));
  const desks = [];
  const calls = [];
  const state = { status: 200 };
  const provider = await listen((req, res) => {
    const resource = new URL(req.url, 'http://localhost').pathname.split('/').pop();
    const credentials = req.headers.authorization ?? '';
    res.setHeader('Content-Type', 'application/json');
    if (resource === 'user') {
      const role = { adminA: [orgA, 'admin'], viewerA: [orgA, 'summary'], adminB: [orgB, 'admin'], guestA: [orgA, 'guest'] }[credentials.slice(7)];
      if (!role) return res.writeHead(401).end('{}');
      return res.end(JSON.stringify({ id: 'ficticio', app_metadata: { solve_org_id: role[0], solve_governance_role: role[1] } }));
    }
    calls.push([resource, req.method]);
    if (credentials !== 'Bearer ' + token) return res.writeHead(401).end('{}');
    if (state.status !== 200) {
      return res.writeHead(state.status, { 'x-hubspot-correlation-id': correlationId })
        .end(JSON.stringify({ category: 'MISSING_SCOPES', correlationId, message: raw, secret: token }));
    }
    const resources = { inboxes: [{ id: '42', name: 'Cross' }], channels: [{ id: '2', name: 'WhatsApp' }],
      'channel-accounts': [{ id: '12', channelId: '2', inboxId: '42', name: 'WhatsApp da fixture' }] };
    if (!resources[resource]) return res.writeHead(404).end('{}');
    res.end(JSON.stringify({ results: resources[resource], privateText: raw }));
  });
  t.after(async () => {
    await Promise.all(desks.map(close => close()));
    await provider.close();
    await rm(directory, { recursive: true, force: true });
  });
  const transport = (url, init) => {
    assert.ok(['api.hubapi.com', 'aaaaaaaaaaaaaaaaaaaa.supabase.co'].includes(url.hostname));
    return fetch(new URL(url.pathname + url.search, provider.origin), init);
  };
  async function desk(overrides = {}) {
    const env = { SOLVE_SUPABASE_ORG_ID: orgA, SOLVE_GOVERNANCE_ENVIRONMENT: 'test', ...overrides };
    const governance = createGovernance(env, { fetchImpl: transport, remote: null, directory });
    const checkpoint = createCheckpointMiddleware(env, governance.fetch, () => undefined, governance.share, governance.observeRequest);
    const local = await listen((req, res) => governance.middleware(req, res, () => governance.api(req, res,
      () => checkpoint(req, res, () => res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"Recurso inexistente"}')))));
    let closed = false;
    async function close() { if (!closed) { closed = true; await local.close(); await governance.close(); } }
    desks.push(close);
    async function call(path, { method = 'GET', data, bearer } = {}) {
      const headers = { Origin: local.origin };
      if (data) headers['Content-Type'] = 'application/json';
      if (bearer) headers.Authorization = 'Bearer ' + bearer;
      const res = await fetch(local.origin + path, { method, headers, body: data ? JSON.stringify(data) : undefined });
      return { status: res.status, data: await res.json() };
    }
    return { call, close };
  }
  return { directory, calls, state, desk };
}

test('HTTP e SQLite: teste de conexão registra um pai e três GETs, sanitiza 403 e preserva os IDs após reinício', async t => {
  const fx = await fixture(t);
  const first = await fx.desk();
  const probe = await first.call(testRoute, { method: 'POST', data: { token } });
  assert.equal(probe.status, 200);
  assert.equal(probe.data.accounts[0].id, '12');
  assert.deepEqual(fx.calls.map(([route, method]) => method + ' ' + route).sort(), ['GET channel-accounts', 'GET channels', 'GET inboxes']);

  const filter = 'provider=hubspot&direction=out';
  const list = await first.call(prefix + 'requests?' + filter);
  assert.equal(list.status, 200);
  assert.equal(list.data.events.length, 3);
  const { events, cutoff } = list.data;
  assert.equal(new Set(events.map(row => row.id)).size, 3);
  assert.deepEqual(events.map(e => e.route.split('/').pop()).sort(), ['channel-accounts', 'channels', 'inboxes']);
  assert.ok(events.every(e => e.traceId === events[0].traceId && e.parentId === events[0].parentId && e.status === 200));
  const sum = await first.call(prefix + 'summary?' + filter + '&cutoff=' + encodeURIComponent(cutoff));
  assert.equal(sum.data.outgoing, 3);
  assert.equal(sum.data.incoming, 0);
  const trace = await first.call(prefix + 'traces/' + events[0].traceId);
  assert.equal(trace.data.events.length, 4);
  const parent = trace.data.events.find(e => e.direction === 'in');
  assert.equal(parent.id, events[0].parentId);
  assert.equal(parent.method, 'POST');
  assert.equal(parent.route, testRoute);
  const detail = await first.call(prefix + 'requests/' + events.find(e => e.route.endsWith('/channels')).id);
  assert.equal(detail.data.request.bodyState, 'empty');
  assert.equal(detail.data.response.body.whatsappChannels, 1);
  assert.equal(detail.data.response.body.count, 1);
  assert.equal(fx.calls.length, 3, 'Inspecionar lista, métricas, detalhe e trace não chama HubSpot.');
  const parentDetail = await first.call(prefix + 'requests/' + parent.id);
  assert.ok(!JSON.stringify(parentDetail.data).includes(token));
  assert.equal(parentDetail.data.response.body.accounts, 1);

  fx.state.status = 403;
  assert.equal((await first.call(testRoute, { method: 'POST', data: { token } })).status, 403);
  // A descoberta dispara três leituras em paralelo. A primeira negativa já pode concluir o POST.
  let errors;
  for (let i = 0; i < 30; i++) {
    errors = await first.call(prefix + 'requests?' + filter + '&result=error');
    if (errors.data.events.length === 3) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(errors.data.events.length, 3);
  const denied = await first.call(prefix + 'requests/' + errors.data.events[0].id);
  assert.equal(denied.data.event.status, 403);
  assert.deepEqual(denied.data.response.body, { code: 'MISSING_SCOPES', correlationId });
  assert.equal(fx.calls.length, 6);
  await first.close();
  for (const name of await readdir(fx.directory)) {
    const bytes = await readFile(join(fx.directory, name));
    for (const forbidden of [token, raw]) assert.equal(bytes.includes(forbidden), false, 'Sentinela persistida');
  }
  const restarted = await fx.desk();
  const replay = await restarted.call(prefix + 'requests?' + filter + '&cutoff=' + encodeURIComponent(cutoff));
  assert.deepEqual(replay.data.events.map(e => e.id), events.map(e => e.id));
  assert.equal(fx.calls.length, 6);
});

test('HTTP: isolamentos por empresa e perfil com identidade verificada no provedor fictício', async t => {
  const fx = await fixture(t);
  const shared = { SOLVE_GOVERNANCE_AUTH: 'supabase', SOLVE_SUPABASE_URL: 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',
    SOLVE_SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_chave_ficticia' };
  const a = await fx.desk(shared);
  const b = await fx.desk({ ...shared, SOLVE_SUPABASE_ORG_ID: orgB });
  assert.equal((await a.call(testRoute, { method: 'POST', data: { token } })).status, 200);
  const list = await a.call(prefix + 'requests?provider=hubspot', { bearer: 'adminA' });
  assert.equal(list.data.canReadDetail, true);
  const event = list.data.events[0];
  for (const path of ['summary', 'requests', 'requests/' + event.id, 'traces/' + event.traceId]) {
    assert.equal((await a.call(prefix + path, { bearer: 'adminB' })).status, 403);
    assert.equal((await a.call(prefix + path, { bearer: 'guestA' })).status, 403);
    assert.equal((await a.call(prefix + path, { bearer: 'expired' })).status, 401);
    assert.equal((await a.call(prefix + path)).status, 401);
  }
  const viewer = await a.call(prefix + 'requests?provider=hubspot', { bearer: 'viewerA' });
  assert.equal(viewer.status, 200);
  assert.equal(viewer.data.canReadDetail, false);
  assert.ok(viewer.data.events.every(e => !('request' in e) && !('response' in e)));
  assert.equal((await a.call(prefix + 'summary', { bearer: 'viewerA' })).status, 200);
  assert.equal((await a.call(prefix + 'requests/' + event.id, { bearer: 'viewerA' })).status, 403);
  assert.equal((await a.call(prefix + 'traces/' + event.traceId, { bearer: 'viewerA' })).status, 403);
  assert.equal((await b.call(prefix + 'summary?provider=hubspot', { bearer: 'adminB' })).data.outgoing, 0);
  assert.equal((await b.call(prefix + 'requests/' + event.id, { bearer: 'adminB' })).status, 404);
  assert.deepEqual((await b.call(prefix + 'traces/' + event.traceId, { bearer: 'adminB' })).data.events, []);
  assert.equal(fx.calls.length, 3);
});

test('HTTP: rotas desconhecidas e métodos recusados conservam status, sem gravar caminho ou query livre', async t => {
  const fx = await fixture(t);
  const local = await fx.desk();
  assert.equal((await local.call('/api/' + raw + '?token=' + token)).status, 404);
  assert.equal((await local.call('/api/config/hubspot', { method: 'PATCH' })).status, 405);
  const unknown = await local.call(prefix + 'requests?operation=api.unknown');
  assert.equal(unknown.data.events.length, 1);
  const event = unknown.data.events[0];
  assert.equal(event.route, '/api/:unknown');
  assert.equal(event.status, 404);
  const detail = await local.call(prefix + 'requests/' + event.id);
  for (const secret of [raw, token]) assert.equal(JSON.stringify(detail.data).includes(secret), false);
  assert.ok((await local.call(prefix + 'requests?operation=hubspot.config')).data.events.some(e => e.status === 405));
  assert.equal(fx.calls.length, 0);
});

test('HTTP após retomada exibe o resultado indeterminado separado das falhas', async t => {
  const fx = await fixture(t);
  const journal = openJournal({ SOLVE_SUPABASE_ORG_ID: orgA, SOLVE_GOVERNANCE_ENVIRONMENT: 'test' }, null, { directory: fx.directory });
  const event = { id: randomUUID(), traceId: randomUUID(), parentId: null, orgId: orgA, environment: 'test', operation: 'channels.list',
    provider: 'hubspot', route: '/channels', method: 'GET', direction: 'out', startedAt: new Date().toISOString(),
    finishedAt: null, durationMs: null, status: null, revision: 1, outcome: 'pending', request: null, response: null };
  journal.record(event);
  await journal.close();
  const local = await fx.desk();
  const list = await local.call(prefix + 'requests?result=unknown');
  assert.deepEqual(list.data.events.map(e => e.id), [event.id]);
  const summary = await local.call(prefix + 'summary?provider=hubspot');
  assert.equal(summary.data.unknown, 1);
  assert.equal(summary.data.failures, 0);
  assert.equal(fx.calls.length, 0);
});
