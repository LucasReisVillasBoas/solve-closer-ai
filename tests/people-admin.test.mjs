import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {createServer} from 'node:http';
import {createPeopleAdmin} from '../server/people-admin.mjs';
import {createDeskSession} from '../server/desk-session.mjs';
import {authorizeDesk} from '../server/copilot-api.mjs';
import {createGovernanceAccess} from '../server/governance-access.mjs';
import {createGovernance} from '../server/governance.mjs';

const org='11111111-1111-4111-8111-111111111111',connection='22222222-2222-4222-8222-222222222222';
const adminId='33333333-3333-4333-8333-333333333333',newId='44444444-4444-4444-8444-444444444444';
const otherId='55555555-5555-4555-8555-555555555555';
const env={SOLVE_SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SOLVE_SUPABASE_ORG_ID:org,
  SOLVE_SUPABASE_CONNECTION_ID:connection,SOLVE_GOVERNANCE_AUTH:'supabase',SOLVE_MIRROR_ENABLED:'true',
  SOLVE_MIRROR_PROJECT_REF:'abcdefghijklmnopqrst',SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_secret_ficticio'};
const tokenHash='CONVITE_HASH_FICTICIO_1234567890',password='Senha-ficticia-123456';
const input={name:'Pessoa fictícia',email:'nova@invalid.example',role:'closer'};
const meta=(role='admin')=>({solve_org_id:org,solve_desk_role:role,solve_connections:[connection],solve_governance_role:role==='admin'?'admin':'summary'});
function fixture(custom={}) {
  const state={actor:{id:adminId,email:'admin@invalid.example',app_metadata:meta()},users:[],verified:false,failPassword:false,verifyOther:false};
  state.users=[state.actor,{id:otherId,email:'outra@invalid.example',app_metadata:{...meta('closer'),solve_org_id:'66666666-6666-4666-8666-666666666666'}}];
  const calls=[];
  async function transport(raw,options={}) {
    const url=new URL(raw),body=options.body?JSON.parse(options.body):null;
    calls.push({path:url.pathname,method:options.method||'GET',body});
    assert.equal(url.origin,env.SOLVE_SUPABASE_URL);assert.equal(options.redirect,'error');
    if(url.pathname.startsWith('/auth/v1/admin/'))assert.equal(options.headers.Authorization,undefined,'sb_secret uses apikey; never masquerades as user JWT');
    if(url.pathname==='/auth/v1/user')return Response.json(state.actor);
    if(url.pathname==='/auth/v1/token')return Response.json({access_token:'ADMIN_FICTICIO',expires_in:3600});
    if(url.pathname==='/auth/v1/admin/users' && (!options.method || options.method==='GET'))return Response.json({users:state.users});
    if(url.pathname==='/auth/v1/admin/users' && options.method==='POST'){
      assert.equal(body.email_confirm,false);assert.equal(body.app_metadata.solve_invite_pending,true);
      assert.ok(body.password.length>=48);assert.notEqual(body.password,password);
      const person={id:newId,email:body.email,app_metadata:body.app_metadata,created_at:'2026-12-11T12:00:00Z'};
      state.users.push(person);return Response.json(person);
    }
    if(url.pathname==='/auth/v1/admin/generate_link'){
      const user=state.users.find(user=>user.email===body.email);
      assert.equal(body.type,user.email_confirmed_at?'recovery':'invite');
      state.verified=false;
      return Response.json({...user,hashed_token:tokenHash,verification_type:body.type,action_link:'https://EXTERNO.invalid/?token=SEGREDO',email_otp:'000000'});
    }
    if(url.pathname==='/auth/v1/verify'){
      assert.ok(['invite','recovery'].includes(body.type));assert.equal(body.token_hash,tokenHash);
      if(state.rejectVerification)return Response.json({error:'expired'},{status:403});
      if(state.verified)return Response.json({error:'SEGREDO'},{status:403});state.verified=true;
      const user=state.users.find(user=>user.id===(state.verifyOther?otherId:newId));user.email_confirmed_at='2026-12-11T13:00:00Z';
      return Response.json({access_token:'VERIFY_TOKEN_FICTICIO',refresh_token:'REFRESH_FICTICIO',user});
    }
    if(url.pathname==='/auth/v1/logout')return new Response(null,{status:204});
    const match=/^\/auth\/v1\/admin\/users\/([^/]+)$/.exec(url.pathname);
    if(match){
      const user=state.users.find(user=>user.id===match[1]);if(!user)return Response.json({error:'notfound'},{status:404});
      if(options.method==='PUT'){
        if(body.password && state.beforePassword)await state.beforePassword();
        if(body.password && state.failPassword)return Response.json({error:'SEGREDO'},{status:503});
        user.app_metadata={...user.app_metadata,...body.app_metadata};if(body.password)user.hasPassword=true;
      }
      return Response.json(user);
    }
    throw new Error('Unexpected fixture operation');
  }
  const handler=createPeopleAdmin({env:{...env,...custom},transport});
  return {state,calls,handler,transport};
}
async function call(handler,path='/api/admin/people',method='GET',body,headers={}){
  const req=Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]);
  Object.assign(req,{url:path,method,headers:{host:'127.0.0.1:4175',origin:'http://127.0.0.1:4175','content-type':'application/json',authorization:'Bearer ADMIN_FICTICIO',...headers},socket:{remoteAddress:'127.0.0.1'}});
  const res={headers:{},setHeader(key,value){this.headers[key]=value;},writeHead(status,headers){this.status=status;Object.assign(this.headers,headers);return this;},end(text){this.data=JSON.parse(text);return this;}};
  await handler(req,res,()=>{res.passed=true;});return {req,res};
}
const create=handler=>call(handler,'/api/admin/people','POST',input);
const activate=handler=>call(handler,'/api/session/activate','POST',{tokenHash,password});

test('admin lista somente a organização e cria convite sem SMTP, senha compartilhada ou elevação de perfil',async()=>{
  const {handler,state,calls}=fixture();
  const initial=await call(handler);assert.equal(initial.res.status,200);assert.equal(initial.res.data.people.length,1);
  assert.equal(initial.res.data.people[0].id,adminId);assert.equal(initial.res.headers['Cache-Control'],'no-store');
  const {res}=await create(handler);assert.equal(res.status,201);assert.equal(res.data.person.status,'invited');
  const url=new URL(res.data.inviteUrl);assert.equal(url.origin,'http://127.0.0.1:4175');assert.equal(url.search,'');assert.equal(url.hash,'#ativar?token_hash='+tokenHash+'&type=invite');
  assert.doesNotMatch(JSON.stringify(res.data),/EXTERNO|email_otp|action_link|sb_secret|VERIFY_TOKEN/);
  assert.equal(state.users.find(user=>user.id===newId).app_metadata.solve_governance_role,'none');
  assert.equal((await create(handler)).res.status,409);assert.equal(state.users.length,3);
  assert.equal(calls.filter(c=>c.path==='/auth/v1/admin/generate_link').length,1);
  assert.equal((await call(handler,'/api/admin/people','POST',{...input,email:'admin@invalid.example',role:'admin'})).res.status,400);
});

test('nega administração a closer, supervisor, bloqueado, convite pendente e organização externa',async()=>{
  for(const change of [{solve_desk_role:'closer'},{solve_desk_role:'supervisor'},{solve_disabled:true},{solve_invite_pending:true},{solve_org_id:'outro'}]){
    const {handler,state,calls}=fixture();Object.assign(state.actor.app_metadata,change);
    const {res}=await call(handler);assert.equal(res.status,403);assert.equal(calls.length,1);
  }
  const {handler,calls}=fixture();assert.equal((await call(handler,undefined,undefined,undefined,{authorization:undefined})).res.status,401);assert.equal(calls.length,0);
});

test('preserva usuário existente externo, impede CSRF, payload inesperado e projeto divergente',async()=>{
  const {handler,state,calls}=fixture();
  const existing=await call(handler,'/api/admin/people','POST',{...input,email:'outra@invalid.example'});assert.equal(existing.res.status,409);
  assert.notEqual(state.users[1].app_metadata.solve_org_id,org);
  assert.equal((await call(handler,'/api/admin/people','POST',input,{origin:'https://outro.invalid'})).res.status,403);
  assert.equal((await call(handler,'/api/admin/people','POST',{...input,solve_org_id:'outro'})).res.status,400);
  assert.equal((await call(handler,'/api/admin/people/'+otherId,'PATCH',{blocked:true})).res.status,403);
  assert.equal((await call(handler,'/api/admin/people/'+adminId,'PATCH',{blocked:true})).res.status,403);
  assert.equal(calls.filter(call=>['POST','PUT'].includes(call.method)).length,0);
  const bad=fixture({SOLVE_MIRROR_PROJECT_REF:'zyxwvutsrqponmlkjihg'});assert.equal((await call(bad.handler)).res.status,503);assert.equal(bad.calls.length,0);
});

test('destinatário ativa convite de uso único e define senha sem sessão exposta',async()=>{
  const {handler,state,calls}=fixture();await create(handler);
  const weak=await call(handler,'/api/session/activate','POST',{tokenHash,password:'curta'});assert.equal(weak.res.status,400);
  assert.equal(calls.filter(call=>call.path==='/auth/v1/verify').length,0);
  const {res}=await activate(handler);assert.equal(res.status,200);assert.deepEqual(res.data,{activated:true});
  const user=state.users.find(user=>user.id===newId);assert.equal(user.app_metadata.solve_invite_pending,false);assert.equal(user.hasPassword,true);
  assert.equal((await activate(handler)).res.status,400);
  assert.doesNotMatch(JSON.stringify(res),/TOKEN|Senha|REFRESH|CONVITE/);
});

test('ativação externa ou bloqueada não muda a senha; falha transitória pode repetir sem consumir outro convite',async()=>{
  for(const mode of ['other','blocked']){
    const {handler,state,calls}=fixture();await create(handler);
    if(mode==='other')state.verifyOther=true;else state.users.find(user=>user.id===newId).app_metadata.solve_disabled=true;
    assert.equal((await activate(handler)).res.status,400);
    assert.equal(calls.filter(call=>call.body?.password===password).length,0);
  }
  const {handler,state,calls}=fixture();await create(handler);state.failPassword=true;
  assert.equal((await activate(handler)).res.status,503);state.failPassword=false;
  assert.equal((await activate(handler)).res.status,200);
  assert.equal(calls.filter(call=>call.path==='/auth/v1/verify').length,1);
});

test('reemitir convite mantém vínculo; bloquear impede ativação e acesso já autenticado',async()=>{
  const {handler,state,transport}=fixture();await create(handler);
  const renewed=await call(handler,'/api/admin/people/'+newId+'/invite','POST',{});assert.equal(renewed.res.status,200);
  assert.equal(state.users.length,3);
  const blocked=await call(handler,'/api/admin/people/'+newId,'PATCH',{blocked:true});assert.equal(blocked.res.data.person.status,'blocked');
  assert.equal((await call(handler,'/api/admin/people/'+newId+'/invite','POST',{})).res.status,409);
  state.actor=state.users.find(user=>user.id===newId);
  const req={url:'/api/hubspot/live',headers:{host:'127.0.0.1:4175',authorization:'Bearer ADMIN_FICTICIO'},socket:{remoteAddress:'127.0.0.1'}};
  await assert.rejects(authorizeDesk(req,env,transport),e=>e.status===403 && e.code==='disabled');
  await assert.rejects(createGovernanceAccess(env,transport)(req,'summary'),e=>e.status===403);
});

test('reinício após verify e falha de senha permite link recovery apenas para pendente, sem resetar ativo',async()=>{
  const fixtureData=fixture(),{handler,state,transport}=fixtureData;await create(handler);state.failPassword=true;
  assert.equal((await activate(handler)).res.status,503);
  assert.ok(state.users.find(user=>user.id===newId).email_confirmed_at);
  const restarted=createPeopleAdmin({env,transport});state.failPassword=false;
  const renewed=await call(restarted,'/api/admin/people/'+newId+'/invite','POST',{});
  assert.equal(renewed.res.status,200);assert.match(renewed.res.data.inviteUrl,/type=recovery$/);
  const activated=await call(restarted,'/api/session/activate','POST',{tokenHash,password,type:'recovery'});assert.equal(activated.res.status,200);
  assert.equal((await call(restarted,'/api/admin/people/'+newId+'/invite','POST',{})).res.status,409);
  state.verified=false;
  const again=await call(restarted,'/api/session/activate','POST',{tokenHash,password,type:'recovery'});assert.equal(again.res.status,400);
  assert.equal(fixtureData.calls.filter(call=>call.body?.password===password).length,2,'failed then successful; active reset did not write');
});

test('bloqueio concorrente com ativação não é perdido por sobrescrita dos metadados',async()=>{
  const {handler,state}=fixture();await create(handler);
  let entered,release;const started=new Promise(resolve=>{entered=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});state.beforePassword=async()=>{entered();await gate;};
  const activation=activate(handler);await started;
  const block=call(handler,'/api/admin/people/'+newId,'PATCH',{blocked:true});
  release();assert.equal((await activation).res.status,200);assert.equal((await block).res.status,200);
  assert.equal(state.users.find(user=>user.id===newId).app_metadata.solve_disabled,true);
});

test('reemitir convite invalida também a reserva local de um hash já verificado',async()=>{
  const {handler,state,calls}=fixture();await create(handler);state.failPassword=true;
  assert.equal((await activate(handler)).res.status,503);
  assert.equal((await call(handler,'/api/admin/people/'+newId+'/invite','POST',{})).res.status,200);
  state.failPassword=false;state.rejectVerification=true;
  assert.equal((await activate(handler)).res.status,400);
  assert.equal(calls.filter(call=>call.path==='/auth/v1/verify').length,2);
  assert.equal(calls.filter(call=>call.body?.password===password).length,1);
});

test('sessão reconhece admin e encaminha cookie ao endpoint administrativo, inclusive após mudança de papel',async()=>{
  const {transport,state}=fixture();const session=createDeskSession({env,transport});
  const logged=await call(session,'/api/session/login','POST',{email:'admin@invalid.example',password});
  assert.equal(logged.res.status,200);assert.equal(logged.res.data.admin,true);
  const cookie=logged.res.headers['Set-Cookie']||logged.res.headers['set-cookie'];
  assert.ok(cookie);
  const result=await call(session,'/api/admin/people','GET',undefined,{authorization:undefined,cookie:cookie.split(';')[0]});
  assert.equal(result.res.passed,true);assert.equal(result.req.headers.authorization,'Bearer ADMIN_FICTICIO');
  state.actor.app_metadata.solve_desk_role='closer';
  const changed=await call(session,'/api/session','GET',undefined,{authorization:undefined,cookie:cookie.split(';')[0]});
  assert.equal(changed.res.data.admin,false);
  state.actor.app_metadata.solve_disabled=true;
  const disabled=await call(session,'/api/session','GET',undefined,{authorization:undefined,cookie:cookie.split(';')[0]});
  assert.equal(disabled.res.data.authenticated,false);
  session.close();
});

test('governança registra operações e protege convite, pessoas, senha e resposta Auth',async t=>{
  const fixtureData=fixture();
  const governance=createGovernance(env,{fetchImpl:fixtureData.transport,directory:':memory:',remote:null});
  const people=createPeopleAdmin({env,transport:governance.fetch});
  const server=createServer((req,res)=>governance.middleware(req,res,()=>people(req,res,()=>governance.api(req,res,()=>res.writeHead(404).end()))));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});await governance.close();});
  const origin='http://127.0.0.1:'+server.address().port,headers={Origin:origin,Authorization:'Bearer ADMIN_FICTICIO','Content-Type':'application/json'};
  assert.equal((await fetch(origin+'/api/admin/people',{method:'POST',headers,body:JSON.stringify(input)})).status,201);
  assert.equal((await fetch(origin+'/api/session/activate',{method:'POST',headers,body:JSON.stringify({tokenHash,password})})).status,200);
  const all=await (await fetch(origin+'/api/governance/requests',{headers})).json();
  assert.ok(all.events.some(event=>event.operation==='auth.invite'));
  for(const event of all.events){
    const detail=await (await fetch(origin+'/api/governance/requests/'+event.id,{headers})).json();
    assert.equal(detail.request.body,null);assert.equal(detail.response.body,null);
    assert.doesNotMatch(JSON.stringify(detail),/CONVITE_HASH|Senha-ficticia|VERIFY_TOKEN|REFRESH_FICTICIO|nova@invalid|admin@invalid|sb_secret|EXTERNO/);
  }
});
