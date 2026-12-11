import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { openSupabaseJournal } from '../server/governance-supabase-journal.mjs';
import { createGovernance } from '../server/governance.mjs';

const at=Date.UTC(2026,11,11);
const start=()=>({id:randomUUID(),revision:1,startedAt:new Date(at).toISOString(),outcome:'pending',request:{bodyState:'available',body:{count:1}},response:{bodyState:'no_response'}});
const end=event=>({...event,revision:2,outcome:'success',status:200,response:{bodyState:'available',body:{count:2}}});
function backend() {
  const saved=new Map(), batches=[];
  return {saved,batches,write:async events=>{
    batches.push(events);
    for (const event of events) if (!saved.has(event.id)||saved.get(event.id).revision<event.revision) saved.set(event.id,structuredClone(event));
  },query:async(kind,params)=>kind==='detail'?saved.get(params.id)??null:{events:[...saved.values()]}};
}

test('o modo Supabase confirma o início antes da operação e preserva o histórico apenas remotamente',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'solve-supabase-only-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const remote=backend();
  const governance=createGovernance({SOLVE_STORAGE:'supabase',SOLVE_GOVERNANCE_ENVIRONMENT:'test'},
    {directory,remote,now:()=>at,fetchImpl:async()=>{
      assert.equal(remote.saved.size,1);
      assert.equal([...remote.saved.values()][0].revision,1);
      return Response.json({results:[]});
    }});
  await governance.fetch('https://api.hubapi.com/conversations/v3/conversations/threads');
  assert.equal([...remote.saved.values()][0].revision,2);
  assert.equal(governance.health().pending,0);
  assert.equal(governance.health().bufferDurable,false);
  await governance.close();
  assert.deepEqual(await readdir(directory),[],'Nenhum banco, outbox ou cache foi criado em disco.');
  const again=openSupabaseJournal({},remote,{now:()=>at});
  try {
    assert.equal((await again.query('list',{})).events.length,1);
    assert.equal(again.health().pending,0);
  } finally {await again.close();}
});

test('falta de persistência remota encerra a configuração sem usar SQLite',()=>{
  assert.throws(()=>createGovernance({SOLVE_STORAGE:'supabase'},{remote:null,directory:':memory:'}),/exige a persistência remota/);
});

test('indisponibilidade interrompe a chamada, sinaliza atraso e repete o mesmo ID sem duplicar',async()=>{
  let clock=at,offline=true,dispatched=0;
  const remote=backend(), original=remote.write;
  remote.write=async events=>{if(offline)throw Error('offline');await original(events);};
  const journal=openSupabaseJournal({},remote,{now:()=>clock});
  const event=start();
  try {
    await assert.rejects(journal.record(event),{status:503});
    assert.equal(journal.health().pending,1);
    assert.equal(journal.health().degraded,true);
    await assert.rejects(journal.query('list',{}),{status:503});
    offline=false;
    clock+=5000;
    await journal.record(event);
    await journal.record(end(event));
    await journal.flush();
    assert.equal(remote.saved.size,1);
    assert.equal(remote.saved.get(event.id).revision,2);
    assert.equal(journal.health().degraded,false);
    assert.equal(journal.health().lastConfirmedAt,new Date(clock).toISOString());
    const governance=createGovernance({SOLVE_STORAGE:'supabase'},{remote:{write:async()=>{throw Error('offline');},query:remote.query},now:()=>clock,
      fetchImpl:async()=>{dispatched++;return Response.json({});}});
    await assert.rejects(governance.fetch('https://api.hubapi.com/conversations/v3/conversations/threads'),{code:'audit_unavailable'});
    assert.equal(dispatched,0);
    await governance.close();
  } finally {await journal.close();}
});

test('um ACK inicial em voo não remove a finalização concorrente e flush é idempotente',async()=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),remote=backend(),write=remote.write;
  let count=0;
  remote.write=async events=>{if(++count===1){entered.resolve();await release.promise;}await write(events);};
  const journal=openSupabaseJournal({},remote,{now:()=>at});
  const event=start();
  const initial=journal.record(event);
  await entered.promise;
  const final=journal.record(end(event));
  release.resolve();
  await Promise.all([initial,final]);
  await Promise.all([journal.flush(),journal.flush()]);
  assert.deepEqual(remote.batches.map(batch=>batch.map(row=>row.revision)),[[1],[2]]);
  assert.equal(remote.saved.get(event.id).revision,2);
  await Promise.all([journal.close(),journal.close()]);
});

test('buffer limita reservas e bytes e a perda de um evento fica explícita',async()=>{
  const remote=backend();
  const journal=openSupabaseJournal({SOLVE_GOVERNANCE_QUEUE_LIMIT:'1'},remote,{now:()=>at});
  const first=start();
  try {
    await journal.record(first);
    await assert.rejects(journal.record(start()),/cheio/);
    assert.equal(journal.health().capacityExceeded,true);
    assert.equal(journal.health().droppedEvents,1);
    await journal.record(end(first));
    assert.equal(journal.health().capacityExceeded,false);
    assert.equal(journal.health().degraded,true,'Uma perda identificada não desaparece ao drenar a fila.');
  } finally {await journal.close();}
  const small=openSupabaseJournal({SOLVE_GOVERNANCE_QUEUE_BYTES:'1024'},remote,{now:()=>at});
  try {
    await assert.rejects(small.record({...start(),request:{body:'x'.repeat(2048)}}),/cheio/);
    assert.equal(small.health().pending,0);
  } finally {await small.close();}
});

test('TTL remove o buffer expirado e protege detalhes antes de cada envio',async()=>{
  let clock=at;
  const remote=backend(),journal=openSupabaseJournal({SOLVE_GOVERNANCE_PAYLOAD_DAYS:'0'},remote,{now:()=>clock});
  const event=start();
  await journal.record(event);
  assert.equal(remote.saved.get(event.id).request.bodyState,'expired');
  clock+=31*86_400_000;
  journal.sweep();
  assert.equal(journal.health().expiredPending,1);
  await journal.close();
});

test('encerramento publica resultado indeterminado e reporta pendências efêmeras na falha',async()=>{
  const remote=backend(),journal=openSupabaseJournal({},remote,{now:()=>at}),event=start();
  await journal.record(event);
  await journal.close();
  assert.equal(remote.saved.get(event.id).outcome,'unknown');
  assert.equal(remote.saved.get(event.id).transportError,'process_ended');
  const fail=openSupabaseJournal({},{write:async()=>{throw Error('offline');},query:remote.query},{now:()=>at});
  await assert.rejects(fail.record(start()));
  await fail.close();
  assert.equal(fail.health().unconfirmedAtShutdown,1);
  assert.equal(fail.health().bufferDurable,false);
});
