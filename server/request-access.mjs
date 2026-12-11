// The public HTTP boundary validates an explicitly configured origin once. Internal
// adapters retain the original headers and can recognize that validated request.
const origins = new WeakMap();
const forbiddenSite = req => ['cross-site','same-site'].includes(req.headers['sec-fetch-site']);

export function supabaseAuthDestination(env) {
  const invalid=()=>new Error('Configure um destino autorizado do Supabase Auth.');
  let url;
  try {url=new URL(env.SOLVE_SUPABASE_URL);} catch {throw invalid();}
  if(url.username || url.password || url.search || url.hash || url.pathname!=='/')throw invalid();
  const local=env.SOLVE_RUNTIME==='development' && url.origin==='http://127.0.0.1:54321';
  const hosted=url.protocol==='https:' && /^[a-z0-9]{20}\.supabase\.co$/.test(url.host);
  if(!local && !hosted)throw invalid();
  const refs=[env.SOLVE_GOVERNANCE_PROJECT_REF,env.SOLVE_MIRROR_ENABLED==='true' ? env.SOLVE_MIRROR_PROJECT_REF || 'intxefwzjkhysxoargll' : null].filter(Boolean);
  if(hosted && refs.some(ref=>url.hostname!==ref+'.supabase.co'))throw invalid();
  return url;
}

export function localRequest(req) {
  if (origins.has(req)) return true;
  const host = req.headers.host || '';
  const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
  const localPeer = ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
  return localHost && localPeer && (!req.headers.origin || req.headers.origin==='http://'+host) && !forbiddenSite(req);
}

export function sameOriginRequest(req) {
  return req.headers.origin === (origins.get(req) || 'http://'+req.headers.host);
}

export function inheritRequestAccess(source, target) {
  const origin=origins.get(source);
  if (origin) origins.set(target,origin);
  return target;
}

export function createPublicAccess(origin) {
  const url=new URL(origin);
  if (url.protocol!=='https:' || url.origin!==origin || url.username || url.password) throw new Error('Configure SOLVE_PUBLIC_ORIGIN como uma origem HTTPS.');
  return function publicAccess(req,res,next) {
    const writes=!['GET','HEAD','OPTIONS'].includes(req.method);
    const hosts=(req.rawHeaders || []).filter((_,i)=>i%2===0 && req.rawHeaders[i].toLowerCase()==='host');
    const allowed=req.headers.host===url.host && hosts.length<=1 && !forbiddenSite(req)
      && (!req.headers.origin || req.headers.origin===url.origin) && (!writes || req.headers.origin===url.origin);
    if (!allowed) {
      res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'});
      return res.end(JSON.stringify({code:'origin',error:'Use a origem autorizada da mesa.'}));
    }
    origins.set(req,url.origin);
    next();
  };
}
