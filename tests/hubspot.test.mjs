import assert from 'node:assert/strict';
import test from 'node:test';
import { createHubSpotMiddleware } from '../server/hubspot.mjs';

const env = { SOLVE_HUBSPOT_TOKEN: 'sample', SOLVE_HUBSPOT_INBOX_ID: '1', SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID: '9' };
const path = '/api/hubspot/threads';
const thread = (id, time, extra = {}) => ({ id: String(id), inboxId: '1', originalChannelAccountId: '9', status: 'OPEN',
  archived: false, latestMessageTimestamp: new Date(Date.UTC(2026, 1, 1, time)).toISOString(), ...extra });
const message = (id, hour, extra = {}) => ({ id: String(id), type: 'MESSAGE', direction: 'INCOMING',
  createdAt: new Date(Date.UTC(2026, 1, 1, hour)).toISOString(), senders: [{ name: 'Pessoa' }], text: 'Olá', ...extra });

async function request(handler, url = path, options = {}) {
  const req = { url, method: 'GET', headers: { host: '127.0.0.1:5173' }, socket: { remoteAddress: '127.0.0.1' }, ...options };
  const headers = new Map();
  const res = { statusCode: 200, setHeader: (key, value) => headers.set(key, value),
    removeHeader: key => headers.delete(key), end(data) { this.data = JSON.parse(data); } };
  await handler(req, res, () => { res.next = true; });
  return res;
}

test('fila lê todas as páginas da janela, filtra conta e caixa, inclui encerradas e ordena por atividade', async () => {
  const calls = [];
  const handler = createHubSpotMiddleware(env, async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer sample');
    assert.equal(url.origin, 'https://api.hubapi.com');
    calls.push(url.pathname);
    if (url.pathname.endsWith('/threads')) {
      assert.equal(url.searchParams.get('inboxId'), '1');
      assert.equal(url.searchParams.get('archived'), 'false');
      if (url.searchParams.has('after')) assert.equal(url.searchParams.get('sort'), 'id');
      if (!url.searchParams.has('after')) return Response.json({ results: [
        thread(1, 1), thread(2, 2), thread(3, 3), thread(4, 4), thread(5, 5),
        thread(99, 15, { originalChannelAccountId: '10' }), thread(98, 16, { inboxId: '2' }),
        thread(97, 17, { archived: true })], paging: { next: { after: 'segunda' } } });
      return Response.json({ results: [thread(6, 6, { status: 'CLOSED' }), thread(7, 7)] });
    }
    return Response.json({ results: [message(2, 3)] });
  });
  const result = await request(handler);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.data.threads.map(t => t.id), ['7', '6', '5', '4', '3', '2', '1']);
  assert.equal(result.data.threads[1].status, 'CLOSED');
  assert.equal(result.data.threads[0].name, 'Pessoa');
  assert.equal(result.data.threads[0].preview, 'Olá');
  assert.equal(calls.length, 10);
  assert.equal((await request(handler, path + '/99/messages')).statusCode, 404);
  assert.equal(calls.length, 10);
});

test('busca ampliada retorna fila curta, resolve autor, pagina comentários e revalida transferência da conversa', async () => {
  let transferred = false;
  let windows = 0;
  const actorEvent = message(4, 7, { senders: [{ actorId: 'V-42' }] });
  const handler = createHubSpotMiddleware(env, async url => {
    if (url.pathname.endsWith('/threads')) {
      windows++;
      return Response.json({ results: [thread(2, 4)] });
    }
    if (url.pathname.endsWith('/threads/2')) return Response.json(thread(2, 4, { inboxId: transferred ? '3' : '1' }));
    if (url.pathname.endsWith('/actors/V-42')) return Response.json({ name: 'Contato de teste' });
    if (url.searchParams.get('after') === 'antigas') return Response.json({ results: [message(1, 1)] });
    return Response.json({ results: [actorEvent, message(3, 6, { type: 'THREAD_STATUS_CHANGE' }),
      message(2, 5, { type: 'COMMENT', text: 'Comentário interno' })], paging: { next: { after: 'antigas' } } });
  });
  const queue = (await request(handler)).data.threads;
  assert.equal(windows, 2);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].name, 'Contato de teste');
  const history = (await request(handler, path + '/2/messages')).data;
  assert.deepEqual(history.messages.map(m => [m.kind, m.id]), [['note','2'], ['in','4']]);
  assert.equal(history.messages[1].author, 'Contato de teste');
  assert.equal(history.nextAfter, 'antigas');
  assert.equal((await request(handler, path + '/2/messages?after=antigas')).data.nextAfter, null);
  transferred = true;
  assert.equal((await request(handler, path + '/2/messages')).statusCode, 404);
});

test('caixa vazia, erros recuperáveis e credencial ausente têm estados distintos', async () => {
  let status = 200;
  const handler = createHubSpotMiddleware(env, async () => Response.json({ results: [] }, { status }));
  assert.deepEqual((await request(handler)).data.threads, []);
  for (const [upstream, expected] of [[400,400],[404,404],[403,403],[401,401],[429,429],[408,502],[500,502]]) {
    status = upstream;
    assert.equal((await request(handler)).statusCode, expected);
  }
  assert.equal((await request(createHubSpotMiddleware({}))).data.code, 'configuration');
});

test('fila restaurada substitui IDs permitidos e revalida remotamente a caixa e a conta', async () => {
  const requests = [];
  const handler = createHubSpotMiddleware(env, async url => {
    const resource = url.pathname.split('/conversations/v3/conversations/')[1];
    requests.push(resource);
    if (resource === 'threads/1') return Response.json(thread(1, 2));
    if (resource === 'threads/1/messages') return Response.json({ results: [message(1, 1)] });
    if (resource === 'threads/2') return Response.json(thread(2, 1, { originalChannelAccountId: '99' }));
    throw new Error('ID inesperado');
  });
  handler.restoreQueue([{ id: '1' }]);
  assert.equal((await request(handler, path + '/1/messages')).data.messages[0].text, 'Olá');
  handler.restoreQueue([{ id: '2' }]);
  assert.equal((await request(handler, path + '/1/messages')).statusCode, 404);
  assert.equal((await request(handler, path + '/2/messages')).statusCode, 404);
  assert.equal((await request(handler, path + '/2/messages')).statusCode, 404);
  assert.deepEqual(requests, ['threads/1', 'threads/1/messages', 'threads/2']);
});

for (const missing of ['threads/1', 'threads/1/messages']) {
  test('404 do HubSpot retira a thread da fila durante a consulta de ' + missing, async () => {
    let calls = 0;
    const handler = createHubSpotMiddleware(env, async url => {
      calls++;
      if (url.pathname.endsWith('/' + missing)) return new Response('Detalhe interno privado', { status: 404 });
      return Response.json(thread(1, 1));
    });
    handler.restoreQueue([{ id: '1' }]);
    const first = await request(handler, path + '/1/messages');
    assert.equal(first.statusCode, 404);
    assert.equal(first.data.code, 'not_in_queue');
    assert.equal(first.data.error.includes('privado'), false);
    const before = calls;
    assert.equal((await request(handler, path + '/1/messages')).statusCode, 404);
    assert.equal(calls, before);
  });
}

test('recusa de acesso ao ator invalida leitura da fila e do histórico; ator inexistente permite fallback', async () => {
  const id = 'V-41';
  let status = 404;
  const handler = createHubSpotMiddleware(env, async url => {
    if (url.pathname.endsWith('/threads')) return Response.json({ results: [thread(1, 1)] });
    if (url.pathname.endsWith('/threads/1')) return Response.json(thread(1, 1));
    if (url.pathname.endsWith('/actors/' + id)) return new Response('privado', { status });
    return Response.json({ results: [message(1, 1, { senders: [{ actorId: id }] })] });
  });
  assert.equal((await request(handler)).data.threads[0].name, 'Conversa 1');
  status = 403;
  const history = await request(handler, path + '/1/messages');
  assert.equal(history.statusCode, 403);
  assert.equal(history.data.code, 'access');
  assert.equal((await request(handler, path + '/1/messages')).statusCode, 404);
  status = 401;
  const list = await request(handler);
  assert.equal(list.statusCode, 401);
  assert.equal(list.data.threads, undefined);
});

test('rejeita escrita, host externo, origem cruzada e cliente remoto antes da API', async () => {
  const handler = createHubSpotMiddleware(env, () => assert.fail('Não deve consultar a API'));
  assert.ok((await request(handler, '/outra-rota')).next);
  assert.equal((await request(handler, path, { method: 'POST' })).statusCode, 405);
  for (const headers of [{host:'outro.exemplo'}, {host:'localhost',origin:'http://localhost:3000'}, {host:'localhost','sec-fetch-site':'cross-site'}]) {
    assert.equal((await request(handler, path, { headers })).statusCode, 403);
  }
  assert.equal((await request(handler, path, { socket: { remoteAddress: '192.168.1.9' } })).statusCode, 403);
});

test('cursor repetido interrompe a leitura sem devolver uma fila parcial', async () => {
  const handler = createHubSpotMiddleware(env, async () => Response.json({ results: [thread(3, 4)], paging: { next: { after: 'repetido' } } }));
  assert.equal((await request(handler)).statusCode, 502);
});

test('janela cheia com horários empatados e sem cursor procura as conversas restantes por ID', async () => {
  const full = Array.from({ length: 500 }, (_, index) => thread(index + 1, 1));
  const handler = createHubSpotMiddleware(env, async url => {
    if (url.pathname.endsWith('/messages')) return Response.json({ results: [] });
    if (url.searchParams.get('sort') === 'latestMessageTimestamp') return Response.json({ results: full });
    assert.equal(url.searchParams.get('sort'), 'id');
    assert.equal(url.searchParams.has('latestMessageTimestampAfter'), false);
    if (!url.searchParams.has('after')) return Response.json({ results: full, paging: { next: { after: '500' } } });
    return Response.json({ results: [thread(501, 2)] });
  });
  const queue = (await request(handler)).data.threads;
  assert.deepEqual(queue.map(t => t.id), Array.from({ length: 100 }, (_, i) => String(501 - i)));
});

for (const count of [0, 37, 100, 130]) {
  test('amostra de ' + count + ' threads preserva limite, empates e ordem determinística', async () => {
    const rows = Array.from({ length: count }, (_, i) => thread(i + 1, 7));
    let enrichments = 0;
    const handler = createHubSpotMiddleware(env, async url => {
      if (url.pathname.endsWith('/threads')) return Response.json({ results: rows });
      assert.ok(url.pathname.endsWith('/messages'));
      enrichments++;
      return Response.json({ results: [] });
    });
    const result = await request(handler);
    const ids = Array.from({ length: Math.min(100, count) }, (_, i) => String(count - i));
    assert.deepEqual(result.data.threads.map(t => t.id), ids);
    assert.equal(result.data.unavailablePreviews, 0);
    assert.equal(enrichments, ids.length);
    assert.equal((await request(handler, path + '/999/messages')).statusCode, 404);
  });
}

test('atualização consulta a lista, compartilha trabalho simultâneo e invalida prévias alteradas', async () => {
  let rows = Array.from({ length: 37 }, (_, i) => thread(i + 1, i));
  let pending = 0;
  let peak = 0;
  let upstreamLists = 0;
  let upstreamMessages = 0;
  const api = async url => {
    if (url.pathname.endsWith('/threads')) {
      upstreamLists++;
      return Response.json({ results: rows });
    }
    upstreamMessages++;
    peak = Math.max(peak, ++pending);
    await new Promise(resolve => setTimeout(resolve, 1));
    pending--;
    return Response.json({ results: [message(1, 1, { text: String(upstreamLists) })] });
  };
  const handler = createHubSpotMiddleware(env, api);
  const [first, same] = await Promise.all([request(handler), request(handler)]);
  assert.deepEqual(first.data, same.data);
  assert.equal(upstreamLists, 2);
  assert.equal(upstreamMessages, 37);
  assert.ok(peak > 1 && peak <= 4);
  rows = [thread(1, 40), ...rows.slice(2), thread(1, 3)];
  const second = await request(handler);
  assert.equal(second.data.threads[0].id, '1');
  assert.equal(second.data.threads.length, 36);
  assert.equal(second.data.threads[0].preview, '4');
  assert.equal(upstreamMessages, 38);
  assert.equal((await request(handler, path + '/2/messages')).statusCode, 404);
  const reset = createHubSpotMiddleware({ ...env, SOLVE_HUBSPOT_TOKEN: 'sample2' }, api);
  assert.equal((await request(reset, path + '/1/messages')).statusCode, 404);
  await request(reset);
  assert.equal(upstreamMessages, 74);
});

test('prévia indisponível mantém posição, sinaliza lacuna e tenta de novo exclusivamente no próximo refresh', async () => {
  let fail = true;
  const reads = [];
  const handler = createHubSpotMiddleware(env, async url => {
    if (url.pathname.endsWith('/threads')) return Response.json({ results: [thread(1,1), thread(2,2)] });
    const id = url.pathname.split('/').at(-2);
    reads.push(id);
    return fail && id === '2' ? new Response(null, { status: 503 }) : Response.json({ results: [message(1,1)] });
  });
  const before = await request(handler);
  assert.equal(before.data.unavailablePreviews, 1);
  assert.equal(before.data.threads[0].id, '2');
  assert.equal(before.data.threads[0].previewUnavailable, true);
  assert.equal(before.data.threads[0].preview, '');
  fail = false;
  const after = await request(handler);
  assert.equal(after.data.unavailablePreviews, 0);
  assert.equal(after.data.threads[0].preview, 'Olá');
  assert.deepEqual(reads, ['2', '1', '2']);
});

test('limite 429 em prévias interrompe novas chamadas e perda de permissão invalida a seleção', async () => {
  let status = 429;
  let reads = 0;
  const handler = createHubSpotMiddleware(env, async url => {
    if (url.pathname.endsWith('/threads')) return Response.json({ results: Array.from({ length: 37 }, (_, i) => thread(i+1,i)) });
    reads++;
    return new Response(null, { status });
  });
  assert.equal((await request(handler)).data.unavailablePreviews, 37);
  assert.ok(reads <= 4);
  status = 403;
  assert.equal((await request(handler)).statusCode, 403);
  assert.equal((await request(handler, path + '/1/messages')).statusCode, 404);
});

test('histórico deduplica eventos da página, filtra outro canal e recusa cursor repetido ou inválido', async () => {
  const handler = createHubSpotMiddleware(env, async url => {
    if (url.pathname.endsWith('/threads')) return Response.json({ results: [thread(1,1)] });
    if (url.pathname.endsWith('/threads/1')) return Response.json(thread(1,1));
    return Response.json({ results: [message(1,1),message(1,1),message(2,2,{channelAccountId:'5'})],
      paging: { next: { after: 'igual' } } });
  });
  await request(handler);
  const history = path + '/1/messages';
  assert.equal((await request(handler, history)).data.messages.length, 1);
  assert.equal((await request(handler, history + '?after=igual')).statusCode, 502);
  assert.equal((await request(handler, history + '?after=')).statusCode, 400);
  assert.equal((await request(handler, history + '?after=' + 'a'.repeat(2049))).statusCode, 400);
});
