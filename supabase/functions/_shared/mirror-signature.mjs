import { createHash, createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';

const events = new Set(['conversation.creation','conversation.propertyChange','conversation.deletion','conversation.privacyDeletion','conversation.newMessage']);
export const sha = data => createHash('sha256').update(data).digest('hex');
export function matches(a,b) {
  const l = Buffer.from(a || ''), r = Buffer.from(b || '');
  return l.length === r.length && timingSafeEqual(l,r);
}
export function verifySignature(req, bytes, cfg, now = Date.now()) {
  const {signatureVersion:v,secret,publicUrl} = cfg;
  if (!secret || !['v1','v2','v3'].includes(v)) return false;
  if (v === 'v3') {
    const ts = req.headers.get('x-hubspot-request-timestamp');
    if (!/^\d{13}$/.test(ts || '') || Math.abs(now - Number(ts)) > 300000) return false;
    const uri = publicUrl.replace(/%(3a|2f|3f|40|21|24|27|28|29|2a|2c|3b)/gi, s => decodeURIComponent(s));
    return matches(createHmac('sha256',secret).update(req.method+uri).update(bytes).update(ts).digest('base64'),req.headers.get('x-hubspot-signature-v3'));
  }
  if (req.headers.get('x-hubspot-signature-version') !== v) return false;
  return matches(createHash('sha256').update(secret + (v==='v2' ? req.method+publicUrl : '')).update(bytes).digest('hex'),req.headers.get('x-hubspot-signature'));
}
export function batch(raw, cfg) {
  const arr = JSON.parse(raw);
  if (!Array.isArray(arr) || !arr.length || arr.length>100) throw Error('batch');
  const rows = [];
  for (const e of arr) {
    if (String(e.appId)!==cfg.app || String(e.portalId)!==cfg.portal) throw Error('installation');
    if (!events.has(e.subscriptionType)) continue;
    const threadId=String(e.objectId), messageId=e.messageId==null ? null : String(e.messageId);
    if (!/^\d{1,32}$/.test(threadId) || !Number.isSafeInteger(e.occurredAt) ||
        (e.subscriptionType==='conversation.newMessage' && !/^[\w.:-]{1,160}$/.test(messageId || ''))) throw Error('event');
    const key=sha(JSON.stringify([cfg.portal,cfg.app,e.subscriptionId,e.eventId,e.subscriptionType,threadId,messageId,e.occurredAt,e.propertyName,e.propertyValue]));
    rows.push({key,type:e.subscriptionType,threadId,messageId,occurredAt:e.occurredAt,eventId:e.eventId,
      subscriptionId:e.subscriptionId,messageType:e.messageType??null,propertyName:e.propertyName??null});
  }
  return rows;
}
export async function receive(req,cfg,write) {
  const startedAt=new Date().toISOString(),auditId=randomUUID();
  if(req.method!=='POST' || new URL(req.url).search) return new Response(null,{status:405});
  if(Number(req.headers.get('content-length'))>1048576) return new Response(null,{status:413});
  const reader=req.body?.getReader(); if(!reader)return new Response(null,{status:400});
  const chunks=[]; let size=0;
  try {
    for (;;) {
      const {value,done}=await reader.read(); if(done)break;
      size+=value.byteLength;
      if(size>1048576){await reader.cancel();return new Response(null,{status:413});}
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes=Buffer.concat(chunks);
  if(!verifySignature(req,bytes,cfg))return new Response(null,{status:401});
  let rows; try { rows=batch(bytes.toString('utf8'),cfg); } catch {return new Response(null,{status:400});}
  try { await write('ingest',{events:rows,auditId,startedAt}); } catch { return new Response(null,{status:503}); }
  return new Response(null,{status:204});
}
