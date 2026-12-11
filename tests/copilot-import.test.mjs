import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import test from 'node:test';
import {openCopilotStore} from '../server/copilot-store.mjs';
import {importLegacyRuns,readLegacyRuns} from '../server/copilot-import.mjs';
import {modelSettings} from '../server/copilot-model.mjs';
import {conversationPrefix} from '../server/copilot-policy.mjs';
import {runMigrationCLI} from '../scripts/migrate-copilot-runs.mjs';

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const org='11111111-1111-4111-8111-111111111111', connection='22222222-2222-4222-8222-222222222222';
const env={SOLVE_SUPABASE_ORG_ID:org,SOLVE_SUPABASE_CONNECTION_ID:connection,SOLVE_G4OS_MODEL:'modelo-ficticio'};
const scope={inboxId:'1',channelAccountId:'2',version:'destino-teste'},oldScope={...scope,version:'origem-teste'};
const binding=s=>hash([s.inboxId,s.channelAccountId,s.version]);
const oldNamespace=['local','local'], threadId='14',ids=['a','b'];
const oldTurn=x=>hash([oldNamespace,binding(oldScope),threadId,x]);
const targetTurn=x=>hash([['mirror',org,connection],binding(scope),threadId,x]);
const messages=['equipe','a','b'].map((id,i)=>({id,kind:i?'in':'out',createdAt:new Date(Date.UTC(2026,4,4,10,i)).toISOString(),
  author:i?'Contato':'Equipe',text:'Texto privado da fixture '+id}));
const cutoff=messages.at(-1).createdAt;
const current=modelSettings(env);
const prefix=conversationPrefix(messages,'b',false,[],ids);
const exact=(turn)=>hash([turn,current.model,current.version,prefix]);

function mirrorFixture() {
  const writes=[];
  return {writes,queue:async s=>{assert.deepEqual(s,scope);return {threads:[{id:'13'},{id:'14'}]};},
    history:async(s,id,after)=>{
      assert.deepEqual(s,scope);
      // Same timestamp and incoming IDs on another thread must never prove a mapping by themselves.
      if(id==='13') return {messages:messages.slice(1),nextAfter:null};
      assert.equal(id,'14');
      return after?{messages:messages.slice(0,2),nextAfter:null}:{messages:messages.slice(2),nextAfter:'mirror:p2'};
    },
    run:async(s,action,value)=>{assert.deepEqual(s,scope);assert.equal(action,'import');writes.push(value);return {id:value.run.id};}};
}
function snapshot(id,extra={}) {
  return {id,model:current.model,version:current.version,cutoff,turnMessageIds:ids,plan:['Verificar o pedido.'],reason:'Revisar.',
    draft:null,next:{owner:'Closer',event:'Revisar.'},tools:[],...extra};
}

test('SQLite somente leitura: prova hash, preserva versões e todo o histórico de votos; dry-run não grava',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'solve-import-sintetico-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=openCopilotStore(dir);
  const turn=oldTurn(ids),generation=exact(turn),attempt=store.begin(turn,generation);
  const run=snapshot(attempt.id);
  store.complete(attempt.id,turn,generation,run);
  const actor=hash(['station','ficticia']);
  store.vote(run,actor,{target:'model',reaction:'neutral',comment:'Comentário confidencial fictício',operationId:'op1'});
  store.vote(run,actor,{target:'model',reaction:'positive',comment:'',operationId:'op2'});
  const other=store.begin(turn,hash('outra geração'));
  store.complete(other.id,turn,hash('outra geração'),snapshot(other.id,{version:'politica-anterior'}));
  const scalar=oldTurn('b'),old=store.begin(scalar,hash('antiga individual'));
  const firstVersion=snapshot(old.id,{version:'v1'}); delete firstVersion.turnMessageIds;
  store.complete(old.id,scalar,hash('antiga individual'),firstVersion);
  store.close();
  const file=join(dir,'recommendations.sqlite'),original=await readFile(file);
  const rows=readLegacyRuns(file),mirror=mirrorFixture(),input={rows,mirror,env,scope,oldScope,oldNamespace};
  const audit=await importLegacyRuns(input);
  assert.deepEqual(audit.totals,{source:3,sourceVotes:2,eligible:3,applied:0,unmapped:0,failed:0});
  assert.equal(mirror.writes.length,0);
  assert.deepEqual(audit.results.map(r=>r.generation),['current','historical','historical']);
  assert.doesNotMatch(JSON.stringify(audit),/Comentário confidencial|Texto privado/);
  await importLegacyRuns({...input,apply:true});
  assert.deepEqual(mirror.writes.map(w=>w.run.id),rows.map(r=>r.id));
  assert.ok(mirror.writes.every(w=>w.threadId==='14'));
  assert.equal(mirror.writes[0].turn,targetTurn(ids));
  assert.equal(mirror.writes[0].generation,exact(targetTurn(ids)));
  assert.deepEqual(mirror.writes[0].feedback.map(v=>[v.actor,v.operationId,v.updatedAt]),rows[0].feedback.map(v=>[actor,v.operationId,v.updatedAt]));
  assert.deepEqual(mirror.writes[0].feedback,rows[0].feedback);
  assert.deepEqual(mirror.writes[1].run,snapshot(other.id,{version:'politica-anterior'}));
  assert.deepEqual(mirror.writes[2].run.turnMessageIds,['b']);
  assert.notEqual(mirror.writes[0].generation,mirror.writes[1].generation);
  await importLegacyRuns({...input,apply:true});
  assert.deepEqual(mirror.writes.slice(3),mirror.writes.slice(0,3));
  assert.deepEqual(await readFile(file),original);
});

test('mesmo horário é insuficiente; exige vínculo de origem, IDs, ordem e mensagens autorizadas',async()=>{
  const mirror=mirrorFixture(),id=randomUUID(),run=snapshot(id),row={id,turn:oldTurn(ids),generation:hash('rascunho'),run,feedback:[]};
  const input={rows:[row],env,scope,oldScope,oldNamespace,mirror,apply:true};
  const wrong=await importLegacyRuns({...input,oldScope:{...oldScope,version:'outra'}});
  assert.equal(wrong.results[0].reason,'unmatched_turn_hash');
  const missing=await importLegacyRuns({...input,rows:[{...row,turn:oldTurn(['ausente','b']),run:{...run,turnMessageIds:['ausente','b']}}]});
  assert.equal(missing.results[0].reason,'missing_authorized_messages');
  const switched=await importLegacyRuns({...input,rows:[{...row,turn:oldTurn(['b','a']),run:{...run,turnMessageIds:['b','a'],cutoff:messages[1].createdAt}}]});
  assert.equal(switched.results[0].reason,'inconsistent_message_evidence');
  await assert.rejects(importLegacyRuns({...input,oldScope:{...oldScope,channelAccountId:'99'}}),{code:'invalid_destination'});
  await assert.rejects(importLegacyRuns({...input,oldNamespace:['local','outra-empresa']}),{code:'invalid_destination'});
  const outside=await importLegacyRuns({...input,mirror:{...mirror,queue:async()=>({threads:[{id:'13'}]})}});
  assert.equal(outside.results[0].reason,'unmatched_turn_hash');assert.equal(mirror.writes.length,0);
});

test('geração de mesmo modelo com prefixo alterado é histórica e falhas ou conflitos são contabilizados sem texto',async()=>{
  const mirror=mirrorFixture(),id=randomUUID(),run=snapshot(id),row={id,turn:oldTurn(ids),generation:hash('outro contexto'),run,feedback:[]};
  const input={rows:[row],env,scope,oldScope,oldNamespace,mirror,apply:true};
  assert.equal((await importLegacyRuns(input)).results[0].generation,'historical');
  assert.notEqual(mirror.writes[0].generation,exact(targetTurn(ids)));
  mirror.run=()=>{throw Object.assign(new Error('segredo-de-teste'),{status:409});};
  const conflict=await importLegacyRuns(input);
  assert.equal(conflict.totals.failed,1);assert.equal(conflict.results[0].reason,'conflict');
  assert.ok(!JSON.stringify(conflict).includes('segredo'));
  for (const receipt of [null,{id:randomUUID()}]) {
    mirror.run=async()=>receipt;
    const result=await importLegacyRuns(input);
    assert.equal(result.results[0].reason,'unconfirmed_import');assert.equal(result.totals.applied,0);
  }
  mirror.run=()=>{throw Object.assign(new Error('segredo-de-teste'),{status:403});};
  await assert.rejects(importLegacyRuns(input),{code:'mirror_access_denied'});
});

test('CLI dry-run e --apply com SQLite sintético e transporte HTTP de loopback validam destino e não enviam votos no dry-run',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'solve-import-cli-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const db=openCopilotStore(dir),turn=oldTurn(ids),generation=exact(turn),run=db.begin(turn,generation);
  db.complete(run.id,turn,generation,snapshot(run.id));
  db.close();
  const mirror=mirrorFixture(), operations=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await (const c of req) chunks.push(c);
    const body=JSON.parse(Buffer.concat(chunks));
    assert.equal(body.p_org,org);assert.equal(body.p_connection,connection);
    const {threadId,after}=body.p_input;
    operations.push(body.p_action);
    const answer=body.p_action==='queue'?await mirror.queue(scope):
      body.p_action==='history'?await mirror.history(scope,threadId,after):await mirror.run(scope,'import',body.p_input);
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify(answer));
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));t.after(()=>new Promise(ok=>{server.close(ok);server.closeAllConnections();}));
  const options={env:{...env,SOLVE_MIRROR_ENABLED:'true',SOLVE_SUPABASE_URL:'http://127.0.0.1:'+server.address().port,
    SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_secret_synthetic'},print:()=>{}};
  const args=['--sqlite',join(dir,'recommendations.sqlite'),'--project','local','--org',org,'--connection',connection,
    '--inbox',scope.inboxId,'--channel',scope.channelAccountId,'--version',scope.version,
    '--old-version',oldScope.version,'--old-auth','local','--old-org','local'];
  assert.equal(await runMigrationCLI(args,options),0);
  assert.ok(!operations.includes('import'));assert.equal(mirror.writes.length,0);
  assert.equal(await runMigrationCLI([...args,'--apply'],options),0);
  assert.equal(mirror.writes.length,1);assert.equal(mirror.writes[0].run.id,run.id);
  const wrong=args.map(a=>a===connection?randomUUID():a);
  await assert.rejects(runMigrationCLI([...wrong,'--apply'],options),/destination/);
  assert.equal(mirror.writes.length,1);
});
