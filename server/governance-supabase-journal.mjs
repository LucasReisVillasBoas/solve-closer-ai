const day = 86_400_000;
const unavailable = () => Object.assign(new Error('A persistência de governança no Supabase está indisponível.'), {status:503});

function integer(value, fallback, minimum, maximum) {
  const number = value === undefined || value === '' ? fallback : Number(value);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) throw new Error('Parâmetro de governança inválido.');
  return number;
}

// Only acknowledged events are durable. This bounded buffer is transient and is never
// a second database or a fallback for querying the audit history.
export function openSupabaseJournal(env, remote, {now=Date.now, retryIntervalMs=5000}={}) {
  if (typeof remote?.write !== 'function' || typeof remote?.query !== 'function') {
    throw new Error('SOLVE_STORAGE=supabase exige a persistência remota de governança.');
  }
  const maximum = integer(env.SOLVE_GOVERNANCE_QUEUE_LIMIT,10000,1,1000000);
  const byteLimit = integer(env.SOLVE_GOVERNANCE_QUEUE_BYTES,16*1024*1024,1024,256*1024*1024);
  const metadataDays = integer(env.SOLVE_GOVERNANCE_METADATA_DAYS,30,1,3650);
  const payloadDays = integer(env.SOLVE_GOVERNANCE_PAYLOAD_DAYS,Math.min(7,metadataDays),0,metadataDays);
  const pending = new Map();
  let bytes=0, flushing, closing, closed=false, offline=false, capacityExceeded=false;
  let lastConfirmedAt=null, lastWriteFailureAt=null, lastExpiredAt=null, expiredPending=0, droppedEvents=0;
  let nextDeliveryAt=0, deliveryDelay=5000, unconfirmedAtShutdown=0;
  const expired = {bodyState:'expired',body:null,headers:{},query:{},bytes:null};
  const timestamp = () => new Date(now()).toISOString();

  function discard(id) {
    bytes-=pending.get(id).bytes;
    pending.delete(id);
  }
  function sweep() {
    for (const [id,item] of pending) {
      if (Date.parse(item.event.startedAt) <= now()-metadataDays*day) {
        discard(id);
        expiredPending++;
        lastExpiredAt=timestamp();
      }
    }
  }
  function markWriteFailure() {lastWriteFailureAt=timestamp();}
  function clean(event) {
    const copy=structuredClone(event);
    if (payloadDays===0 || Date.parse(copy.startedAt)<=now()-payloadDays*day) {
      copy.request={...expired};
      copy.response={...expired};
    }
    return copy;
  }
  async function drain() {
    for (;;) {
      sweep();
      const batch=[...pending.values()].filter(item=>item.dirty).slice(0,25);
      if (!batch.length) return true;
      const events=batch.map(item=>clean(item.event));
      try {await remote.write(events);}
      catch {
        offline=true;
        markWriteFailure();
        nextDeliveryAt=now()+deliveryDelay;
        deliveryDelay=Math.min(60000,deliveryDelay*2);
        return false;
      }
      for (const item of batch) {
        const current=pending.get(item.event.id);
        // An initial revision may have finished while its write was in progress.
        if (current!==item) continue;
        if (item.event.revision===2) discard(item.event.id);
        else item.dirty=false;
      }
      lastConfirmedAt=timestamp();
      offline=false;
      capacityExceeded=false;
      nextDeliveryAt=0;
      deliveryDelay=5000;
    }
  }
  function flush(respectRetryTime=false) {
    if (closed) return Promise.resolve(false);
    if (respectRetryTime && now()<nextDeliveryAt) return Promise.resolve(false);
    flushing ??= drain().finally(()=>{flushing=undefined;});
    return flushing;
  }
  async function record(event) {
    if (closing || closed) throw new Error('Gravador encerrado.');
    sweep();
    if (!event || typeof event.id!=='string' || ![1,2].includes(event.revision) || !Number.isFinite(Date.parse(event.startedAt))) {
      throw new Error('Evento de auditoria inválido.');
    }
    const previous=pending.get(event.id);
    if (previous && previous.event.revision>=event.revision) {
      if (previous.dirty && !await flush(true)) throw unavailable();
      return;
    }
    const copy=clean(event), size=Buffer.byteLength(JSON.stringify(copy));
    if ((!previous && pending.size>=maximum) || bytes-(previous?.bytes??0)+size>byteLimit) {
      capacityExceeded=true;
      droppedEvents++;
      markWriteFailure();
      throw new Error('Buffer de auditoria cheio.');
    }
    if (Date.parse(copy.startedAt)<=now()-metadataDays*day) throw new Error('Evento fora da retenção da auditoria.');
    if (previous) discard(event.id);
    pending.set(event.id,{event:copy,bytes:size,dirty:true});
    bytes+=size;
    // The caller awaits this before dispatching an integration or an API action.
    if (!await flush(true)) throw unavailable();
  }
  function health() {
    const waiting=[...pending.values()].filter(item=>item.dirty);
    return {pending:waiting.length,oldestPendingAt:waiting.map(item=>item.event.startedAt).sort()[0]??null,
      lastConfirmedAt,degraded:Boolean(offline||capacityExceeded||expiredPending||droppedEvents||unconfirmedAtShutdown),
      capacityExceeded,lastWriteFailureAt,expiredPending,lastExpiredAt,storage:'supabase',
      bufferDurable:false,bufferBytes:bytes,droppedEvents,unconfirmedAtShutdown};
  }
  const timer=setInterval(()=>{void flush(true).catch(()=>{offline=true;markWriteFailure();});},retryIntervalMs);
  timer.unref?.();
  return {record,flush,sweep,health,markWriteFailure,
    async query(kind,params) {
      if (!await flush(true)) throw unavailable();
      try {
        const result=await remote.query(kind,params);
        offline=false;
        return result;
      }
      catch {offline=true;markWriteFailure();throw unavailable();}
    },
    close() {
      if (closing) return closing;
      clearInterval(timer);
      closing=(async()=>{
        // Graceful shutdown can finalize starts that have no known response.
        for (const [id,item] of pending) if (item.event.revision===1) {
          const event={...item.event,revision:2,outcome:'unknown',transportError:'process_ended'};
          const size=Buffer.byteLength(JSON.stringify(event));
          bytes+=size-item.bytes;
          pending.set(id,{event,bytes:size,dirty:true});
        }
        try {await flush();}
        finally {
          unconfirmedAtShutdown=[...pending.values()].filter(item=>item.dirty).length;
          closed=true;
          pending.clear();
          bytes=0;
        }
      })();
      return closing;
    }
  };
}
