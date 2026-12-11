import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const module=process.env.SOLVE_TEST_PGLITE_MODULE;
const {PGlite}=await import(module?pathToFileURL(resolve(module)).href:'@electric-sql/pglite');
const db=await PGlite.create();
try {
 await db.exec(`create role anon; create role authenticated; create role service_role;
 create schema solve_mesa_private; create schema storage; create table storage.buckets(id text primary key,name text,public boolean);
 create table storage.objects(bucket_id text);
 create table solve_mesa_private.connections(org_id uuid,connection_id uuid,version uuid,inbox_id text,channel_id text,queue jsonb,cache_until timestamptz,primary key(org_id,connection_id));`);
 await db.exec(await readFile(new URL('../migrations/202612100002_governanca.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../migrations/202612110001_espelho.sql',import.meta.url),'utf8'));
 const org='00000000-0000-4000-8000-000000000001',conn='00000000-0000-4000-8000-000000000002',v='00000000-0000-4000-8000-000000000003';
 const scope={version:v,inboxId:'11',channelAccountId:'22',portal:'33',app:'44'};
 await db.query('insert into solve_mesa_private.connections values($1,$2,$3,\'11\',\'22\')',[org,conn,v]);
 async function call(write,a,data={},o=org){
  const result=await db.query('select public.solve_mesa_mirror_'+(write?'write_':'')+'v1($1,$2,$3,$4) as result',[o,conn,a,JSON.stringify({...scope,...data})]);return result.rows[0].result;
 }
 const w=(a,d)=>call(true,a,d),r=(a,d)=>call(false,a,d);
 await w('init'); assert.equal(await r('queue'),null);
 const audit={operation:'threads.get',id:'00000000-0000-4000-8000-000000000010',trace:'00000000-0000-4000-8000-000000000011',duration:0};
 await w('transport',audit);await w('transport',{...audit,status:200,duration:25,done:true});
 const trace=(await db.query("select metadata from solve_mesa_private.api_request_events where environment='mirror'")).rows[0].metadata;
 assert.equal(trace.outcome,'success');assert.equal(trace.durationMs,25);
 const job=await w('claim');await w('catalog',{jobId:job.id,lease:job.lease,threads:['101','102'],next:null});
 assert.equal(await r('queue'),null);
 const entry=(id,tid)=>({raw:{id,createdAt:'2026-01-01T00:00:00Z',channelAccountId:'22',conversationsThreadId:tid},projection:{id,kind:'in',createdAt:'2026-01-01T00:00:00Z',text:'Demonstração'},media:[],gaps:0,modified:'2026-01-01T00:00:00Z'});
 async function done(job,rows,next=null){
   const tid=job.threadId;
   return w('page',{jobId:job.id,lease:job.lease,thread:{id:tid,inboxId:'11',originalChannelAccountId:'22',assignedTo:'A-8'},row:{id:tid,status:'OPEN',latestMessageTimestamp:'2026-01-01T00:00:00Z'},messages:rows,next});
 }
 for(let i=0;i<2;i++){const j=await w('claim');await w('renew',{jobId:j.id,lease:j.lease});await done(j,[entry('m1',j.threadId),entry('m2',j.threadId)]);}
 assert.equal((await r('queue')).threads.length,2);
 const first=await r('history',{threadId:'101',limit:1});assert.equal(first.messages.length,1);assert.match(first.nextAfter,/^mirror:/);
 assert.equal((await r('history',{threadId:'101',limit:1,after:first.nextAfter})).messages[0].id,'m1');
 assert.equal(await r('history',{threadId:'102',after:first.nextAfter}),null);
 await assert.rejects(call(false,'queue',{},conn),{code:'42501'});
 const baseline=await r('changes');assert.equal(baseline.reset,true);
 const event={type:'conversation.newMessage',threadId:'101',messageId:'m3',key:'a'.repeat(64)};
 await w('ingest',{events:[event,event],auditId:'00000000-0000-4000-8000-000000000099',startedAt:new Date().toISOString()});const live=await w('claim');
 const ingress=(await db.query("select metadata from solve_mesa_private.api_request_events where metadata->>'operation'='mirror.webhook'")).rows;
 assert.equal(ingress.length,1);assert.equal(ingress[0].metadata.status,204);
 assert.equal(live.kind,'live');
 const mediaPath=await w('reserve_media',{jobId:live.id,lease:live.lease,messageId:'m3',path:v+'/'+'f'.repeat(64)});
 assert.match(mediaPath,/^[a-f0-9-]+\/[a-f0-9]{64}$/);
 const withFile={...entry('m3','101'),media:[{fileId:'9',status:'stored',object:mediaPath,sha256:'x'}]};
 await done(live,[withFile]);
 assert.equal((await r('attachment',{threadId:'101',messageId:'m3',fileId:'9'})).object,mediaPath);
 assert.equal((await r('changes',{cursor:baseline.cursor})).changes[0].kind,'incoming');
 assert.equal((await r('pending_turns')).items[0].messageId,'m3');
 assert.equal((await r('health')).duplicates,1);
 const lost={...event,key:'e'.repeat(64)};await w('ingest',{events:[lost]});
 const originalLease=await w('claim');
 await db.query('update solve_mesa_private.mirror_jobs set until_at=now()-interval \'1 second\' where id=$1',[originalLease.id]);
 const newLease=await w('claim');
 await assert.rejects(done(originalLease,[withFile]),/MIRROR_LEASE/);
 const edited={...withFile,modified:'2026-01-02T00:00:00Z',projection:{...withFile.projection,text:'Condição conferida'}};
 await done(newLease,[edited]);
 assert.equal((await r('changes',{cursor:baseline.cursor})).changes.filter(c=>c.kind==='incoming').length,1);
 assert.equal((await db.query('select count(*)::int n from solve_mesa_private.mirror_versions')).rows[0].n,1);
 await db.exec("update solve_mesa_private.mirror_scopes set scan_at=now()-interval '1 day'");
 const catalog=await w('claim');await w('catalog',{jobId:catalog.id,lease:catalog.lease,threads:['101','102'],next:null});
 for(let i=0;i<2;i++){
   const refresh=await w('claim');
   if(refresh.threadId==='101'){
     const missed=entry('m4','101');missed.raw.createdAt=missed.modified=missed.projection.createdAt='2026-01-03T00:00:00Z';
     await done(refresh,[edited,missed]);
   }else await done(refresh,[entry('m1','102')]);
 }
 assert.equal((await r('pending_turns')).items[0].messageId,'m4','Reconciliar nova entrada sem webhook agenda o turno.');
 await w('ingest',{events:[{...event,key:'b'.repeat(64),type:'conversation.privacyDeletion'}]});
 await assert.rejects(r('history',{threadId:'101'}),{code:'42501'});
 await assert.rejects(r('attachment',{threadId:'101',messageId:'m3',fileId:'9'}),{code:'42501'});
 assert.equal((await db.query('select count(*)::int n from solve_mesa_private.mirror_versions where thread_id=\'101\'')).rows[0].n,0);
 assert.equal((await db.query('select count(*)::int n from solve_mesa_private.mirror_cleanup where path=$1',[mediaPath])).rows[0].n,1);
 await w('ingest',{events:[event]});assert.equal(await w('claim'),null);
 assert.equal((await r('pending_turns')).items.length,0);
 const more={...event,threadId:'102',key:'c'.repeat(64)};
 await w('ingest',{events:[more,{...more,key:'d'.repeat(64)}]});
 const limited=await w('claim');await w('fail',{jobId:limited.id,lease:limited.lease,code:'rate',wait:60});
 assert.ok((await r('health')).cooldownUntil);
 assert.equal(await w('claim'),null,'Retry-After também suspende o segundo trabalho.');
 await db.exec("update solve_mesa_private.mirror_scopes set cooldown_until=null");
 const hidden=await w('claim');await w('remove',{jobId:hidden.id,lease:hidden.lease,reason:'archived'});
 await assert.rejects(r('history',{threadId:'102'}),{code:'42501'});
 assert.deepEqual(await r('visible_candidates',{ids:['101','102','103']}),['103']);
 await assert.rejects(call(false,'visible_candidates',{ids:['103']},conn),{code:'42501'});
 await db.exec("update solve_mesa_private.mirror_scopes set denied=true");
 await assert.rejects(r('queue'),{code:'42501'});
 await db.exec('set role authenticated');
 await assert.rejects(r('queue'),/permission denied/);
 await db.exec('reset role');
 console.log('Espelho PostgreSQL validado: descoberta, escopo, paginação, duplicata, privacidade, delta e ACL.');
} finally {await db.close();}
