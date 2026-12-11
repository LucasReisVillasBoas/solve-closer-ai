import assert from 'node:assert/strict';
import test from 'node:test';
import { createHistoryWindow } from '../server/copilot-history.mjs';
import { createCheckpointMiddleware } from '../server/checkpoint.mjs';

const total = 36;
const when = n => new Date(Date.UTC(2026, 0, 1, 12, 0, total - n)).toISOString();
const cursor = n => n === 0 ? '' : 'p-' + n;
const id = n => 'msg-' + n;
const page = n => ({ messages:[{ id:id(n), createdAt:when(n), kind:'in', text:'Entrada fictícia ' + n }],
  nextAfter:n + 1 < total ? cursor(n + 1) : null });

test('36 páginas mantêm o índice das entradas e só as lacunas anteriores ao alvo tornam o prefixo parcial', () => {
  let clock = 0;
  const history = createHistoryWindow(() => clock);
  for (let n = 0; n < total; n++) history.remember('10', cursor(n), page(n));
  assert.equal(history.cursorFor('10', id(2)), cursor(2));
  assert.equal(history.prefix('10', id(2)), null, 'O conteúdo antigo foi liberado.');
  assert.equal(history.prefix('10', id(0)).partial, true);
  const tail = history.prefix('10', id(34));
  assert.deepEqual(tail.messages.map(m => m.id), [id(35), id(34)]);
  assert.equal(tail.partial, false, 'O descarte de páginas mais novas não afeta o turno.');
  history.remember('10', 'cursor-fora', page(700));
  assert.equal(history.cursorFor('10', id(700)), null);
  history.remember('10', cursor(2), { ...page(2), nextAfter:'nova-cadeia' });
  assert.equal(history.cursorFor('10', id(35)), null, 'Uma nova ligação revoga a continuação anterior.');
  clock += 600000;
  assert.equal(history.cursorFor('10', id(2)), null);
});

test('o backend restaura apenas a página autorizada de um alvo antigo e protege a troca de conexão durante a releitura', async () => {
  const env = { SOLVE_HUBSPOT_TOKEN:'teste', SOLVE_HUBSPOT_INBOX_ID:'1', SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID:'2' };
  let token = 'teste', barrier = null;
  const list = [];
  const thread = { id:'10', status:'OPEN', originalChannelAccountId:'2', inboxId:'1', latestMessageTimestamp:when(0) };
  const upstream = async url => {
    const resource = url.pathname.split('/conversations/v3/conversations/')[1];
    if (resource === 'threads') return Response.json({ results:[thread] });
    if (resource === 'threads/10') return Response.json(thread);
    assert.equal(resource, 'threads/10/messages');
    const after = url.searchParams.get('after') || '';
    list.push(after);
    if (barrier && after === cursor(3)) { barrier.started(); await barrier.wait; }
    const n = after === 'fora' ? 700 : Number(after.slice(2));
    const response = { results:[{ id:'closer-'+n, type:'MESSAGE', direction:'OUTGOING',
      createdAt:new Date(Date.parse(when(n)) - 1).toISOString(), channelAccountId:'2', senders:[{name:'Equipe de teste'}], text:'Resposta humana' },
      { id:id(n), type:'MESSAGE', direction:'INCOMING', createdAt:when(n),
      channelAccountId:'2', senders:[{name:'Contato de teste'}], text:'Mensagem fictícia' }] };
    if (n + 1 < total) response.paging = {next:{after:cursor(n + 1)}};
    return Response.json(response);
  };
  const middleware = createCheckpointMiddleware(env, upstream, () => token);
  const base = { headers:{host:'localhost:4175'}, socket:{remoteAddress:'127.0.0.1'} };
  async function get(url) {
    const res = {statusCode:200, setHeader(){}, removeHeader(){}, end(){}};
    await middleware({...base, method:'GET', url}, res, () => {});
    assert.equal(res.statusCode, 200);
  }
  const path = '/api/hubspot/threads/10/messages';
  await get('/api/hubspot/threads');
  for (let n = 0; n < total; n++) await get(n ? path + '?after=' + cursor(n) : path);
  await get(path + '?after=fora');
  const before = list.length;
  await assert.rejects(middleware.resolveHistory(base, '10', id(700)), {status:409});
  const last = await middleware.resolveHistory(base, '10', id(35));
  assert.equal(last.partial, false);
  assert.equal(list.length, before);
  const middle = await middleware.resolveHistory(base, '10', id(2));
  assert.equal(middle.messages.at(-1).id, id(2));
  assert.equal(middle.partial, true);
  assert.deepEqual(list.slice(before), [cursor(2)], 'Uma única página é relida.');
  assert.equal(await middle.valid(), true);
  await middleware.resolveHistory(base, '10', id(2));
  assert.equal(list.length, before + 1);
  let release, started;
  const inFlight = new Promise(ok => { started = ok; });
  barrier = { started, wait:new Promise(ok => { release = ok; }) };
  const old = middleware.resolveHistory(base, '10', id(3));
  await inFlight;
  token = 'rotacionado';
  release();
  await assert.rejects(old, {status:409});
  assert.equal(await middle.valid(), false);
});
