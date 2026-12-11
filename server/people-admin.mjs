import {createHash,randomBytes} from 'node:crypto';
import {localRequest,sameOriginRequest,supabaseAuthDestination} from './request-access.mjs';
import {mesaServiceHeaders} from './supabase-store.mjs';

const root='/api/admin/people';
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const editable=new Set(['closer','supervisor']);
const fail=(status,code,message)=>Object.assign(new Error(message),{status,code});
const unavailable=()=>fail(503,'identity_unavailable','Não foi possível concluir. Tente novamente.');
const forbidden=()=>fail(403,'access','Sua sessão não permite administrar pessoas.');
const input=()=>fail(400,'input','Confira os campos informados.');

async function json(req,allowed) {
  if(req.headers['content-type']?.split(';')[0].trim()!=='application/json')throw fail(415,'content_type','Envie o formulário da plataforma.');
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>8192)throw fail(413,'size','Formulário muito grande.');chunks.push(chunk);}
  let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw input();}
  if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(key=>!allowed.includes(key)))throw input();
  return value;
}
function own(user,env){return typeof user?.id==='string' && uuid.test(user.id) && user.app_metadata?.solve_org_id===env.SOLVE_SUPABASE_ORG_ID;}
function allowed(user,env){return own(user,env) && editable.has(user.app_metadata.solve_desk_role) &&
  Array.isArray(user.app_metadata.solve_connections) && user.app_metadata.solve_connections.includes(env.SOLVE_SUPABASE_CONNECTION_ID);}
function person(user){
  const metadata=user.app_metadata;
  return {id:user.id,email:user.email,name:typeof metadata.solve_display_name==='string'?metadata.solve_display_name:user.email,
    role:metadata.solve_desk_role,status:metadata.solve_disabled===true?'blocked':metadata.solve_invite_pending===true?'invited':'active',
    createdAt:user.created_at || null};
}

// The shared governed transport is mandatory. Credentials and invitation payloads
// are classified as protected by the capture policy before any durable write.
export function createPeopleAdmin({env,transport}) {
  const pending=new Map(),inflight=new Map();
  let mutation=Promise.resolve();
  const serial=work=>{const next=mutation.then(work);mutation=next.catch(()=>{});return next;};
  function destination(){
    if(env.SOLVE_GOVERNANCE_AUTH!=='supabase' || !uuid.test(env.SOLVE_SUPABASE_ORG_ID || '') ||
      !uuid.test(env.SOLVE_SUPABASE_CONNECTION_ID || '') || !env.SOLVE_SUPABASE_SERVICE_ROLE_KEY)throw unavailable();
    try{return supabaseAuthDestination(env);}catch{throw unavailable();}
  }
  async function call(path,method='GET',body,bearer) {
    let response;
    try{response=await transport(new URL(path,destination()),{method,redirect:'error',cache:'no-store',
      headers:{...mesaServiceHeaders(env.SOLVE_SUPABASE_SERVICE_ROLE_KEY),...(bearer?{Authorization:'Bearer '+bearer}:{})},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(12000)});}catch{throw unavailable();}
    if(!response.ok){await response.body?.cancel();
      if(response.status===429)throw fail(429,'rate_limit','Aguarde antes de tentar novamente.');
      if(path==='/auth/v1/user' && [401,403].includes(response.status))throw fail(401,'authentication','Entre novamente para continuar.');
      if([400,401,403,404,422].includes(response.status))throw fail(path==='/auth/v1/verify'?400:409,'identity_rejected',path==='/auth/v1/verify'?'Convite inválido ou expirado. Peça um novo link ao administrador.':'Não foi possível concluir este cadastro. Atualize a lista e confira os dados.');
      throw unavailable();}
    if(response.status===204){await response.body?.cancel();return null;}
    try{return await response.json();}catch{throw unavailable();}
  }
  async function authorize(req) {
    const bearer=req.headers.authorization;
    if(typeof bearer!=='string' || !/^Bearer [A-Za-z0-9._-]{1,8192}$/.test(bearer))throw fail(401,'authentication','Entre para administrar pessoas.');
    const user=await call('/auth/v1/user','GET',undefined,bearer.slice(7));
    if(!own(user,env) || user.app_metadata.solve_desk_role!=='admin' || user.app_metadata.solve_disabled===true || user.app_metadata.solve_invite_pending===true)throw forbidden();
    return user;
  }
  async function users() {
    const result=[];
    for(let page=1;page<=1000;page++){
      const data=await call('/auth/v1/admin/users?page='+page+'&per_page=100');
      if(!Array.isArray(data?.users))throw unavailable();
      result.push(...data.users);
      if(data.users.length<100)return result;
    }
    throw unavailable();
  }
  async function getUser(id){const data=await call('/auth/v1/admin/users/'+id);return data?.user || data;}
  async function invite(user,req) {
    for(const [key,item] of pending)if(item.userId===user.id)pending.delete(key);
    const type=user.email_confirmed_at?'recovery':'invite';
    const result=await call('/auth/v1/admin/generate_link','POST',{type,email:user.email});
    const returned=result?.user || result,hash=result?.hashed_token;
    if(returned.id!==user.id || returned.email?.toLowerCase()!==user.email.toLowerCase() || !/^[A-Za-z0-9_-]{20,256}$/.test(hash || '') ||
      (result.verification_type!==undefined && result.verification_type!==type))throw unavailable();
    const origin=env.SOLVE_RUNTIME==='production'?env.SOLVE_PUBLIC_ORIGIN:req.headers.origin;
    const url=new URL(origin);if(url.origin!==origin)throw unavailable();
    return {person:person(user),inviteUrl:url.origin+'/#ativar?token_hash='+encodeURIComponent(hash)+'&type='+type};
  }
  async function create(value,actor,req) {
    if(typeof value.name!=='string' || !value.name.trim() || value.name.trim().length>120 || /[\u0000-\u001f]/.test(value.name) ||
      typeof value.email!=='string' || value.email.length>320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email.trim()) || !editable.has(value.role))throw input();
    const email=value.email.trim().toLowerCase();
    if((await users()).some(user=>user.email?.toLowerCase()===email))throw fail(409,'existing','Este e-mail já está cadastrado. Confira a lista de pessoas.');
    // Create with authoritative app_metadata before issuing any usable invite.
    // Auth enforces email uniqueness, including concurrent requests elsewhere.
    const metadata={solve_org_id:env.SOLVE_SUPABASE_ORG_ID,solve_connections:[env.SOLVE_SUPABASE_CONNECTION_ID],
      solve_desk_role:value.role,solve_governance_role:value.role==='supervisor'?'summary':'none',
      solve_display_name:value.name.trim(),solve_disabled:false,solve_invite_pending:true,solve_invited_by:actor.id};
    const created=await call('/auth/v1/admin/users','POST',{email,email_confirm:false,password:randomBytes(48).toString('base64url'),app_metadata:metadata});
    const user=created?.user || created;
    if(!allowed(user,env) || user.email?.toLowerCase()!==email || user.app_metadata.solve_invite_pending!==true)throw unavailable();
    return invite(user,req);
  }
  async function activate(value) {
    const type=value.type ?? 'invite';
    if(typeof value.tokenHash!=='string' || !/^[A-Za-z0-9_-]{20,256}$/.test(value.tokenHash) ||
      !['invite','recovery'].includes(type) || typeof value.password!=='string' || value.password.length<12 || value.password.length>1024 || !value.password.trim())throw input();
    const key=createHash('sha256').update(type+':'+value.tokenHash).digest('hex');
    if(inflight.has(key))throw fail(409,'activation_running','A ativação está em andamento. Aguarde.');
    const operation=serial(async()=>{
      for(const [id,item] of pending)if(item.expires<=Date.now())pending.delete(id);
      let verified=pending.get(key);
      if(!verified){
        const response=await call('/auth/v1/verify','POST',{type,token_hash:value.tokenHash});
        if(typeof response?.access_token!=='string' || !/^[A-Za-z0-9._-]{1,8192}$/.test(response.access_token) || !allowed(response.user,env))throw fail(400,'invalid_invite','Convite inválido para esta plataforma.');
        verified={userId:response.user.id,token:response.access_token,expires:Date.now()+5*60*1000};
        if(pending.size>=128)throw unavailable();
        pending.set(key,verified);
      }
      const user=await getUser(verified.userId);
      if(!allowed(user,env) || user.app_metadata.solve_disabled===true || user.app_metadata.solve_invite_pending!==true) {
        pending.delete(key);throw fail(400,'invalid_invite','Convite indisponível. Peça um novo link ao administrador.');
      }
      // Same Auth update sets the password and completes the invitation.
      await call('/auth/v1/admin/users/'+user.id,'PUT',{password:value.password,app_metadata:{...user.app_metadata,solve_invite_pending:false}});
      pending.delete(key);
      try{await call('/auth/v1/logout?scope=local','POST',undefined,verified.token);}catch{/* Never disclose the short-lived verification session. */}
      return {activated:true};
    });
    inflight.set(key,operation);
    try{return await operation;}finally{inflight.delete(key);}
  }
  return async function people(req,res,next){
    const path=req.url.split('?')[0],activation=path==='/api/session/activate';
    if(!activation && path!==root && !path.startsWith(root+'/'))return next();
    const reply=(status,data)=>res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}).end(JSON.stringify(data));
    try{
      if(!localRequest(req) || (!['GET','HEAD'].includes(req.method) && !sameOriginRequest(req)))throw forbidden();
      destination();
      if(activation){if(req.method!=='POST')throw fail(405,'method','Operação indisponível.');return reply(200,await activate(await json(req,['tokenHash','password','type'])));}
      const actor=await authorize(req);
      if(path===root && req.method==='GET')return reply(200,{people:(await users()).filter(user=>own(user,env) && ['admin',...editable].includes(user.app_metadata.solve_desk_role)).map(person),canManage:true});
      if(path===root && req.method==='POST')return reply(201,await serial(()=>createPending()));
      async function createPending(){return create(await json(req,['name','email','role']),actor,req);}
      const match=/^\/api\/admin\/people\/([0-9a-f-]{36})(\/invite)?$/i.exec(path);
      if(!match || !uuid.test(match[1]))throw fail(404,'not_found','Pessoa não encontrada.');
      const [,id,resend]=match;
      if((resend && req.method!=='POST') || (!resend && req.method!=='PATCH'))throw fail(405,'method','Operação indisponível.');
      const value=await json(req,resend?[]:['blocked']);
      return reply(200,await serial(async()=>{
        const user=await getUser(id);
        if(!allowed(user,env) || user.id===actor.id)throw forbidden();
        if(resend){if(user.app_metadata.solve_invite_pending!==true || user.app_metadata.solve_disabled===true)throw fail(409,'invite_unavailable','Somente convites pendentes podem receber um novo link.');return invite(user,req);}
        if(typeof value.blocked!=='boolean')throw input();
        const result=await call('/auth/v1/admin/users/'+id,'PUT',{app_metadata:{...user.app_metadata,solve_disabled:value.blocked}});
        return {person:person(result?.user || result)};
      }));
    }catch(error){const status=[400,401,403,404,405,409,413,415,429,503].includes(error?.status)?error.status:503;return reply(status,{code:status===503?'identity_unavailable':error.code,error:status===503?'Não foi possível concluir. Tente novamente.':error.message});}
  };
}
