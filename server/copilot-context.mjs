import {createHash} from 'node:crypto';
import {mirrorTurn} from './mirror-turn.mjs';
import {loadHubSpotTurn} from './hubspot-turn.mjs';
import {ConnectionError} from './discovery.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pending=()=>({pending:true,status:'context_loading',retryAfterMs:1500});

export function createCopilotContext({mirror,checkpoint,transport,loadTurn=loadHubSpotTurn,now=Date.now}) {
  const work=new Map();
  async function resolve(req,threadId,messageId) {
    if(!mirror)return checkpoint.resolveHistory(req,threadId,messageId);
    const currentScope=()=>checkpoint.activeScope(req),scope=await currentScope();
    const key=digest([scope,threadId,messageId]),cached=work.get(key);
    if(cached && cached.expires>now()) {
      if(cached.error)throw cached.error;
      return cached.context || pending();
    }
    if(cached)work.delete(key);
    const context=await mirrorTurn(mirror,scope,threadId,messageId,{currentScope});
    if(context && !context.turnIncomplete)return context;
    const shared=work.get(key);
    if(shared && shared.expires>now()) {
      if(shared.error)throw shared.error;
      return shared.context || pending();
    }
    if(work.size>=100) {
      for(const [id,value] of work)if(value.expires<=now())work.delete(id);
      if(work.size>=100)throw new ConnectionError(503,'context_busy','A recuperação está ocupada. Tente novamente em instantes.');
    }
    const entry={expires:now()+95000};work.set(key,entry);
    entry.promise=(async()=>{
      const connection=await checkpoint.activeConnection(req);
      if(connection.version!==scope.version)throw new ConnectionError(409,'changed','A conexão mudou durante a leitura.');
      const visible=await mirror.visible(scope,[threadId]);
      if(!visible.includes(threadId))throw new ConnectionError(403,'access','A conversa não está disponível nesta caixa.');
      const restored=await loadTurn(connection,threadId,messageId,transport);
      if((await currentScope()).version!==scope.version)throw new ConnectionError(409,'changed','A conexão mudou durante a leitura.');
      if(restored.superseded || restored.turnTooLarge) {entry.context=restored;return;}
      if(!await mirror.ensureReference(scope,restored.thread))throw new ConnectionError(403,'access','Não foi possível confirmar o vínculo da conversa.');
      const {thread,valid,...prefix}=restored;
      entry.context={...prefix,scope:digest([scope.inboxId,scope.channelAccountId,scope.version]),mirrorScope:scope,valid:async()=>{
        if((await currentScope()).version!==scope.version)return false;
        if(!(await mirror.visible(scope,[threadId])).includes(threadId))return false;
        return await valid() && (await currentScope()).version===scope.version;
      }};
    })().catch(error=>{entry.error=error;}).finally(()=>{entry.expires=now()+(entry.error?3000:30000);});
    return pending();
  }
  resolve.close=()=>Promise.allSettled([...work.values()].map(entry=>entry.promise));
  return resolve;
}
