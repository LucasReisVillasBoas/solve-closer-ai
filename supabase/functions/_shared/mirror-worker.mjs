import {createHash,randomUUID} from 'node:crypto';
import {sha} from './mirror-signature.mjs';
import {isAutomatedOutgoing,participantLabel} from './message-identity.mjs';

const root='https://api.hubapi.com';
const conv='/conversations/v3/conversations/';
const fail=(code,wait=30,status=0)=>Object.assign(new Error(code),{code,wait,status});
const safeId=v=>typeof v==='string'&&/^[\w.:-]{1,160}$/.test(v);
const iso=v=>Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
function nextPage(page,cp) {
  if(!Array.isArray(page.results)) throw fail('schema');
  if(!page.paging?.next)return null;
  const after=String(page.paging.next.after??'');
  if(!after||after.length>2048||cp.after===after||cp.visited?.includes(sha(after)))throw fail('cycle');
  return {after,visited:[...(cp.visited||[]),sha(after)]};
}
function permanentRaw(value) {
  if(Array.isArray(value))return value.map(permanentRaw);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,/url$/i.test(k)&&typeof v==='string'&&/^https?:\/\//.test(v)?v.split(/[?#]/)[0]:permanentRaw(v)]));
}
export async function executeJob(job,cfg,{write,fetchImpl,storeStream,copyStream}) {
  const proof={jobId:job.id,lease:job.lease};
  const persist=(op,input)=>write(op,{...proof,...input});
  async function transport(operation,url,authorization) {
    const start=Date.now(),id=randomUUID();
    if(!await persist('renew',{}))throw fail('rate',1,429);
    const audit={id,operation,trace:job.lease,attempt:job.attempt||1};
    await write('transport',{...audit,duration:0,status:null});
    let response;
    try {
      response=await fetchImpl(url,{headers:authorization?{Authorization:'Bearer '+cfg.token}: {},
        method:'GET',redirect:'error',signal:AbortSignal.timeout(35000)});
    } catch { throw fail('network'); }
    finally {await write('transport',{...audit,duration:Date.now()-start,status:response?.status??null,done:true});}
    if(!response.ok){
      const h=response.headers.get('retry-after');
      await response.body?.cancel();
      if(response.status===429)throw fail('rate',Math.max(1,Number(h)||Math.ceil((Date.parse(h)-Date.now())/1000)||60),429);
      throw fail([401,403].includes(response.status)?'access':'unavailable',30,response.status);
    }
    return response;
  }
  async function get(op,path,params={}) {
    const url=new URL(path,root);
    if(url.origin!==root)throw fail('schema');
    url.search=new URLSearchParams(params).toString();
    try {return await (await transport(op,url,true)).json();}
    catch(e){if(e.code)throw e;throw fail('schema');}
  }
  const cp=job.checkpoint||{};
  if(job.kind==='catalog'){
    const page=await get('threads.list',conv+'threads',{inboxId:cfg.inboxId,sort:'id',limit:'500',archived:'false',...(cp.after?{after:cp.after}:{})});
    const next=nextPage(page,cp);
    const rows=new Map((cp.top||[]).map(t=>[t.id,t]));
    for(const t of page.results) if(String(t.inboxId)===cfg.inboxId&&String(t.originalChannelAccountId)===cfg.channelAccountId&&!t.archived&&/^\d{1,32}$/.test(t.id)&&iso(t.latestMessageTimestamp)){
      rows.set(t.id,{id:t.id,time:iso(t.latestMessageTimestamp)});
    }
    const top=[...rows.values()].sort((a,b)=>b.time.localeCompare(a.time)||b.id.localeCompare(a.id,'en',{numeric:true})).slice(0,100);
    return persist('catalog',{threads:top.map(t=>t.id),next:next?{...next,top}:null});
  }
  const tid=job.threadId;
  if(!/^\d{1,32}$/.test(tid))throw fail('schema');
  const path=conv+'threads/'+tid;
  let thread;
  try {thread=await get('threads.get',path);}
  catch(e){if(e.status!==404)throw e;
    try {thread=await get('threads.get',path,{archived:'true'});}
    catch(other){if(other.status!==404)throw other;
      if(job.event?.type==='conversation.creation'&&job.attempt<4)throw fail('not_visible');
      return persist('remove',{reason:'unavailable'});
    }
  }
  if(String(thread.id)!==tid)throw fail('schema');
  if(String(thread.inboxId)!==cfg.inboxId||String(thread.originalChannelAccountId)!==cfg.channelAccountId)return persist('remove',{reason:'outside'});
  if(thread.archived)return persist('remove',{reason:'archived'});
  const mid=job.event?.messageId;
  let page,next=null;
  if(job.kind==='live'&&mid){
    if(!safeId(mid))throw fail('schema');
    try {const single=await get('messages.get',path+'/messages/'+encodeURIComponent(mid));if(single.id!==mid)throw fail('not_visible');page={results:[single]};}
    catch(e){if(e.status===404)throw fail('not_visible',5);throw e;}
  } else if(job.kind==='refresh'){
    page=await get('messages.list',path+'/messages',{sort:'-createdAt',archived:'false',limit:'15',...(cp.after?{after:cp.after}:{})});
    next=nextPage(page,cp);
  } else page={results:[]};
  const actors=new Map();
  async function name(actor){
    if(actor?.name?.trim())return actor.name.trim();
    if(!/^[A-Z]-[\w-]+$/.test(actor?.actorId||''))return participantLabel(actor);
    if(!actors.has(actor.actorId)){
      try{actors.set(actor.actorId,(await get('actors.get',conv+'actors/'+actor.actorId)).name||'');}
      catch(e){if(e.status!==404)throw e;actors.set(actor.actorId,'');}
    }
    return participantLabel(actor,actors.get(actor.actorId));
  }
  let contact=null;const messages=[];
  for(const original of page.results){
    if(!safeId(original.id)||!iso(original.createdAt)||original.conversationsThreadId&&String(original.conversationsThreadId)!==tid)throw fail('schema');
    if(original.channelAccountId&&String(original.channelAccountId)!==cfg.channelAccountId)continue;
    let raw=permanentRaw(original),gaps=0;
    const messagePath=path+'/messages/'+encodeURIComponent(original.id);
    if(original.truncationStatus&&original.truncationStatus!=='NOT_TRUNCATED'){
      try {const full=await get('messages.original',messagePath+'/original-content');
        if(typeof full.text!=='string'&&typeof full.richText!=='string')gaps++;
        else raw={...raw,originalContent:permanentRaw(full)};
      } catch(e){if(![403,404].includes(e.status))throw e;gaps++;}
    }
    const media=[];
    for(const a of original.attachments||[]){
      const fileId=String(a.fileId??a.id??'');
      if(!/^\d{1,32}$/.test(fileId)){media.push({status:'reference',type:a.type||null});if(!['QUICK_REPLIES','LOCATION'].includes(a.type))gaps++;continue;}
      const metadata={fileId,name:a.name??a.fileName??null,type:a.mimeType??a.type??null,sourceSize:a.size??null};
      try {
        const signed=await get('files.sign','/files/v3/files/'+fileId+'/signed-url');
        const url=new URL(signed.url);
        if(url.protocol!=='https:'||url.username||url.password||url.port||!/(?:^|\.)(?:hubspot\.com|hubspot\.net|hubspotusercontent[\w-]*\.(?:net|com)|hubspotusercontent\.com|hsfs-[\w-]+\.com)$/.test(url.hostname))throw fail('schema');
        const response=await transport('files.read',url,false);
        const expected=Number(signed.size??a.size??response.headers.get('content-length')??NaN);
        const staging=cfg.version+'/'+sha(randomUUID());
        await persist('reserve_media',{messageId:original.id,path:staging,temporary:true});
        const hash=createHash('sha256');let size=0;
        if(!response.body)throw fail('network');
        const stream=response.body.pipeThrough(new TransformStream({transform(chunk,controller){
          size+=chunk.byteLength;hash.update(chunk);controller.enqueue(chunk);
        }}));
        await storeStream(staging,stream);
        if(Number.isFinite(expected)&&expected!==size)throw fail('network');
        const checksum=hash.digest('hex'), logical=cfg.version+'/'+sha(JSON.stringify([tid,original.id,fileId,checksum]));
        const object=await persist('reserve_media',{messageId:original.id,path:logical});
        await copyStream(staging,object);
        await persist('retire_temp',{path:staging});
        media.push({...metadata,status:'stored',size,sha256:checksum,object});
      } catch(e){
        const transient=e.code==='network'||e.status>=500;
        if(e.code==='rate'||(transient && (job.attempt||1)<4))throw e;
        media.push({...metadata,status:'unavailable',reason:transient?'transfer_incomplete':e.code==='oversize'?'storage_size_limit':e.status===403?'permission':e.status===404?'missing':'unsupported'});gaps++;
      }
    }
    let projection=null;
    const kind=original.type==='COMMENT'?'note':original.type==='MESSAGE'&&original.direction==='INCOMING'?'in':original.type==='MESSAGE'&&original.direction==='OUTGOING'?'out':null;
    if(kind&&!original.archived){
      const sender=original.senders?.[0],author=await name(sender)||(kind==='in'?'Contato':'Equipe');
      const automated=isAutomatedOutgoing({kind,author,text:raw.originalContent?.text||original.text,actorId:sender?.actorId||original.createdBy});
      projection={id:original.id,kind,createdAt:iso(original.createdAt),author,text:raw.originalContent?.text||original.text||(media.length?'Mensagem com anexo':'Mensagem sem texto'),
        ...(automated?{automated:true}:{}),...(media.length?{attachments:media.map(({object,...visible})=>visible)}:{})};
      if(!contact&&!cp.after)contact=kind==='in'?await name(sender):kind==='out'?await name(original.recipients?.[0]):null;
    }
    messages.push({raw,projection,media,gaps,modified:iso(original.updatedAt||original.createdAt)});
  }
  const row={id:tid,status:['OPEN','CLOSED'].includes(thread.status)?thread.status:'UNKNOWN',latestMessageTimestamp:iso(thread.latestMessageTimestamp||thread.createdAt),...(contact?{name:contact}:{})};
  if(!row.latestMessageTimestamp)throw fail('schema');
  return persist('page',{thread:permanentRaw(thread),row,messages,next});
}
