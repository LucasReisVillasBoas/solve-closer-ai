import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request as httpRequest} from 'node:http';
import {createMesaServer,validateProductionSettings} from '../server/http-server.mjs';

const org='11111111-1111-4111-8111-111111111111',connection='22222222-2222-4222-8222-222222222222';
const env={SOLVE_RUNTIME:'production',SOLVE_STORAGE:'supabase',SOLVE_PUBLIC_ORIGIN:'https://solve.example.test',
  SOLVE_SUPABASE_ENABLED:'true',SOLVE_GOVERNANCE_SUPABASE_ENABLED:'true',SOLVE_MIRROR_ENABLED:'true',
  SOLVE_GOVERNANCE_AUTH:'supabase',SOLVE_SUPABASE_URL:'https://intxefwzjkhysxoargll.supabase.co',
  SOLVE_GOVERNANCE_PROJECT_REF:'intxefwzjkhysxoargll',SOLVE_MIRROR_PROJECT_REF:'intxefwzjkhysxoargll',
  SOLVE_SUPABASE_ORG_ID:org,SOLVE_SUPABASE_CONNECTION_ID:connection,SOLVE_MIRROR_VERSION:'33333333-3333-4333-8333-333333333333',
  SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_secret_ficticia',SOLVE_HUBSPOT_TOKEN:'hubspot_ficticio',SOLVE_G4OS_API_KEY:'g4os_ficticio',
  SOLVE_HUBSPOT_INBOX_ID:'12',SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID:'34',SOLVE_RELEASE_SHA:'a'.repeat(40),SOLVE_MIRROR_REALTIME_ENABLED:'false'};

async function fixture(t,changes={}) {
  const directory=await mkdtemp(join(tmpdir(),'solve-production-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  await mkdir(join(directory,'assets'));await writeFile(join(directory,'index.html'),'<html>mesa fictícia</html>');
  await writeFile(join(directory,'assets','main.js'),'console.log("fictício")');
  const privateFile=join(directory,'playbook-private.html');await writeFile(privateFile,'DOCUMENTO FICTÍCIO PRIVADO');
  const calls=[];
  const governance={middleware:(_req,_res,next)=>next(),api:(_req,_res,next)=>next(),close:async()=>{},
    runJob:async(_name,fn)=>fn(),fetch:async(url,init)=>{
      calls.push(String(url));
      if(changes.transport) {
        const result=await changes.transport(url,init);
        if(result)return result;
      }
      if(String(url).includes('/auth/v1/token'))return Response.json({access_token:'token_teste',expires_in:1800});
      if(String(url).endsWith('/auth/v1/user'))return Response.json({id:'usuario-ficticio',app_metadata:{solve_org_id:org,solve_connections:[connection],solve_desk_role:'closer'}});
      if(changes.realReadiness && String(url).endsWith('/rpc/solve_mesa_store_v1')) {
        const input=JSON.parse(init.body);
        return Response.json(input.p_op==='probe'?'solve-mesa/v1':{token:'token_ficticio',inboxId:'12',channelAccountId:'34',version:env.SOLVE_MIRROR_VERSION});
      }
      if(changes.realReadiness && String(url).endsWith('/rpc/solve_mesa_mirror_v1'))return Response.json({available:true});
      throw new Error('Rede inesperada: '+String(url));
    }};
  const app=await createMesaServer({env:{...env,...changes.env,...(changes.privatePlaybook?{SOLVE_PLAYBOOK_PATH:privateFile}:{})},directory,governance,
    ...(changes.realReadiness?{}:{readiness:changes.readiness || (async()=>true)})});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  t.after(()=>app.close());
  const host='http://127.0.0.1:'+app.server.address().port;
  const request=(path,options={})=>new Promise((resolve,reject)=>{
    const req=httpRequest(host+path,{...options,headers:{host:'solve.example.test',...options.headers}},res=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));
      res.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:res.headers})));
    });
    req.on('error',reject);req.end(options.body);
  });
  return {app,calls,directory,privateFile,request};
}

test('a produção exige Supabase, login, origem canônica e revisão antes de abrir a porta',()=>{
  validateProductionSettings(env);
  for(const change of [{SOLVE_STORAGE:'sqlite'},{SOLVE_GOVERNANCE_AUTH:'local'},{SOLVE_SUPABASE_ENABLED:'false'},
    {SOLVE_MIRROR_ENABLED:'false'},{SOLVE_PUBLIC_ORIGIN:'http://solve.example.test'},{SOLVE_RELEASE_SHA:'latest'},
    {SOLVE_HUBSPOT_TOKEN:''},{SOLVE_SUPABASE_SERVICE_ROLE_KEY:''}])assert.throws(()=>validateProductionSettings({...env,...change}));
});
test('servidor HTTP serve somente o build, identifica o SHA e bloqueia API sem identidade',async t=>{
  const {request,calls}=await fixture(t);
  const page=await request('/');assert.equal(page.status,200);assert.match(await page.text(),/mesa fictícia/);
  assert.equal(page.headers.get('x-solve-mesa'),env.SOLVE_RELEASE_SHA);
  assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.equal((await request('/assets/main.js')).status,200);
  const health=await request('/healthz');assert.equal(health.status,200);assert.equal((await health.json()).sha,env.SOLVE_RELEASE_SHA);
  for(const path of ['/.env.local','/%2eenv','/server/environment.mjs','/assets/%2e%2e/%2e%2e/package.json','/node_modules/private.txt','/assets/..%5csecret'])assert.equal((await request(path)).status,404,path);
  assert.equal((await request('/api/hubspot/threads?limit=10')).status,401);
  assert.equal((await request('/api/copilot/threads/12/messages/1/recommendation')).status,401);
  assert.equal(calls.length,0);
  assert.equal((await request('/',{headers:{host:'other.test'}})).status,403);
});
test('saúde indisponível impede promoção e não retorna informações da conexão',async t=>{
  const {request}=await fixture(t,{readiness:async()=>{throw Error('segredo fictício');}});
  const response=await request('/healthz');assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{status:'not_ready',sha:env.SOLVE_RELEASE_SHA});
});
test('a sessão autenticada usa origem HTTPS e cookie de produção sem expor o token',async t=>{
  const {request}=await fixture(t);
  const headers={origin:env.SOLVE_PUBLIC_ORIGIN,'content-type':'application/json'};
  assert.equal((await request('/api/session/login',{method:'POST',headers:{...headers,origin:'https://other.test'},body:'{}'})).status,403);
  const login=await request('/api/session/login',{method:'POST',headers,body:JSON.stringify({email:'closer@example.test',password:'senha ficticia'})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie');assert.match(cookie,/Path=\/;/);assert.match(cookie,/Secure/);
  assert.equal(JSON.stringify(await login.json()).includes('token_teste'),false);
  const state=await request('/api/session',{headers:{cookie:cookie.split(';')[0]}});assert.equal((await state.json()).authenticated,true);
});

test('o playbook privado usa a identidade do cookie da closer e rejeita o acesso anônimo',async t=>{
  const {request}=await fixture(t,{privatePlaybook:true});
  assert.equal((await request('/playbook-operacional.html')).status,401);
  const login=await request('/api/session/login',{method:'POST',headers:{origin:env.SOLVE_PUBLIC_ORIGIN,'content-type':'application/json'},
    body:JSON.stringify({email:'closer@example.test',password:'senha ficticia'})});
  const response=await request('/playbook-operacional.html',{headers:{cookie:login.headers.get('set-cookie').split(';')[0]}});
  assert.equal(response.status,200);assert.equal(await response.text(),'DOCUMENTO FICTÍCIO PRIVADO');
});

test('readiness consulta cadastro e espelho exclusivamente pelo transporte governado e aceita espelho vazio',async t=>{
  const {request,calls}=await fixture(t,{realReadiness:true});
  const response=await request('/healthz');assert.equal(response.status,200);
  assert.deepEqual(calls.map(url=>new URL(url).pathname),['/rest/v1/rpc/solve_mesa_store_v1','/rest/v1/rpc/solve_mesa_store_v1','/rest/v1/rpc/solve_mesa_mirror_v1']);
});

test('conversa visível sem espelho inicia recuperação automática, sem devolver turn_incomplete',async t=>{
  const {request}=await fixture(t,{transport:async(url,init)=>{
    if(String(url).endsWith('/rpc/solve_mesa_store_v1'))return Response.json(JSON.parse(init.body).p_op==='probe'?'solve-mesa/v1':{token:'token_ficticio',inboxId:'12',channelAccountId:'34',version:env.SOLVE_MIRROR_VERSION});
    if(String(url).endsWith('/rpc/solve_mesa_mirror_v1'))return Response.json(null);
  }});
  const login=await request('/api/session/login',{method:'POST',headers:{origin:env.SOLVE_PUBLIC_ORIGIN,'content-type':'application/json'},body:JSON.stringify({email:'closer@example.test',password:'senha ficticia'})});
  const response=await request('/api/copilot/threads/123/messages/m1/recommendation',{headers:{cookie:login.headers.get('set-cookie').split(';')[0]}});
  assert.equal(response.status,202);
  assert.deepEqual(await response.json(),{status:'context_loading',retryAfterMs:1500});
});
