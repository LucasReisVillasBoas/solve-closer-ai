import { createHmac, randomBytes, randomUUID } from 'node:crypto';

export class QueueError extends Error {
  constructor(status,code,message) { super(message); this.status=status; this.code=code; }
}
const cursorError=()=>new QueueError(409,'queue_cursor','A página da fila expirou. Atualize a lista.');
const fold=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();

export function queueFilters(params) {
  const limit=params.get('limit') ?? '10', status=params.get('status'), q=fold((params.get('q') ?? '').trim());
  if (!/^(?:[1-9]|10)$/.test(limit) || (status!==null && !['OPEN','CLOSED'].includes(status)) || q.length>200
    || (params.has('fresh') && params.get('fresh')!=='1')
    || [...params.keys()].some(k=>!['limit','q','status','cursor','fresh'].includes(k) || params.getAll(k).length!==1)) {
    throw new QueueError(400,'queue_filters','Confira os filtros e o tamanho da página da fila.');
  }
  return {limit:Number(limit),status,q};
}

// A new connection gets its own registry. Cursors cannot switch filters, sort order or connection.
export function createQueuePages(now=Date.now) {
  const snapshots=new Map();
  const key=randomBytes(32);
  const token=(id,end)=>id+'.'+end+'.'+createHmac('sha256',key).update(id+'.'+end).digest('base64url').slice(0,22);
  function page(snapshot,offset,allowed) {
    const {rows,filters}=snapshot;
    const visible=rows.filter(r=>allowed(r.id));
    // Advance over immutable positions even if a thread transferred out during pagination.
    const threads=[];
    let end=offset;
    for (;end<rows.length && threads.length<filters.limit;end++) {
      const r=rows[end];
      if (allowed(r.id) && (!filters.status || r.status===filters.status)) threads.push(r);
    }
    const hasMore=rows.slice(end).some(r=>allowed(r.id) && (!filters.status || r.status===filters.status));
    return {threads,nextCursor:hasMore?token(snapshot.id,end):null,updatedAt:snapshot.updatedAt,
      total:visible.length,openCount:visible.filter(r=>r.status==='OPEN').length,closedCount:visible.filter(r=>r.status==='CLOSED').length};
  }
  return {
    first(threads,updatedAt,filters,allowed) {
      const rows=threads.filter(r=>!filters.q || fold([r.id,r.name,r.preview].join(' ')).includes(filters.q));
      const snapshot={rows,updatedAt,filters,id:randomUUID(),expires:now()+300000};
      for (const [id,s] of snapshots) if (s.expires<=now()) snapshots.delete(id);
      if(snapshots.size>=64) snapshots.delete(snapshots.keys().next().value);
      snapshots.set(snapshot.id,snapshot);
      return page(snapshot,0,allowed);
    },
    next(cursor,filters,allowed) {
      const m=/^([a-f0-9-]{36})\.([1-9]\d{0,2})\.[A-Za-z0-9_-]{22}$/.exec(cursor);
      const snapshot=m && snapshots.get(m[1]);
      if (!snapshot || token(m[1],m[2])!==cursor || snapshot.expires<=now() || Number(m[2])>=snapshot.rows.length
        || JSON.stringify(filters)!==JSON.stringify(snapshot.filters)) throw cursorError();
      return page(snapshot,Number(m[2]),allowed);
    },
    clear(){snapshots.clear();}
  };
}
