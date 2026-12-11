import {createHash} from 'node:crypto';
import {compareMessages,customerTurns,isCloserReply,isAutomatedOutgoing} from '../shared/customer-turns.mjs';
import {ConnectionError} from './discovery.mjs';
import {participantLabel} from '../supabase/functions/_shared/message-identity.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=(status,code,message)=>new ConnectionError(status,code,message);
const changed=()=>fail(409,'changed','A conversa mudou durante a leitura. A orientação precisa ser atualizada.');

// Leitura sob demanda, sempre na caixa autorizada. Não grava nem envia ao CRM.
export async function loadHubSpotTurn(connection,threadId,messageId,transport) {
  const timeout=AbortSignal.timeout(90000),root='https://api.hubapi.com/conversations/v3/conversations/';
  async function get(path,params={},budget=timeout) {
    const url=new URL(path,root);url.search=new URLSearchParams(params).toString();
    let response;
    try {response=await transport(url,{headers:{Authorization:'Bearer '+connection.token,Accept:'application/json'},
      redirect:'error',signal:AbortSignal.any([budget,AbortSignal.timeout(15000)])});}
    catch {throw fail(503,'context_unavailable','Não foi possível recuperar o contexto no HubSpot.');}
    if(!response.ok) {
      await response.body?.cancel();
      if([401,403].includes(response.status))throw fail(403,'access','A conexão perdeu acesso à conversa no HubSpot.');
      if(response.status===404)throw fail(404,'not_in_history','A conversa ou mensagem não está disponível no HubSpot.');
      if(response.status===429)throw fail(429,'rate_limit','O HubSpot limitou as consultas. Aguarde a recuperação automática.');
      throw fail(503,'context_unavailable','Não foi possível recuperar o contexto no HubSpot.');
    }
    try {return await response.json();}catch {throw fail(503,'context_unavailable','O HubSpot retornou um contexto inválido.');}
  }
  const path='threads/'+threadId;
  const actors=new Map();
  async function label(person) {
    if(person?.name?.trim())return person.name.trim();
    const id=person?.actorId;
    if(!/^[A-Za-z]-[A-Za-z0-9_-]+$/.test(id||''))return participantLabel(person);
    if(!actors.has(id))actors.set(id,get('actors/'+encodeURIComponent(id)).then(actor=>actor.name||'').catch(error=>{
      if(error.code==='access'||error.code==='rate_limit')throw error;
      return '';
    }));
    return participantLabel(person,await actors.get(id));
  }
  function assertThread(thread) {
    if(String(thread?.id)!==threadId || thread.archived || String(thread.inboxId)!==connection.inboxId ||
      String(thread.originalChannelAccountId)!==connection.channelAccountId)throw fail(403,'access','A conversa não pertence à caixa autorizada.');
  }
  const thread=await get(path);assertThread(thread);
  const threadVersion=value=>digest([value.id,value.inboxId,value.originalChannelAccountId,value.archived,value.status,value.assignedTo,value.updatedAt,value.latestMessageTimestamp]);
  const revision=threadVersion(thread),rows=new Map(),cursors=new Set(),snapshots=[],originals=new Map();
  const pageFingerprint=page=>digest(page.results?.filter(event=>event.type==='MESSAGE').map(event=>({
    id:event.id,createdAt:event.createdAt,updatedAt:event.updatedAt,archived:event.archived,text:event.text,
    direction:event.direction,channelAccountId:event.channelAccountId,senders:event.senders,
    attachments:event.attachments?.map(file=>({id:file.id,fileId:file.fileId})),truncationStatus:event.truncationStatus
  })));
  const params={sort:'-createdAt',limit:'100',archived:'false'};
  let after;
  for(let pageNumber=0;pageNumber<40;pageNumber++) {
    const page=await get(path+'/messages',{...params,...(after?{after}:{})});
    if(!Array.isArray(page?.results))throw fail(503,'context_unavailable','O HubSpot retornou um histórico inválido.');
    snapshots.push({params:{...params,...(after?{after}:{})},fingerprint:pageFingerprint(page)});
    for(const event of page.results) {
      if(event.archived || event.type!=='MESSAGE' || !['INCOMING','OUTGOING'].includes(event.direction) ||
        (event.channelAccountId!=null && String(event.channelAccountId)!==connection.channelAccountId))continue;
      if(typeof event.id!=='string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(event.id) || !Number.isFinite(Date.parse(event.createdAt)) ||
        (event.conversationsThreadId!=null && String(event.conversationsThreadId)!==threadId))throw fail(503,'context_unavailable','O HubSpot retornou uma entrada inválida.');
      let text=event.text;
      if(event.truncationStatus && event.truncationStatus!=='NOT_TRUNCATED') {
        const original=await get(path+'/messages/'+encodeURIComponent(event.id)+'/original-content');
        if(typeof original.text!=='string')throw fail(503,'context_unavailable','O texto completo desta entrada ainda não está disponível.');
        text=original.text;
        originals.set(event.id,digest(text));
      }
      const kind=event.direction==='INCOMING'?'in':'out',sender=event.senders?.[0];
      const author=(await label(sender)) || (kind==='in'?'Contato':'Equipe');
      const automated=isAutomatedOutgoing({kind,author,text,actorId:sender?.actorId||event.createdBy});
      rows.set(event.id,{id:event.id,kind,author,createdAt:new Date(event.createdAt).toISOString(),
        text:typeof text==='string'?text:(event.attachments?.length?'Mensagem com anexo':'Mensagem sem texto'),
        ...(automated?{automated:true}:{}),...(event.attachments?.length?{hasAttachment:true}:{})});
    }
    const next=page.paging?.next?.after;
    if(page.paging?.next && (next==null || !String(next) || String(next).length>2048 || String(next)===after || cursors.has(String(next))))
      throw fail(503,'context_unavailable','A paginação do HubSpot não avançou.');
    after=next==null?null:String(next);if(after)cursors.add(after);
    const ordered=[...rows.values()].sort(compareMessages);
    const group=customerTurns(ordered).find(item=>item.messageIds.includes(messageId));
    if(!group) {if(!after)break;continue;}
    if(group.lastId!==messageId)return {superseded:true};
    if(group.messageIds.length>256)return {turnTooLarge:true};
    const first=ordered.findIndex(message=>message.id===group.messageIds[0]),before=ordered.slice(0,first);
    if(after && (!before.some(isCloserReply) || before.length<120))continue;
    const last=ordered.findIndex(message=>message.id===messageId);
    const endThread=await get(path);assertThread(endThread);
    if(threadVersion(endThread)!==revision)throw changed();
    return {thread,messages:[...before.slice(-120),...ordered.slice(first,last+1)],turnMessageIds:group.messageIds,
      open:group.open,partial:Boolean(after)||before.length>120,valid:async()=>{
        const budget=AbortSignal.timeout(90000),current=await get(path,{},budget);assertThread(current);
        if(threadVersion(current)!==revision)return false;
        for(let offset=0;offset<snapshots.length;offset+=4) {
          const matches=await Promise.all(snapshots.slice(offset,offset+4).map(async snapshot=>
            pageFingerprint(await get(path+'/messages',snapshot.params,budget))===snapshot.fingerprint));
          if(matches.some(value=>!value))return false;
        }
        for(const [id,fingerprint] of originals) {
          const original=await get(path+'/messages/'+encodeURIComponent(id)+'/original-content',{},budget);
          if(typeof original.text!=='string' || digest(original.text)!==fingerprint)return false;
        }
        const latest=await get(path,{},budget);assertThread(latest);
        return threadVersion(latest)===revision;
      }};
  }
  if(after)throw fail(422,'context_limit','Este histórico exige revisão manual por exceder a janela de recuperação do copiloto.');
  throw fail(404,'not_in_history','Esta entrada não está disponível na conversa autorizada.');
}
