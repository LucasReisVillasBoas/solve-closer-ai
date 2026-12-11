import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {openJournal} from '../server/governance-journal.mjs';

const day = 86_400_000;
const at = Date.UTC(2026,0,1);
function start(when=at) {
  return {id:randomUUID(), traceId:randomUUID(),parentId:null,relatedTraceIds:[],revision:1,
    startedAt:new Date(when).toISOString(),finishedAt:null,durationMs:null,outcome:'pending',status:null,
    direction:'out',environment:'test',provider:'hubspot',operation:'threads.list',route:'/threads',method:'GET',
    request:{bodyState:'available',body:{count:3}},response:{bodyState:'no_response',body:null}};
}
const end = e => ({...e,revision:2,finishedAt:e.startedAt,durationMs:0,outcome:'success',status:200,
  response:{bodyState:'available',body:{count:2}}});

test('a consulta local filtra 429, respeita o ambiente e expira detalhes mesmo antes da próxima varredura',async()=>{
  let clock=at;
  const j=openJournal({SOLVE_GOVERNANCE_METADATA_DAYS:'2',SOLVE_GOVERNANCE_PAYLOAD_DAYS:'1'},null,
    {directory:':memory:',now:()=>clock});
  const nearPayload=end(start(at-day+1000));
  const nearMetadata={...end(start(at-2*day+3000)),outcome:'error',status:429};
  const params={environment:'test',from:new Date(at-3*day).toISOString(),to:new Date(at+4000).toISOString(),
    cutoff:new Date(at+4000).toISOString(),limit:20};
  try {
    for(const event of [nearPayload,nearMetadata])j.record(event);
    for(const result of ['429','rateLimited']) {
      assert.deepEqual((await j.query('list',{...params,result})).events.map(e=>e.id),[nearMetadata.id]);
      assert.equal((await j.query('summary',{...params,result})).outgoing,1);
    }
    assert.equal(await j.query('detail',{environment:'other',id:nearPayload.id}),null);
    assert.deepEqual((await j.query('trace',{environment:'other',id:nearPayload.traceId})).events,[]);
    assert.equal((await j.query('detail',{environment:'test',id:nearPayload.id})).request.bodyState,'available');
    clock+=1000;
    const visible=await j.query('detail',{id:nearPayload.id});
    assert.equal(visible.request.bodyState,'expired');assert.equal(visible.response.bodyState,'expired');
    clock+=2000;
    assert.equal(await j.query('detail',{id:nearMetadata.id}),null);
    assert.deepEqual((await j.query('trace',{id:nearMetadata.traceId})).events,[]);
    assert.deepEqual((await j.query('list',params)).events.map(e=>e.id),[nearPayload.id]);
    assert.equal((await j.query('summary',params)).rateLimited,0);
  } finally {await j.close();}
});
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(),'solve-journal-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test('cada início reserva capacidade até o ACK final e duplicatas não consomem nova vaga',async()=>{
  const saved=[];
  const j=openJournal({SOLVE_GOVERNANCE_QUEUE_LIMIT:'1'},{write:async events=>{saved.push(...events);}},
    {directory:':memory:',now:()=>at});
  try {
    const a=start(), b=start();
    j.record(a);j.record(a);
    await j.flush();
    assert.equal(j.health().pending,0);
    assert.throws(()=>j.record(b),/cheia/);
    j.record(a);
    j.record(end(a));j.record(end(a));
    assert.equal(j.health().pending,1);
    assert.equal(j.health().capacityExceeded,true);
    await j.flush();
    assert.equal(j.health().capacityExceeded,false);
    j.record(b);
    assert.equal(j.health().pending,1);
    assert.deepEqual(saved.map(e=>[e.id,e.revision]),[[a.id,1],[a.id,2]]);
  } finally { await j.close(); }
});

test('o ACK de um lote em voo não descarta finalização recebida durante a escrita remota',async()=>{
  const running=Promise.withResolvers(), release=Promise.withResolvers(), batches=[];
  const j=openJournal({}, {write:async events=>{
    batches.push(events.map(e=>[e.id,e.revision]));
    if(batches.length===1){running.resolve();await release.promise;}
  }},{directory:':memory:',now:()=>at});
  try {
    const a=start();j.record(a);const turn=j.flush();
    await running.promise;
    j.record(end(a));j.record(a);
    release.resolve();
    await turn;
    assert.deepEqual(batches,[[[a.id,1]],[[a.id,2]]]);
    assert.equal(j.health().pending,0);
  } finally { release.resolve();await j.close(); }
});

test('reabre a fila durável após indisponibilidade e reentrega cada ID e revisão mais recente',async t=>{
  const dir=await directory(t), a=start(), committed=new Map(), calls=[];
  const offline={write:async rows=>{calls.push(rows.map(e=>e.id));throw Error('offline');}};
  const first=openJournal({},offline,{directory:dir,now:()=>at});
  first.record(a);first.record(end(a));
  assert.equal(await first.flush(),false);
  await Promise.all([first.close(),first.close()]);
  const second=openJournal({}, {write:async rows=>{for(const row of rows)committed.set(row.id,row.revision);}},
    {directory:dir,now:()=>at});
  try {
    assert.equal(second.health().pending,1);
    assert.equal(await second.flush(),true);await second.flush();
    assert.equal(committed.size,1);assert.equal(committed.get(a.id),2);
    assert.equal(second.health().pending,0);
    assert.ok(calls.flat().every(id=>id===a.id));
  } finally {await second.close();}
});

test('recuperação de proprietário interrompido marca o desfecho como indeterminado',async t=>{
  const dir=await directory(t), a=start();
  const first=openJournal({},null,{directory:dir,now:()=>at});
  first.record(a);await first.close();
  // Fixture do estado em disco deixado pela interrupção entre despacho e resposta.
  const name=(await readdir(dir)).find(n=>n.endsWith('.sqlite'));
  const db=new DatabaseSync(join(dir,name));
  db.prepare('UPDATE events SET revision=1, meta=?, pid=? WHERE id=?').run(JSON.stringify({...a,request:undefined,response:undefined}),2_000_000_000,a.id);
  db.close();
  const recovered=openJournal({},null,{directory:dir,now:()=>at});
  try {
    const row=await recovered.query('detail',{id:a.id});
    assert.equal(row.event.revision,2);assert.equal(row.event.outcome,'unknown');
    assert.equal(row.event.status,null);assert.equal(row.event.transportError,'process_ended');
  } finally {await recovered.close();}
});

test('TTL zero expira payload antes de gravar e o envio remoto recebe apenas metadados',async()=>{
  const transmitted=[];
  const j=openJournal({SOLVE_GOVERNANCE_PAYLOAD_DAYS:'0'},{write:async rows=>transmitted.push(...rows)},
    {directory:':memory:',now:()=>at});
  try {
    const event=start();j.record(event);j.record(end(event));await j.flush();
    const row=transmitted[0];assert.equal(row.id,event.id);
    assert.equal(row.response.bodyState,'expired');assert.equal(row.request.bodyState,'expired');
    assert.equal(row.response.body,null);assert.equal(row.request.body,null);
  } finally {await j.close();}
});

test('expiração sinaliza a perda de eventos não confirmados e impede sua ressurreição',async t=>{
  const dir=await directory(t), env={SOLVE_GOVERNANCE_METADATA_DAYS:'3',SOLVE_GOVERNANCE_PAYLOAD_DAYS:'1'};
  const offline={write:async()=>{throw Error('offline');}};
  let clock=at;
  const j=openJournal(env,offline,{directory:dir,now:()=>clock});
  const a=start();j.record(a);j.record(end(a));
  const one=await j.query('detail',{id:a.id});assert.equal(one.response.bodyState,'available');
  clock+=day;j.sweep(true);
  const expired=await j.query('detail',{id:a.id});assert.equal(expired.response.bodyState,'expired');
  clock+=2*day;j.sweep(true);j.record(end(a));j.sweep(true);
  assert.equal(await j.query('detail',{id:a.id}),null);
  assert.equal(j.health().expiredPending,1);assert.equal(j.health().lastExpiredAt,new Date(clock).toISOString());
  j.markWriteFailure();
  assert.equal(j.health().lastWriteFailureAt,new Date(clock).toISOString());
  await j.close();
  const again=openJournal(env,offline,{directory:dir,now:()=>clock});
  try {
    assert.equal(again.health().expiredPending,1);assert.equal(again.health().degraded,true);
    assert.equal(again.health().lastWriteFailureAt,new Date(clock).toISOString());
  } finally {await again.close();}
});
