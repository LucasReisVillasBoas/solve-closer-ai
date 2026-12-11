import { compareMessages, isCloserReply } from '../shared/customer-turns.mjs';
import {participantLabel} from '../supabase/functions/_shared/message-identity.mjs';
import { createQueuePages, queueFilters, QueueError } from './hubspot-queue-pages.mjs';
export { localRequest } from './request-access.mjs';
import { localRequest } from './request-access.mjs';

const root = 'https://api.hubapi.com/conversations/v3/conversations/';
const queuePath = '/api/hubspot/threads';
const size = 100;
const previewWorkers = 4;
const previewLifetime = 60_000;

class Failure extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function unavailable() {
  return new Failure(502, 'upstream', 'Não foi possível consultar o HubSpot. Tente atualizar novamente.');
}

function timestamp(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function results(page) {
  if (!Array.isArray(page?.results)) throw unavailable();
  return page.results;
}

function participantName(person) {
  return participantLabel(person);
}

function visibleEvents(page, accountId) {
  return results(page).filter(event => event.id && timestamp(event.createdAt) && !event.archived
    && (event.type === 'COMMENT' || (event.type === 'MESSAGE' && ['INCOMING', 'OUTGOING'].includes(event.direction)
      && (!event.channelAccountId || String(event.channelAccountId) === accountId))));
}

function body(event) {
  return event.text?.trim() || (event.attachments?.length ? 'Mensagem com anexo' : 'Mensagem sem texto');
}

function fileName(value) {
  const name=typeof value==='string'?value.trim():'';
  return name && !/^https?:\/\//i.test(name)?name.slice(0,255):undefined;
}

function fileReferences(event) {
  if(!Array.isArray(event.attachments))return [];
  return event.attachments.map(file=>{
    const fileId=String(file?.fileId??file?.id??''),name=fileName(file?.name??file?.fileName);
    return {...(/^\d{1,32}$/.test(fileId)?{fileId}:{}),
      ...(name?{name}:{}),status:'unavailable'};
  });
}

function newest(a, b) {
  return Date.parse(b.latestMessageTimestamp) - Date.parse(a.latestMessageTimestamp)
    || String(b.id).localeCompare(String(a.id), 'en', { numeric: true });
}

export function createHubSpotMiddleware(env, fetchImpl, share, {mirror,scope}={}) {
  const inbox = env.SOLVE_HUBSPOT_INBOX_ID?.trim();
  const account = env.SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID?.trim();
  const auth = env.SOLVE_HUBSPOT_TOKEN?.trim() ? 'Bearer ' + env.SOLVE_HUBSPOT_TOKEN.trim() : env.SOLVE_REVIEW_INMEM?.trim();
  let allowed = new Set();
  let previews = new Map();
  let membershipRevision = 0;
  let listing;
  const queueWork = {};
  const pages=createQueuePages();
  const requestedBatch=Number(env.SOLVE_HUBSPOT_COLD_BATCH);
  const coldBatch=Number.isInteger(requestedBatch) && requestedBatch>=1 && requestedBatch<=20 ? requestedBatch : 15;
  let index=[], rowsById=new Map(), updatedAt, indexMirrored=false;
  let metadataJob;
  const metadataWork={};
  const liveWork={};
  let liveJob, liveCheckedAt, liveBoundary, liveHadFullPage;
  const readingPages=new Map();
  const attachmentAnchors=new Map();
  let refreshSequence=0, lastPublished=0;
  async function mirroredRead(method,...args) {
    if (typeof mirror?.[method]!=='function') return null;
    try {return await mirror[method](scope,...args);}
    catch(error) {
      if ([401,403].includes(error?.status)) throw new Failure(error.status,'access','A permissão de leitura do espelho mudou. Atualize a fila.');
      if (error?.status===409) throw new Failure(409,'changed','O espelho mudou. Atualize a conversa.');
      throw new Failure(503,'mirror_unavailable','Não foi possível confirmar o acesso à cópia desta caixa.');
    }
  }

  async function get(resource, params = {}) {
    const url = new URL(resource, root);
    url.search = new URLSearchParams(params).toString();
    const response = await fetchImpl(url, {
      headers: { Authorization: auth, Accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (response.status === 401 || response.status === 403) {
      throw new Failure(response.status, 'access', 'Verifique a credencial e a permissão conversations.read da Solve.');
    }
    if (response.status === 429) throw new Failure(429, 'rate_limit', 'O HubSpot atingiu o limite de consultas. Tente novamente em instantes.');
    if (response.status === 404) throw new Failure(404, 'upstream_not_found', 'O recurso consultado não foi encontrado no HubSpot.');
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      throw new Failure(response.status, 'upstream_request', 'O HubSpot recusou os parâmetros da consulta.');
    }
    if (!response.ok) throw unavailable();
    return response.json();
  }

  function pageMessages(id, after, limit=30) {
    const params = { sort: '-createdAt', limit:String(limit), archived: 'false' };
    if (after) params.after = after;
    return get('threads/' + id + '/messages', params);
  }

  function actors() {
    const names = new Map();
    return async function label(person) {
      if (person?.name?.trim()) return person.name.trim();
      const id = person?.actorId;
      if (!id || !/^[A-Za-z]-[A-Za-z0-9_-]+$/.test(id)) return participantName(person);
      if (!names.has(id)) names.set(id, get('actors/' + id).then(actor => actor.name || '').catch(error => {
        if (error.code === 'access' || error.code === 'rate_limit') throw error;
        return '';
      }));
      return (await names.get(id)) || participantName(person);
    };
  }

  function collectThreads(recent,previous=[]) {
    const latest=new Map(previous.map(t=>[String(t.id),t]));
    for (const thread of results(recent)) {
      if (String(thread.inboxId)!==inbox || String(thread.originalChannelAccountId)!==account || thread.archived ||
          !/^\d+$/.test(thread.id) || !timestamp(thread.latestMessageTimestamp)) continue;
      const id=String(thread.id),existing=latest.get(id);
      if(!existing || newest(thread,existing)<=0) latest.set(id,thread);
    }
    return [...latest.values()].sort(newest).slice(0,size);
  }

  async function topThreads() {
    // Timestamp sorting is ascending, and the documented "after" cursor is for ID sorting.
    // A complete recent window often answers the query in one call. Otherwise page by ID
    // so ties in latestMessageTimestamp cannot drop conversations at page boundaries.
    const pageSize = 500;
    const base = { inboxId: inbox, archived: 'false', limit: String(pageSize) };
    const recent = await get('threads', { ...base, sort: 'latestMessageTimestamp',
      latestMessageTimestampAfter: new Date(Date.now() - 86400000).toISOString() });
    const top = collectThreads(recent);
    if (top.length < size || recent.paging?.next || recent.results.length === pageSize) {
      return catalogById();
    }
    return top;
  }
  async function catalogById() {
    let top=[];
    const cursors=new Set();
    const params={inboxId:inbox,archived:'false',limit:'500',sort:'id'};
    for (;;) {
      const page=await get('threads',params);
      top=collectThreads(page,top);
      const next=page.paging?.next;
      if(!next)return top;
      const after=String(next.after??'');
      if(!after || cursors.has(after))throw unavailable();
      cursors.add(after);
      params.after=after;
    }
  }
  function basicRow(thread) {
    const id=String(thread.id);
    return {id,name:thread.associatedContactId?'Contato '+thread.associatedContactId:'Conversa '+id,
      status:['OPEN','CLOSED'].includes(thread.status)?thread.status:'UNKNOWN',
      latestMessageTimestamp:timestamp(thread.latestMessageTimestamp),preview:'',previewUnavailable:false};
  }
  const revisionOf=t=>JSON.stringify([timestamp(t.latestMessageTimestamp),t.updatedAt,t.associatedContactId]);
  function cachedRow(t) {
    const row=basicRow(t), known=previews.get(row.id);
    return known?.revision===revisionOf(t) && known.expires>Date.now()?{...row,...known.fields}:row;
  }
  async function enrichRows(top, verifyMembership=false, reuseRevision=false) {
    const started=membershipRevision;
    const label = actors();
    const threads = new Array(top.length);
    let cursor = 0;
    let stopAfterRateLimit = false;
    let accessError;
    async function enrich(thread) {
      const id = String(thread.id);
      const row=basicRow(thread);
      const revision = revisionOf(thread);
      const known = previews.get(id);
      if (stopAfterRateLimit) return { ...row, previewUnavailable: true };
      try {
        if (verifyMembership) await checkMembership(id);
        if (known?.revision === revision && (reuseRevision || known.expires > Date.now())) return { ...row,...known.fields };
        const events = visibleEvents(await pageMessages(id), account);
        const participant = events.find(event => event.type === 'MESSAGE' && event.direction === 'INCOMING')?.senders?.[0]
          || events.find(event => event.type === 'MESSAGE' && event.direction === 'OUTGOING')?.recipients?.[0];
        const first = events[0];
        const fields = { name: (await label(participant)) || row.name,
          preview: first ? (first.type === 'COMMENT' ? 'Nota interna · ' : '') + body(first).slice(0, 180) : '' };
        if (started===membershipRevision) previews.set(id, { revision, expires: Date.now() + previewLifetime, fields });
        return { ...row, ...fields };
      } catch (error) {
        if (error.code === 'access' || error.code==='not_in_queue') accessError = error;
        if (verifyMembership && error.code==='upstream_not_found') accessError=missingThread(id);
        if (error.code === 'rate_limit') stopAfterRateLimit = true;
        return { ...row, previewUnavailable: true };
      }
    }
    async function worker() {
      while (cursor < top.length && !accessError) {
        const index = cursor++;
        threads[index] = await enrich(top[index]);
      }
    }
    await Promise.all(Array.from({ length: Math.min(top.length, previewWorkers) }, worker));
    if (accessError) throw accessError;
    return threads;
  }
  function unchanged(start) {
    if (start!==membershipRevision) throw new Failure(409,'changed','A caixa mudou durante a consulta. Atualize a fila.');
  }
  function install(sequence,top,threads,at,mirrored=false) {
    if (sequence<lastPublished) throw new Failure(409,'changed','A fila foi atualizada durante a consulta.');
    lastPublished=sequence;
    liveCheckedAt=undefined;
    restoreQueue(threads);
    rowsById=new Map(top.map(t=>[String(t.id),t]));
    index=threads; updatedAt=at; indexMirrored=mirrored;
    for(const id of previews.keys()) if(!allowed.has(id)) previews.delete(id);
  }
  async function summaries() {
    if (mirror) {
      if(liveCheckedAt!==undefined)await refreshLive();
      else await metadata();
      const rows=indexMirrored?index:await previewsFor(index.map(r=>r.id),true);
      return {threads:rows,updatedAt,unavailablePreviews:rows.filter(r=>r.previewUnavailable).length};
    }
    const start=membershipRevision, sequence=++refreshSequence;
    const top=await topThreads(), threads=await enrichRows(top);
    unchanged(start);
    install(sequence,top,threads,new Date().toISOString());
    return {threads,updatedAt,unavailablePreviews:threads.filter(t=>t.previewUnavailable).length};
  }
  function mirrorRows(mirrored) {
    const seen=new Set();
    if (!Array.isArray(mirrored.threads) || !timestamp(mirrored.updatedAt) ||
      mirrored.threads.some(r=>!r || !/^\d+$/.test(r.id) || !timestamp(r.latestMessageTimestamp) ||
        (r.inboxId!=null && String(r.inboxId)!==inbox) || (r.originalChannelAccountId!=null && String(r.originalChannelAccountId)!==account))) throw unavailable();
    return [...mirrored.threads].sort(newest).filter(r=>{if(seen.has(String(r.id))) return false; seen.add(String(r.id)); return true;}).slice(0,size)
      .map(r=>({id:String(r.id),name:typeof r.name==='string'?r.name:'Conversa '+r.id,
        status:['OPEN','CLOSED'].includes(r.status)?r.status:'UNKNOWN',latestMessageTimestamp:timestamp(r.latestMessageTimestamp),
        preview:typeof r.preview==='string'?r.preview:'',previewUnavailable:r.previewUnavailable===true}));
  }
  async function metadata() {
    const start=membershipRevision, sequence=++refreshSequence;
    const mirrored=await mirroredRead('queue');
    unchanged(start);
    if (mirrored) {
      const rows=mirrorRows(mirrored);
      install(sequence,[],rows,mirrored.updatedAt,true);
    } else {
      const candidates=await topThreads();
      const ids=candidates.map(row=>String(row.id));
      const visible=await visibleIds(ids);
      const top=candidates.filter(row=>visible.has(String(row.id)));
      unchanged(start);
      install(sequence,top,top.map(cachedRow),new Date().toISOString());
    }
    return {threads:index,updatedAt};
  }
  async function readActivityWindow(boundary) {
    let after=boundary-1, top=[];
    for (;;) {
      const page=await get('threads',{inboxId:inbox,archived:'false',sort:'latestMessageTimestamp',
        latestMessageTimestampAfter:new Date(after).toISOString(),limit:'500'});
      top=collectThreads(page,top);
      if(!page.paging?.next && page.results.length<500)return top;
      // HubSpot sorts activity ascending. The repeat at the upper boundary keeps
      // all ties. A full page at a single timestamp requires the ID-based scan.
      const times=page.results.map(t=>Date.parse(t.latestMessageTimestamp));
      if(!times.length || times.some((n,i)=>!Number.isFinite(n) || (i>0 && n<times[i-1])))return null;
      const nextAfter=times.at(-1)-1;
      if(nextAfter<=after)return null;
      after=nextAfter;
    }
  }
  async function liveMetadata() {
    const start=membershipRevision, checked=Date.now();
    if(liveCheckedAt!==undefined && checked-liveCheckedAt<5000) {
      const ids=index.map(r=>r.id),visible=await visibleIds(ids);
      unchanged(start);
      for(const id of ids)if(!visible.has(id))missingThread(id);
      return;
    }
    const sequence=++refreshSequence;
    let candidates;
    let baseline=index;
    if(!updatedAt && mirror) {
      const seed=await mirroredRead('queue');
      if(seed)baseline=mirrorRows(seed);
    }
    const oldest=baseline.at(-1)?.latestMessageTimestamp;
    // The oldest displayed timestamp bounds all current candidates. Re-read that
    // window so transfers, status changes and ties are not merely appended to it.
    // If an empty authoritative index was already established, start at that scan.
    const boundary=liveCheckedAt!==undefined ? liveBoundary : oldest ? Date.parse(oldest) : undefined;
    if(boundary!==undefined) {
      const window=await readActivityWindow(boundary);
      // A short mirror sample locates recent activity but cannot establish that
      // older eligible threads do not exist. Only a previous full origin scan can.
      if(window && (window.length===size || (liveCheckedAt!==undefined && !liveHadFullPage)))candidates=window;
      else candidates=await catalogById();
    }
    if(!candidates)candidates=await topThreads();
    const visible=await visibleIds(candidates.map(t=>String(t.id)));
    const top=candidates.filter(t=>visible.has(String(t.id)));
    unchanged(start);
    install(sequence,top,top.map(cachedRow),new Date(checked).toISOString());
    liveCheckedAt=checked;
    liveBoundary=candidates.length ? Date.parse(candidates.at(-1).latestMessageTimestamp) : checked;
    liveHadFullPage=candidates.length===size;
  }
  function refreshLive() {
    if(share)return share(liveWork,liveMetadata);
    liveJob??=liveMetadata().finally(()=>{liveJob=undefined;});
    return liveJob;
  }
  async function listPage(params) {
    const filters=queueFilters(params);
    const direct=params.has('fresh') || liveCheckedAt!==undefined;
    if(params.has('cursor')) {
      const cursor=params.get('cursor'), permitted=id=>allowed.has(id);
      const frozen=pages.next(cursor,filters,permitted);
      if(direct)await refreshLive();
      else if(!mirror) return frozen;
      // A transferred thread may have disappeared from the mirror since the first page.
      // Refresh membership, retaining the original cursor's order and search result.
      else await metadata();
      return pages.next(cursor,filters,permitted);
    }
    if(direct)await refreshLive();
    else if (share) await share(metadataWork,metadata);
    else {metadataJob??=metadata().finally(()=>{metadataJob=undefined;}); await metadataJob;}
    let threads=index;
    if(filters.q && !indexMirrored) {
      threads=await previewsFor(index.map(r=>r.id),true);
      if (threads.some(r=>r.previewUnavailable)) throw new Failure(502,'incomplete_search','A busca não conseguiu conferir a fila completa. Tente novamente.');
    }
    return pages.first(threads,updatedAt,filters,id=>allowed.has(id));
  }
  async function previewsFor(ids,search=false) {
    const start=membershipRevision;
    if (ids.some(id=>!allowed.has(id))) throw new Failure(404,'not_in_queue','Uma conversa saiu da fila. Atualize para conferir.');
    if (indexMirrored) {
      await metadata();
      unchanged(start);
      if (ids.some(id=>!allowed.has(id))) throw new Failure(404,'not_in_queue','Uma conversa saiu da fila. Atualize para conferir.');
      if (indexMirrored) return ids.map(id=>index.find(r=>r.id===id));
    }
    const top=ids.map(id=>rowsById.get(id));
    if (top.some(t=>!t)) throw new Failure(409,'changed','Atualize a fila antes de carregar as prévias.');
    const rows=await enrichRows(top,!search,search && liveCheckedAt!==undefined);
    if ((await visibleIds(ids)).size!==ids.length) throw new Failure(409,'changed','A caixa mudou. Atualize a fila.');
    unchanged(start);
    if (ids.some(id=>!allowed.has(id))) throw new Failure(409,'changed','A fila mudou durante a consulta.');
    return rows;
  }

  function restoreQueue(threads) {
    allowed = new Set(threads.slice(0, size).map(thread => thread.id).filter(id => typeof id === 'string' && /^\d+$/.test(id)));
  }

  function missingThread(id) {
    allowed.delete(id);
    previews.delete(id);
    index=index.filter(row=>row.id!==id);
    membershipRevision++;
    const error = new Failure(404, 'not_in_queue', 'Esta conversa saiu da caixa configurada. Atualize para conferir.');
    error.removedThreadId = id;
    return error;
  }

  async function checkMembership(id) {
    const thread=await get('threads/'+id);
    if(String(thread.id)!==id || thread.archived || String(thread.inboxId)!==inbox || String(thread.originalChannelAccountId)!==account) throw missingThread(id);
  }
  async function visibleIds(ids) {
    if (!mirror?.visible || ids.length===0) return new Set(ids);
    const values=await mirroredRead('visible',ids);
    if (!Array.isArray(values)) throw new Failure(503,'mirror_unavailable','Não foi possível conferir a visibilidade da caixa.');
    return new Set(values.filter(id=>ids.includes(id)));
  }
  async function markStoredFiles(threadId,after,messages) {
    if(!mirror?.history || !messages.some(m=>m.attachments?.some(f=>f.fileId)))return;
    const anchor=after?attachmentAnchors.get(JSON.stringify([threadId,after])):null;
    let snapshot;
    try {snapshot=await mirroredRead('history',threadId,anchor??null,100);}
    catch(error) {
      if(error.code==='mirror_unavailable')return; // The authoritative page is still readable.
      throw error;
    }
    const byId=new Map((Array.isArray(snapshot?.messages)?snapshot.messages:[]).map(m=>[m?.id,m]));
    for(const message of messages) {
      const known=byId.get(message.id)?.attachments;
      if(!Array.isArray(known))continue;
      for(const file of message.attachments??[]) {
        const stored=file.fileId && known.find(f=>f?.fileId===file.fileId && f.status==='stored');
        if(!stored)continue;
        file.status='stored';
        const name=fileName(stored.name);
        if(!file.name && name)file.name=name;
      }
    }
  }
  async function history(id, after, limit, fresh) {
    if (!allowed.has(id)) throw new Failure(404, 'not_in_queue', 'Esta conversa saiu da fila. Atualize para conferir.');
    const start=membershipRevision;
    if (!fresh && (after==null || after.startsWith('mirror:')) && mirror) {
      const hot=await mirroredRead('history',id,after,limit??30);
      unchanged(start);
      if (hot && allowed.has(id)) {
        if (!Array.isArray(hot.messages) || hot.messages.length>(limit??30) || (hot.nextAfter!=null &&
          (typeof hot.nextAfter!=='string' || hot.nextAfter.length>2048 || !hot.nextAfter.startsWith('mirror:') || hot.nextAfter===after))) throw unavailable();
        const seen=new Set(), messages=[];
        for(const m of hot.messages) {
          if(!m || typeof m.id!=='string' || !m.id || !['in','out','note'].includes(m.kind) || typeof m.author!=='string' ||
            typeof m.text!=='string' || !timestamp(m.createdAt) || (m.channelAccountId!=null && String(m.channelAccountId)!==account)) throw unavailable();
          const attachments=Array.isArray(m.attachments) ? m.attachments.map(file=>({
            ...(typeof file.name==='string'?{name:file.name}:{}),...(typeof file.fileId==='string' && /^\d+$/.test(file.fileId)?{fileId:file.fileId}:{}),
            status:file.status==='stored'?'stored':'unavailable'
          })) : [];
          if(!seen.has(m.id)) messages.push({id:m.id,kind:m.kind,author:m.author,text:m.text,createdAt:timestamp(m.createdAt),...(m.automated===true?{automated:true}:{}),
            ...(attachments.length?{attachments}:{})});
          seen.add(m.id);
        }
        return {messages:messages.sort(compareMessages),nextAfter:hot.nextAfter??null,source:'mirror',...(hot.coverage?{coverage:hot.coverage}:{})};
      }
    }
    if (after?.startsWith('mirror:')) throw new Failure(409,'history_cursor','O espelho mudou. Reabra a conversa para atualizar o histórico.');
    let page;
    try {
      if (!(await visibleIds([id])).has(id)) throw missingThread(id);
      await checkMembership(id);
      page = await pageMessages(id, after, limit?Math.min(limit,coldBatch):30);
    } catch (error) {
      if (error.code === 'upstream_not_found') throw missingThread(id);
      throw error;
    }
    const label = actors();
    const messages = [];
    const seen = new Set();
    for (const event of visibleEvents(page, account)) {
      if (seen.has(String(event.id))) continue;
      seen.add(String(event.id));
      const kind = event.type === 'COMMENT' ? 'note' : (event.direction === 'INCOMING' ? 'in' : 'out');
      const sender = event.senders?.[0];
      const author = (await label(sender)) || (kind === 'in' ? 'Contato' : 'Equipe');
      // HubSpot actors L (Customer Agent) and B (bot) identify the public sender.
      const automaticActor = /^[LB]-[A-Za-z0-9_-]+$/.test(sender?.actorId || event.createdBy || '');
      const automated = kind === 'out' && (automaticActor || !isCloserReply({kind,author,text:body(event)}));
      const attachments=fileReferences(event);
      messages.push({ id: String(event.id), createdAt: timestamp(event.createdAt), kind, author,
        text: body(event), ...(attachments.length ? {hasAttachment:true,attachments} : {}),
        ...(automated ? {automated:true} : {}) });
    }
    messages.sort(compareMessages);
    const nextAfter = page.paging?.next?.after == null ? null : String(page.paging.next.after);
    if (page.paging?.next && (!nextAfter || nextAfter.length > 2048 || nextAfter === after)) throw unavailable();
    await markStoredFiles(id,after,messages);
    if (!allowed.has(id) || !(await visibleIds([id])).has(id)) throw missingThread(id);
    if(mirror && scope?.version && nextAfter && messages.length) {
      const key=JSON.stringify([id,nextAfter]);
      attachmentAnchors.delete(key);
      if(attachmentAnchors.size>=1024)attachmentAnchors.delete(attachmentAnchors.keys().next().value);
      attachmentAnchors.set(key,'mirror:'+scope.version+':'+id+':'+messages[0].id);
    }
    return { messages, nextAfter,...(fresh?{source:'hubspot'}:{}),...(mirror?{scheduled:true}:{}) };
  }

  function freshHistory(id,after,limit) {
    const key=JSON.stringify([id,after,limit,membershipRevision]);
    let job=readingPages.get(key);
    if(!job) {
      job={};
      job.read=()=>history(id,after,limit,true).finally(()=>readingPages.delete(key));
      readingPages.set(key,job);
    }
    return share ? share(job,job.read) : (job.promise??=job.read());
  }

  async function reader(req, res, next) {
    if (!req.url.startsWith('/api/hubspot/')) return next();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Vite can add a CORS response header before middleware on some configurations.
    res.removeHeader('Access-Control-Allow-Origin');
    try {
      if (!localRequest(req)) throw new Failure(403, 'local_only', 'Acesso disponível apenas na mesa local.');
      if (req.method !== 'GET') throw new Failure(405, 'method', 'Esta integração permite apenas leitura.');
      const url = new URL(req.url, 'http://localhost');
      const match = /^\/api\/hubspot\/threads\/(\d+)\/messages$/.exec(url.pathname);
      const preview=url.pathname===queuePath+'/previews';
      if (url.pathname !== queuePath && !match && !preview) throw new Failure(404, 'not_found', 'Recurso não encontrado.');
      if (!auth || !/^\d+$/.test(inbox || '') || !/^\d+$/.test(account || '')) {
        throw new Failure(503, 'configuration', 'Configure a credencial, a caixa Cross e a conta de WhatsApp do HubSpot no servidor.');
      }
      let data;
      if (match) {
        const fresh=url.searchParams.get('fresh');
        if (fresh!==null && (fresh!=='1' || url.searchParams.getAll('fresh').length!==1))
          throw new Failure(400,'fresh','A opção de atualização do histórico é inválida.');
        const after = url.searchParams.get('after');
        if (after !== null && (!after || after.length > 2048)) throw new Failure(400, 'cursor', 'Cursor de histórico inválido.');
        const limit=url.searchParams.get('limit');
        if (limit!==null && !/^(?:[1-9]|1\d|20)$/.test(limit)) throw new Failure(400,'limit','Tamanho de página do histórico inválido.');
        const count=limit===null?null:Number(limit);
        data = fresh==='1' ? await freshHistory(match[1],after,count) : await history(match[1],after,count,false);
      } else if(preview) {
        const ids=url.searchParams.get('ids')?.split(',');
        if(!ids?.length || ids.length>10 || !ids.every(id=>/^\d{1,32}$/.test(id))) throw new Failure(400,'ids','Escolha até dez conversas da fila.');
        data={threads:await previewsFor([...new Set(ids)])};
      } else if (url.searchParams.size) {
        data=await listPage(url.searchParams);
      } else {
        if (share) data = await share(queueWork, summaries);
        else {
          listing ??= summaries().finally(() => { listing = undefined; });
          data = await listing;
        }
      }
      res.end(JSON.stringify(data));
    } catch (error) {
      const failure = error instanceof Failure || error instanceof QueueError ? error : unavailable();
      if (failure.code === 'access') {
        membershipRevision++;
        allowed.clear();
        previews.clear();
        pages.clear(); attachmentAnchors.clear(); index=[]; rowsById.clear();
        liveCheckedAt=undefined;
      }
      res.statusCode = failure.status;
      res.end(JSON.stringify({ code: failure.code, error: failure.message, removedThreadId: failure.removedThreadId }));
    }
  }
  reader.restoreQueue = restoreQueue;
  reader.containsThread = id => allowed.has(id);
  reader.fullQueue=()=>({threads:index,updatedAt,unavailablePreviews:index.filter(row=>row.previewUnavailable).length});
  return reader;
}
