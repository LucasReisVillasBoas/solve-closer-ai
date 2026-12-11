const environmentName = /^[A-Za-z0-9_-]{1,48}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const fields = ['id','traceId','parentId','relatedTraceIds','sharedWorkId','sharedWorkIds','rootOperation','startedAt','finishedAt','durationMs','method','route','provider',
  'operation','direction','status','attempt','outcome','environment','origin','revision','connectionId','transportError','request','response'];
const safe = () => new Error('Configuração ou parâmetros inválidos para a governança da Solve.');
const unavailable = () => new Error('A persistência de governança da Solve está indisponível.');

function days(value, fallback, min, max) {
  const n = value === undefined || value === '' ? fallback : Number(value);
  if (!Number.isInteger(n) || n<min || n>max) throw safe();
  return n;
}
function time(value) {
  if (!Number.isFinite(Date.parse(value))) throw safe();
  return new Date(value).toISOString();
}
function endpoint(env) {
  let url;
  try { url=new URL(env.SOLVE_SUPABASE_URL); } catch { throw safe(); }
  if (url.username || url.password || url.search || url.hash || url.pathname!=='/') throw safe();
  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname) && ['https:','http:'].includes(url.protocol);
  const ref=env.SOLVE_GOVERNANCE_PROJECT_REF?.trim();
  if (!local && !(url.protocol==='https:' && !url.port && /^[a-z0-9]{20}$/.test(ref)
    && url.hostname===ref+'.supabase.co')) throw safe();
  return url;
}
function credentials(key) {
  if (/^sb_secret_[A-Za-z0-9_-]+$/.test(key)) return {apikey:key};
  try {
    if (!key || key.split('.').length!==3 || JSON.parse(Buffer.from(key.split('.')[1],'base64url')).role!=='service_role') throw safe();
  } catch { throw safe(); }
  return {apikey:key,Authorization:'Bearer '+key};
}
function paramsFor(kind,params) {
  const clean = {};
  for (const key of ['id','provider','route','operation','direction','result','environment','connectionId']) {
    const value=params[key];
    if (value===undefined || value===null || value==='') continue;
    if (typeof value!=='string' || value.length>512) throw safe();
    clean[key]=value;
  }
  if (clean.connectionId && clean.connectionId!=='unconfigured' && !uuid.test(clean.connectionId)) throw safe();
  for (const key of ['from','to','cutoff']) if (params[key]) clean[key]=time(params[key]);
  clean.cutoff ??= new Date().toISOString();
  if (['trace','detail'].includes(kind) && !clean.id) throw safe();
  if (params.limit!==undefined) clean.limit=days(params.limit,50,1,100);
  if (params.cursor) {
    try {
      if (typeof params.cursor!=='string' || params.cursor.length>1024 || !/^[A-Za-z0-9_-]+$/.test(params.cursor)) throw safe();
      const key=JSON.parse(Buffer.from(params.cursor,'base64url'));
      if (!Array.isArray(key) || key.length<2 || key.length>3 || typeof key[1]!=='string' || !key[1] || key[1].length>128) throw safe();
      clean.cursorTime=time(key[0]);
      clean.cursorId=key[1];
      if (key.length===3) {
        if (!environmentName.test(key[2])) throw safe();
        clean.cursorEnvironment=key[2];
      }
    } catch { throw safe(); }
  }
  return clean;
}

// Ingress/egress policies sanitize events before they reach the outbox and this adapter.
// Only the writer transport may bypass HTTP instrumentation to avoid capturing its own deliveries.
export function createGovernanceRemote(env,writerFetch=fetch,readerFetch=writerFetch) {
  const enabled=(env.SOLVE_GOVERNANCE_SUPABASE_ENABLED ?? env.SOLVE_SUPABASE_ENABLED)?.trim().toLowerCase();
  if (!enabled || enabled==='false') return null;
  if (enabled!=='true') throw safe();
  const url=endpoint(env);
  const headers={...credentials(env.SOLVE_SUPABASE_SERVICE_ROLE_KEY?.trim()),'Content-Type':'application/json',Accept:'application/json'};
  const org=env.SOLVE_SUPABASE_ORG_ID;
  const environment=env.SOLVE_GOVERNANCE_ENVIRONMENT?.trim() || 'local';
  const readEnvironments=[...new Set([environment,...(env.SOLVE_GOVERNANCE_READ_ENVIRONMENTS||'').split(',').map(s=>s.trim()).filter(Boolean)])];
  if (!uuid.test(org) || !readEnvironments.every(name=>environmentName.test(name))) throw safe();
  const metadataDays=days(env.SOLVE_GOVERNANCE_METADATA_DAYS,30,1,3650);
  const payloadDays=days(env.SOLVE_GOVERNANCE_PAYLOAD_DAYS,Math.min(7,metadataDays),0,metadataDays);
  async function rpc(fetchImpl,name,args) {
    try {
      const response=await fetchImpl(new URL('/rest/v1/rpc/solve_governance_'+name+'_v1',url),{
        method:'POST',headers,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000),
        body:JSON.stringify({...args,p_org:org})
      });
      if (!response.ok) throw unavailable();
      return await response.json();
    } catch { throw unavailable(); }
  }
  return {
    async write(events) {
      if (!Array.isArray(events)) throw safe();
      const clean=events.map(event=>{
        if (!event || event.environment!==environment || ![1,2].includes(event.revision)) throw safe();
        const entry=Object.fromEntries(fields.filter(f=>Object.hasOwn(event,f)).map(f=>[f,event[f]]));
        if (payloadDays===0) { delete entry.request; delete entry.response; }
        return entry;
      });
      // Bounded batches are idempotent if a later batch fails and the outbox retries all of them.
      for (let i=0;i<clean.length;i+=32) {
        const ok=await rpc(writerFetch,'write',{p_environment:environment,p_events:clean.slice(i,i+32),
          p_metadata_days:metadataDays,p_payload_days:payloadDays});
        if (ok!==true) throw unavailable();
      }
    },
    async query(kind,params={}) {
      if (!['list','detail','trace','summary'].includes(kind)) throw safe();
      const p_params=paramsFor(kind,params);
      const data=await rpc(readerFetch,'query',{p_kind:kind,p_environments:readEnvironments,p_params});
      if (kind==='list') {
        if (!Array.isArray(data?.events) || (data.nextKey!=null && !Array.isArray(data.nextKey))) throw unavailable();
        const nextKey=data.nextKey && (readEnvironments.length===1 ? data.nextKey.slice(0,2) : data.nextKey);
        return {events:data.events,nextCursor:nextKey ? Buffer.from(JSON.stringify(nextKey)).toString('base64url') : null,cutoff:time(data.cutoff)};
      }
      return data;
    }
  };
}
