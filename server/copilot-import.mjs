import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {compareMessages} from '../shared/customer-turns.mjs';
import {modelSettings} from './copilot-model.mjs';
import {conversationPrefix} from './copilot-policy.mjs';
import {mirrorTurn} from './mirror-turn.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hex=/^[a-f0-9]{64}$/;
const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const safeError=(code)=>Object.assign(new Error(code),{code});

// One read transaction captures recommendation versions and all vote operations in original order.
export function readLegacyRuns(file) {
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const rows=db.prepare('SELECT id,turn,generation,recommendation FROM runs ORDER BY seq').all();
    const votes=db.prepare('SELECT actor,target,reaction,comment,operation AS operationId,updated AS updatedAt FROM feedback WHERE run_id=? ORDER BY seq');
    return rows.map(({recommendation,...row})=>{
      let run;
      try {run=JSON.parse(recommendation);} catch {run=null;}
      return {...row,run,feedback:votes.all(row.id)};
    });
  } finally {db.close();}
}

function validVotes(votes,run) {
  const targets=new Set([run.id,'model','next',...run.tools.map(t=>t?.id)]);
  return votes.every(v=>typeof v.actor==='string' && hex.test(v.actor) && targets.has(v.target) &&
    ['positive','neutral','negative'].includes(v.reaction) && typeof v.comment==='string' &&
    typeof v.operationId==='string' && v.operationId.length>0 && Number.isFinite(Date.parse(v.updatedAt)));
}

// Store only message IDs and timestamps during matching. Text is fetched for the candidate
// version only when reconstructing a potentially current generation.
async function readEvidence(mirror,scope,threadId,wanted) {
  let after=null;
  const inbound=new Map(), seen=new Set();
  do {
    const page=await mirror.history(scope,threadId,after,20);
    if (!page) break;
    if (!Array.isArray(page.messages)) throw safeError('invalid_mirror_history');
    for (const m of page.messages) if (m.kind==='in' && typeof m.id==='string' && Number.isFinite(Date.parse(m.createdAt))) inbound.set(m.id,{id:m.id,createdAt:m.createdAt});
    if (wanted?.every(id=>inbound.has(id))) break;
    after=page.nextAfter;
    if (after && (typeof after!=='string' || !after.startsWith('mirror:') || seen.has(after))) throw safeError('invalid_mirror_cursor');
    seen.add(after);
  } while(after);
  return inbound;
}

export async function importLegacyRuns({rows,mirror,env,scope,oldScope=scope,oldNamespace,apply=false}) {
  const org=env.SOLVE_SUPABASE_ORG_ID, connection=env.SOLVE_SUPABASE_CONNECTION_ID;
  if (!uuid.test(org) || !uuid.test(connection) || !scope || !/^\d+$/.test(scope.inboxId) || !/^\d+$/.test(scope.channelAccountId)
    || typeof scope.version!=='string' || !scope.version || !oldScope?.version || oldScope.inboxId!==scope.inboxId ||
    oldScope.channelAccountId!==scope.channelAccountId || !Array.isArray(oldNamespace) ||
    !(oldNamespace[0]==='local' && oldNamespace.length===2 && [org,'local'].includes(oldNamespace[1]) ||
      oldNamespace[0]==='supabase' && oldNamespace.length===3 && oldNamespace[2]===org && oldNamespace[1]===new URL(env.SOLVE_SUPABASE_URL).origin)) {
    throw safeError('invalid_destination');
  }
  const targetNamespace=['mirror',org,connection];
  const oldBinding=digest([oldScope.inboxId,oldScope.channelAccountId,oldScope.version]);
  const binding=digest([scope.inboxId,scope.channelAccountId,scope.version]);
  const targetSettings=modelSettings(env);
  const queue=await mirror.queue(scope);
  if (!Array.isArray(queue?.threads)) throw safeError('missing_authorized_queue');
  const threads=[...new Set(queue.threads.map(t=>t.id))];
  if (!threads.every(id=>typeof id==='string' && /^\d+$/.test(id))) throw safeError('invalid_mirror_queue');
  const previousKey=(threadId,ids)=>digest([oldNamespace,oldBinding,threadId,ids]);
  let singleIndex;
  async function individualMatches() {
    if (!singleIndex) {
      const matches=new Map();
      for (const threadId of threads) {
        const evidence=await readEvidence(mirror,scope,threadId);
        for (const m of evidence.values()) matches.set(previousKey(threadId,m.id),{threadId,ids:[m.id]});
      }
      singleIndex=matches;
    }
    return singleIndex;
  }
  async function map(row) {
    const run=row.run, ids=run?.turnMessageIds;
    if (!uuid.test(row.id) || !run || run.id!==row.id || !hex.test(row.turn) || !hex.test(row.generation) ||
      !Array.isArray(row.feedback) || !Array.isArray(run.tools) || typeof run.version!=='string' || typeof run.model!=='string' ||
      !Number.isFinite(Date.parse(run.cutoff)) || !validVotes(row.feedback,run)) return {reason:'invalid_source'};
    let threadId, messageIds;
    if (ids!==undefined) {
      if (!Array.isArray(ids) || !ids.length || ids.some(id=>typeof id!=='string' || !id) || new Set(ids).size!==ids.length) return {reason:'invalid_source'};
      threadId=threads.find(id=>previousKey(id,ids)===row.turn || (ids.length===1 && previousKey(id,ids[0])===row.turn));
      messageIds=ids;
    } else {
      const match=(await individualMatches()).get(row.turn);
      threadId=match?.threadId; messageIds=match?.ids;
    }
    if (!threadId) return {reason:'unmatched_turn_hash'};
    const evidence=await readEvidence(mirror,scope,threadId,messageIds);
    if (!messageIds.every(id=>evidence.has(id))) return {reason:'missing_authorized_messages'};
    if (Date.parse(evidence.get(messageIds.at(-1)).createdAt)!==Date.parse(run.cutoff) ||
      messageIds.some((id,i)=>i>0 && compareMessages(evidence.get(messageIds[i-1]),evidence.get(id))>=0)) return {reason:'inconsistent_message_evidence'};
    const turn=digest([targetNamespace,binding,threadId,messageIds]);
    let generation=digest(['legacy-sqlite-v1',turn,row.generation,row.id]), generationKind='historical';
    if (targetSettings.model===run.model && targetSettings.version===run.version) {
      const context=await mirrorTurn(mirror,scope,threadId,messageIds.at(-1));
      if(context && !context.superseded && !context.turnTooLarge && JSON.stringify(context.turnMessageIds)===JSON.stringify(messageIds)) {
        let prefix;
        try {prefix=conversationPrefix(context.messages,messageIds.at(-1),context.partial,[env.SOLVE_G4OS_API_KEY?.trim()].filter(Boolean),messageIds);}
        catch(error) {if(!['turn_too_large','turn_incomplete','invalid_turn'].includes(error?.code)) throw error;}
        if (prefix && digest([row.turn,run.model,run.version,prefix])===row.generation && await context.valid()) {
          generation=digest([turn,run.model,run.version,prefix]); generationKind='current';
        }
      }
    }
    return {input:{threadId,turn,generation,run:{...run,turnMessageIds:messageIds},feedback:row.feedback},generationKind};
  }
  const results=[];
  for (const row of rows) {
    const record={runId:uuid.test(row.id)?row.id:null,votes:Array.isArray(row.feedback)?row.feedback.length:0};
    try {
      const matched=await map(row);
      if (!matched.input) results.push({...record,state:'unmapped',reason:matched.reason});
      else {
        if(apply) {
          const receipt=await mirror.run(scope,'import',matched.input);
          if (receipt?.id!==row.id) throw safeError('unconfirmed_import');
        }
        results.push({...record,state:apply?'applied':'eligible',generation:matched.generationKind});
      }
    } catch (error) {
      if (error?.status===401 || error?.status===403) throw safeError('mirror_access_denied');
      const reason=error?.code==='unconfirmed_import'?'unconfirmed_import':(error?.status===409?'conflict':'verification_or_import_failed');
      results.push({...record,state:'failed',reason});
    }
  }
  const totals={source:results.length,sourceVotes:results.reduce((n,r)=>n+r.votes,0),eligible:0,applied:0,unmapped:0,failed:0};
  for(const result of results) totals[result.state]++;
  return {mode:apply?'apply':'dry-run',destination:{org,connection,inboxId:scope.inboxId,channelAccountId:scope.channelAccountId,version:scope.version},
    oldBinding,totals,results};
}
