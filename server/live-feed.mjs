import { createHash } from 'node:crypto';
import { localRequest } from './hubspot.mjs';

const kinds=new Set(['incoming','outgoing','note','thread','history','removed','privacy']);
const sameScope=(a,b)=>a?.version===b.version && a.inboxId===b.inboxId && a.channelAccountId===b.channelAccountId;

export function createLiveFeed({mirror,activeScope,wake,authorize,pollMs=1500,reconcileMs=15000}) {
  const clients=new Set(), reads=new Map();
  function batch(scope,cursor) {
    const key=JSON.stringify([scope,cursor]);
    if (!reads.has(key)) reads.set(key,mirror.changes(scope,cursor).finally(()=>reads.delete(key)));
    return reads.get(key);
  }
  async function serve(req,res,next) {
    const path=req.url.split('?')[0];
    if (!['/api/hubspot/live','/api/hubspot/live/meta'].includes(path)) return next();
    const end=(status,content) => {
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(content && JSON.stringify(content));
    };
    if (!localRequest(req)) return end(403,{error:'Acesso restrito à mesa.'});
    if (req.method!=='GET') return end(405,{error:'Use a leitura da mesa.'});
    if (path.endsWith('/meta')) return end(200,{enabled:Boolean(mirror),debounceMs:2000});
    if (!mirror) return end(204);
    let subscription,waiter,dirty=false,authorizedUntil=0,denied=false;
    async function authorized(){
      if(!authorize || Date.now()<authorizedUntil)return;
      try {
        const started=Date.now();
        if(await authorize(req)===false)throw Error();
        authorizedUntil=started+15000;
      }catch{denied=true;throw Error('Acesso revogado');}
    }
    const signal=()=>{dirty=true;waiter?.();};
    const close=()=>{clients.delete(res);subscription?.close();subscription=null;signal();};
    try {
      await authorized();
      const scope=await activeScope(req);
      if (!scope) return end(403,{error:'Caixa indisponível.'});
      const tag=createHash('sha256').update(JSON.stringify(scope)).digest('hex').slice(0,20);
      const last=req.headers['last-event-id'];
      let cursor=typeof last==='string' && last.length<512 && last.startsWith(tag+'.') ? last.slice(tag.length+1) : null;
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff'});
      res.write('retry: 3000\n\n');
      clients.add(res);
      res.once('close',close);
      subscription=wake?.subscribe(scope,signal);
      let nextHeartbeat=0;
      while(clients.has(res) && !res.destroyed) {
        dirty=false;
        const current=await activeScope(req);
        if (!sameScope(current,scope)) {await authorized();res.write('event: reset\ndata: {}\n\n');break;}
        const page=await batch(scope,cursor);
        if(!clients.has(res) || res.destroyed)break;
        const checkedScope=await activeScope(req);
        await authorized();
        if (!sameScope(checkedScope,scope)) {res.write('event: reset\ndata: {}\n\n');break;}
        if (!page || !Array.isArray(page.changes)) throw new Error('feed');
        const nextCursor=String(page.cursor??'');
        if (!nextCursor || /[\r\n]/.test(nextCursor) || nextCursor.length>480) throw new Error('cursor');
        if (page.reset) res.write('event: reset\ndata: {}\n\n');
        for (const change of page.changes) {
          if (!kinds.has(change.kind) || !/^\d+$/.test(change.threadId) || !/^\d+$/.test(String(change.revision))) continue;
          // O cursor avança depois do lote. Uma queda no meio pode repetir um ID.
          res.write('event: change\ndata: '+JSON.stringify({kind:change.kind,threadId:change.threadId,revision:String(change.revision)})+'\n\n');
        }
        if (cursor!==nextCursor || Date.now()>=nextHeartbeat) {
          res.write('id: '+tag+'.'+nextCursor+'\nevent: checkpoint\ndata: {}\n\n');
          nextHeartbeat=Date.now()+15000;
        }
        const advanced=cursor!==nextCursor;
        cursor=nextCursor;
        if (res.writableLength>65536) break;
        // A signal received during the RPC is sticky; drain all changed pages before sleeping.
        if(dirty || (advanced && page.changes.length))continue;
        await new Promise(resolve=>{
          const done=()=>{clearTimeout(timeout);waiter=null;resolve();};
          const interval=subscription?.healthy()?reconcileMs:pollMs;
          const timeout=setTimeout(done,authorize?Math.min(interval,Math.max(1,authorizedUntil-Date.now())):interval);
          timeout.unref?.();waiter=done;
        });
      }
    } catch {
      if (!res.headersSent) return end(denied?403:503,{error:denied?'Acesso indisponível.':'A conexão ao vivo está temporariamente indisponível.'});
      if (!res.destroyed && !denied) {
        try{await authorized();res.write('event: reset\ndata: {}\n\n');}catch{/* A revogação encerra a transmissão. */}
      }
    } finally {close();if (res.headersSent && !res.writableEnded) res.end();}
  }
  serve.close=()=>{for(const res of clients) res.end();clients.clear();wake?.close();};
  return serve;
}
