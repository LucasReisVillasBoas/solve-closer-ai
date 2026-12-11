import assert from 'node:assert/strict';
import test from 'node:test';
import { createCheckpointMiddleware } from '../server/checkpoint.mjs';
import { createHistoryWindow } from '../server/copilot-history.mjs';

const date = n => new Date(1760000000000 + n).toISOString();
const message = (id, kind, n, extra = {}) => ({id, kind, createdAt:date(n), author:kind === 'in' ? 'Contato' : 'Equipe',
  text:id, ...extra});
const base = {headers:{host:'localhost:4175'},socket:{remoteAddress:'127.0.0.1'}};
function station(pages) {
  const row = {id:'30', inboxId:'1', originalChannelAccountId:'2', status:'OPEN', latestMessageTimestamp:date(20)};
  const reads = [];
  async function upstream(url) {
    if (url.pathname.endsWith('/threads')) return Response.json({results:[row]});
    if (url.pathname.endsWith('/threads/30')) return Response.json(row);
    assert.ok(url.pathname.endsWith('/threads/30/messages'));
    const cursor = url.searchParams.get('after') || '';
    reads.push(cursor);
    const page = pages[cursor];
    const results = page.rows.map(m => ({
      type:m.kind === 'note' ? 'COMMENT' : 'MESSAGE', id:m.id, text:m.text, createdAt:m.createdAt,
      channelAccountId:'2', direction:m.kind === 'in' ? 'INCOMING' : 'OUTGOING',
      senders:[{name:m.author, actorId:m.actorId}],
    }));
    return Response.json({results, ...(page.next ? {paging:{next:{after:page.next}}} : {})});
  }
  const server = createCheckpointMiddleware({SOLVE_HUBSPOT_TOKEN:'token-demo',SOLVE_HUBSPOT_INBOX_ID:'1',SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID:'2'},upstream);
  async function read(path) {
    let data;
    const res = {statusCode:200,setHeader(){},removeHeader(){},end(b){data=JSON.parse(b);}};
    await server({...base,method:'GET',url:path},res,()=>{});
    assert.equal(res.statusCode,200);
    return data;
  }
  return {read, reads, resolve:id => server.resolveHistory(base,'30',id)};
}
const url = '/api/hubspot/threads/30/messages';

test('a mesa identifica agentes pelo ator ou nome configurado e reúne as entradas nas duas páginas', async () => {
  const pages = {
    '':{rows:[message('b','in',8),message('automatica','out',7,{actorId:'L-123'}),message('nota','note',6)], next:'mais'},
    mais:{rows:[message('bot','out',5,{actorId:'B-42'}), message('nome','out',4,{author:'Assistente Solve Cross'}),
      message('a','in',3), message('limite','out',2,{actorId:'A-16',text:'Assistente Solve Cross'}), message('antiga','in',1)]},
  };
  const stationApi = station(pages);
  await stationApi.read('/api/hubspot/threads');
  const first = await stationApi.read(url);
  assert.equal(first.messages.find(m => m.id === 'automatica').automated,true);
  const before = stationApi.reads.length;
  const [current, parallel] = await Promise.all([stationApi.resolve('b'),stationApi.resolve('b')]);
  assert.deepEqual(parallel.turnMessageIds,current.turnMessageIds);
  assert.deepEqual(stationApi.reads.slice(before),['mais']);
  assert.deepEqual(current.turnMessageIds,['a','b']);
  assert.equal(current.superseded,false);
  assert.equal(current.turnIncomplete,false);
  assert.equal(current.partial,false);
  const old = await stationApi.resolve('a');
  assert.equal(old.superseded,true);
  assert.equal(old.messages.at(-1).id,'b');
  const second = await stationApi.read(url+'?after=mais');
  assert.deepEqual(second.messages.filter(m => m.automated).map(m => m.id),['nome','bot']);
  const older = await stationApi.resolve('antiga');
  assert.deepEqual(older.turnMessageIds,['antiga']);
  assert.equal(older.open,false);
  assert.equal(older.messages.at(-1).id,'antiga');
  assert.equal(await current.valid(),true);
  // Notas privadas podem mudar enquanto o modelo está em voo sem alterar o contexto público.
  pages[''].rows.find(m => m.kind === 'note').text = 'Observação interna atualizada.';
  pages[''].rows.push(...Array.from({length:125},(_,i)=>message('privada-'+i,'note',7)));
  await stationApi.read(url);
  assert.equal(await current.valid(),true);
  const publicTurn = await stationApi.resolve('b');
  assert.deepEqual(publicTurn.messages,current.messages);
  assert.equal(publicTurn.partial,false);
  pages[''].rows.push(message('c','in',9));
  await stationApi.read(url);
  assert.equal(await current.valid(),false);
  const replacement = await stationApi.resolve('b');
  assert.equal(replacement.superseded,true);
  assert.deepEqual(replacement.turnMessageIds,['a','b','c']);
});

test('limita a duas páginas por consulta e sinaliza o bloco sem início comprovado', async () => {
  const pages = { '':{rows:[message('p6','in',6)],next:'p5'} };
  for (let n=5; n>=1; n--) pages['p'+n] = {rows:[message('p'+n,n === 1 ? 'out' : 'in',n)],next:n>1 ? 'p'+(n-1) : null};
  const api = station(pages);
  await api.read('/api/hubspot/threads');
  await api.read(url);
  let before = api.reads.length;
  const incomplete = await api.resolve('p6');
  assert.deepEqual(api.reads.slice(before),['p5','p4']);
  assert.equal(incomplete.turnIncomplete,true);
  assert.deepEqual(incomplete.turnMessageIds,['p4','p5','p6']);
  await api.read(url+'?after=p3');
  before = api.reads.length;
  const complete = await api.resolve('p6');
  assert.deepEqual(api.reads.slice(before),['p2','p1']);
  assert.deepEqual(complete.turnMessageIds,['p2','p3','p4','p5','p6']);
  assert.equal(complete.turnIncomplete,false);
  assert.equal(await incomplete.valid(),false);
});

test('empates mantêm as entradas do bloco e excluem conteúdo simultâneo de ordem causal incerta', () => {
  const history = createHistoryWindow();
  history.remember('30','',{messages:[message('c','in',3),message('a','in',3),message('b','note',3),message('z','out',3)],nextAfter:null});
  const run = history.turn('30','c');
  assert.deepEqual(run.turnMessageIds,['a','c']);
  assert.deepEqual(run.messages.map(m=>m.id),['a','c']);
  assert.equal(run.open,false);
});

test('preserva até 256 entradas de um bloco e limita separadamente as mensagens de contexto', async () => {
  for (const count of [122,256,257]) {
    const pages = {};
    const all = Array.from({length:count}, (_, i) => message('in-'+i,'in',i+1));
    const background = Array.from({length:125}, (_, i) => message('out-'+i,'out',i-125));
    const newestFirst = [...background,...all].reverse();
    for (let i=0; i<newestFirst.length; i+=30) {
      pages[i ? 'p'+i : ''] = {rows:newestFirst.slice(i,i+30),next:i+30<newestFirst.length ? 'p'+(i+30) : null};
    }
    const api = station(pages);
    await api.read('/api/hubspot/threads');
    for (const cursor of Object.keys(pages)) await api.read(url+(cursor ? '?after='+cursor : ''));
    const before = api.reads.length;
    if (count > 256) {
      await assert.rejects(api.resolve(all.at(-1).id),{status:422,code:'turn_too_large'});
    } else {
      const context = await api.resolve(all.at(-1).id);
      assert.equal(context.turnIncomplete,false);
      assert.deepEqual(context.turnMessageIds,all.map(m=>m.id));
      assert.deepEqual(context.messages.filter(m=>m.kind==='in').map(m=>m.id),context.turnMessageIds);
      assert.equal(context.messages.filter(m=>m.kind==='out').length,120);
      assert.equal(context.partial,true);
    }
    assert.equal(api.reads.length,before);
  }
});

test('a releitura em série completa um bloco distribuído por mais de 32 páginas sem repetir cursores', async () => {
  const pages = {};
  for (let n=0; n<36; n++) pages[n ? 'p'+n : ''] = {rows:[message('id-'+n,'in',36-n)], next:n<35 ? 'p'+(n+1) : null};
  const api = station(pages);
  await api.read('/api/hubspot/threads');
  for (const key of Object.keys(pages)) await api.read(url+(key ? '?after='+key : ''));
  const before = api.reads.length;
  const first = await api.resolve('id-0');
  assert.equal(first.turnIncomplete,true);
  const second = await api.resolve('id-0');
  assert.equal(second.turnIncomplete,false);
  assert.equal(second.partial,false);
  assert.equal(second.messages.length,36);
  assert.equal(second.messages.at(-1).id,'id-0');
  assert.equal(new Set(api.reads.slice(before)).size,4);
  assert.equal(api.reads.length-before,4);
});
