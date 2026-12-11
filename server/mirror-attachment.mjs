import { localRequest } from './hubspot.mjs';
import { mesaRpcEndpoint, mesaServiceHeaders } from './supabase-store.mjs';

export function createAttachmentReader({env,mirror,activeScope,transport}) {
  return async(req,res,next)=>{
    const match=/^\/api\/hubspot\/threads\/(\d{1,32})\/messages\/([a-z\d_-]{1,160})\/attachments\/(\d{1,32})$/i.exec(req.url);
    if (!match) return next();
    const reject=status=>res.writeHead(status,{'Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8'}).end('Anexo indisponível.');
    if (!localRequest(req)) return reject(403);
    if (!mirror || req.method!=='GET') return reject(!mirror?404:405);
    try {
      const scope=await activeScope(req);
      const [,threadId,messageId,fileId]=match;
      const endpoint=mesaRpcEndpoint(env.SOLVE_SUPABASE_URL);
      const headers=mesaServiceHeaders(env.SOLVE_SUPABASE_SERVICE_ROLE_KEY);
      async function post(url,data) {
        const r=await transport(url,{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(10000),body:JSON.stringify(data)});
        if (!r.ok) throw Object.assign(new Error(),{status:r.status===403?403:503});
        return r.json();
      }
      const item=await mirror.attachment(scope,threadId,messageId,fileId);
      const path=item?.status==='stored' && item.object;
      if (typeof path!=='string' || !path.startsWith(scope.version+'/') || !/^[a-f\d-]{36}\/[a-f\d]{64}$/.test(path)) return reject(404);
      const resource='/object/sign/solve-mirror-private/'+path;
      const {signedURL}=await post(new URL('/storage/v1'+resource,endpoint),{expiresIn:30});
      if (typeof signedURL!=='string') return reject(503);
      const signed=new URL(signedURL,endpoint);
      if (signed.origin!==endpoint.origin || signed.pathname!==resource || !signed.searchParams.get('token') || signed.hash) return reject(503);
      if ((await activeScope(req)).version!==scope.version ||
          (await mirror.attachment(scope,threadId,messageId,fileId))?.object!==path) return reject(403);
      signed.pathname='/storage/v1'+resource;
      signed.searchParams.set('download','');
      res.writeHead(302,{'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Location':signed.href}).end();
    } catch (error) {return reject(error.status===403?403:503);}
  };
}
