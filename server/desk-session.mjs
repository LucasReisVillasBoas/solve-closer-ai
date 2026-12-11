import {createHash,randomBytes} from 'node:crypto';
import {authorizeDesk} from './copilot-api.mjs';
import {createGovernanceAccess} from './governance-access.mjs';
import {localRequest} from './hubspot.mjs';
import {inheritRequestAccess,sameOriginRequest,supabaseAuthDestination} from './request-access.mjs';

const path='/api/session',cookieName='solve_desk_sid';
const maxAge=30*60;
const hash=value=>createHash('sha256').update(value).digest('hex');
const failure=(status,message)=>Object.assign(new Error(message),{status});
const invalid=()=>failure(400,'Confira o e-mail e a senha.');
const cookie=(id,seconds,publicScope=false)=>cookieName+'='+id+'; Path='+(publicScope?'/':'/api')+'; HttpOnly; SameSite=Strict; Secure; Max-Age='+seconds;

function cookieKey(req){
  const found=(req.headers.cookie||'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(cookieName+'='));
  if(found.length!==1)return null;
  const id=found[0].slice(cookieName.length+1);
  return /^[a-zA-Z0-9_-]{43}$/.test(id)?hash(id):null;
}
async function credentials(req){
  if(req.headers['content-type']?.split(';')[0].trim()!=='application/json')throw failure(415,'Envie o formulário da mesa.');
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>8192)throw failure(413,'Formulário muito grande.');chunks.push(chunk);}
  let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw invalid();}
  if(!value || typeof value!=='object' || Object.keys(value).some(k=>!['email','password'].includes(k)) ||
    typeof value.email!=='string' || value.email.length>320 || !/^[^\s@]+@[^\s@]+$/.test(value.email.trim()) ||
    typeof value.password!=='string' || !value.password || value.password.length>2048)throw invalid();
  return {email:value.email.trim(),password:value.password};
}
function destination(env){
  const bad=()=>failure(503,'Confira a configuração de identidade no servidor.');
  let url; try{url=supabaseAuthDestination(env);}catch{throw bad();}
  if(!env.SOLVE_SUPABASE_ORG_ID || !env.SOLVE_SUPABASE_SERVICE_ROLE_KEY)throw bad();
  return url;
}

export function createDeskSession({env,transport}) {
  const sessions=new Map();
  const mode=env.SOLVE_GOVERNANCE_AUTH || 'local';
  function current(key,host) {
    const session=sessions.get(key);
    if(session && session.expires<=Date.now()){sessions.delete(key);return null;}
    return session?.host===host?session:null;
  }
  async function access(req,bearer) {
    const probe=inheritRequestAccess(req,{url:path,method:'GET',headers:{...req.headers,authorization:bearer},socket:req.socket});
    try{const grant=await authorizeDesk(probe,env,transport);return {access:'desk',admin:grant.admin===true};}
    catch(e){
      if(e.status!==403 || e.code!=='access')throw e;
      await createGovernanceAccess(env,transport)(probe,'summary');
      return {access:'audit',admin:false};
    }
  }
  async function handler(req,res,next){
    const route=req.url.split('?')[0],sessionRoute=route===path||route.startsWith(path+'/');
    const privatePlaybook=env.SOLVE_RUNTIME==='production' && Boolean(env.SOLVE_PLAYBOOK_PATH) && route==='/playbook-operacional.html';
    if(!sessionRoute && !privatePlaybook && !/^\/api\/(?:admin\/people(?:\/|$)|hubspot\/|config\/hubspot(?:\/|$)|copilot\/|governance\/)/.test(route))return next();
    const reply=(status,data)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(data));
    };
    try {
      if(!localRequest(req))throw failure(403,'Use a mesa da estação local.');
      if(mode==='local'){
        if(!sessionRoute)return next();
        if(req.method==='GET'&&route===path)return reply(200,{mode:'local',authenticated:false});
        throw failure(405,'O login de usuário está desabilitado nesta estação.');
      }
      if(mode!=='supabase')throw failure(503,'Modo de identidade indisponível.');
      if(route===path+'/activate')return next();
      const host=req.headers.host,key=cookieKey(req),stored=current(key,host);
      if(!sessionRoute) {
        if(req.headers.authorization===undefined && stored){
          if(stored.access==='audit' && !(route.startsWith('/api/governance/') && req.method==='GET'))throw failure(403,'Acesso restrito à consulta de governança.');
          // Re-read on every check, including a long-lived SSE after logout or expiry.
          Object.defineProperty(req.headers,'authorization',{configurable:true,enumerable:false,
            get(){const active=current(key,host);return active?'Bearer '+active.token:undefined;}});
        }
        return next();
      }
      const auth=destination(env),publicState=(session)=>({mode:'supabase',authenticated:Boolean(session),
        ...(session?{access:session.access,admin:session.admin===true,expiresAt:new Date(session.expires).toISOString()}:{})});
      if(req.method==='GET' && route===path) {
        if(stored){
          try {Object.assign(stored,await access(req,'Bearer '+stored.token));}
          catch(e){if(![401,403].includes(e.status))throw e;sessions.delete(key);}
        }
        return reply(200,publicState(current(key,host)));
      }
      if(!sameOriginRequest(req))throw failure(403,'Reabra a sessão pela mesa autorizada.');
      if(req.method==='DELETE' && route===path){
        sessions.delete(key);res.setHeader('Set-Cookie',cookie('',0,env.SOLVE_RUNTIME==='production'));
        if(stored) {
          try {const result=await transport(new URL('/auth/v1/logout?scope=local',auth),{method:'POST',redirect:'error',cache:'no-store',
            headers:{apikey:env.SOLVE_SUPABASE_SERVICE_ROLE_KEY,authorization:'Bearer '+stored.token},signal:AbortSignal.timeout(6000)});
            await result.body?.cancel();}catch{/* The station session is already revoked. */}
        }
        return reply(200,publicState(null));
      }
      if(req.method!=='POST' || route!==path+'/login')throw failure(405,'Operação de sessão indisponível.');
      const input=await credentials(req);
      const response=await transport(new URL('/auth/v1/token?grant_type=password',auth),{method:'POST',redirect:'error',cache:'no-store',
        headers:{apikey:env.SOLVE_SUPABASE_SERVICE_ROLE_KEY,'Content-Type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(8000)});
      if(!response.ok){await response.body?.cancel();
        if(response.status===429)throw failure(429,'Aguarde antes de tentar entrar novamente.');
        if(response.status>=500)throw failure(503,'O serviço de identidade está indisponível.');
        throw failure(401,'Não foi possível entrar com essas credenciais.');
      }
      const data=await response.json(),token=data?.access_token;
      const seconds=Math.floor(Math.min(maxAge,Number(data?.expires_in),
        data?.expires_at===undefined?Infinity:Number(data.expires_at)-Date.now()/1000));
      if(typeof token!=='string' || !/^[A-Za-z0-9._-]{1,8192}$/.test(token) || !Number.isFinite(seconds) || seconds<=0)throw failure(503,'Resposta de identidade inválida.');
      const grant=await access(req,'Bearer '+token),id=randomBytes(32).toString('base64url');
      const session={token,host,...grant,expires:Date.now()+seconds*1000};
      for(const [k,s] of sessions)if(s.expires<=Date.now())sessions.delete(k);
      sessions.delete(key);sessions.set(hash(id),session);
      res.setHeader('Set-Cookie',cookie(id,seconds,env.SOLVE_RUNTIME==='production'));
      return reply(200,publicState(session));
    }catch(e){
      const status=[400,401,403,405,413,415,429,503].includes(e?.status)?e.status:503;
      const message={400:'Confira o e-mail e a senha.',401:'Não foi possível entrar com essas credenciais.',
        403:'Sua sessão não tem acesso a esta operação.',405:'Operação de sessão indisponível.',413:'Formulário muito grande.',
        415:'Envie o formulário da mesa.',429:'Aguarde antes de tentar entrar novamente.',503:'O serviço de identidade está indisponível.'}[status];
      return reply(status,{error:message});
    }
  }
  handler.close=()=>sessions.clear();
  return handler;
}
