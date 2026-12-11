import assert from 'node:assert/strict';
import test from 'node:test';
import {Readable} from 'node:stream';
import {authorizeDesk} from '../server/copilot-api.mjs';
import {createDeskSession} from '../server/desk-session.mjs';
import {createGovernanceAccess} from '../server/governance-access.mjs';
import {supabaseAuthDestination} from '../server/request-access.mjs';

const org='11111111-1111-4111-8111-111111111111',connection='22222222-2222-4222-8222-222222222222';
const env={SOLVE_RUNTIME:'development',SOLVE_SUPABASE_URL:'http://127.0.0.1:54321',SOLVE_GOVERNANCE_AUTH:'supabase',
  SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_secret_apenas_ficticia',SOLVE_SUPABASE_ORG_ID:org,SOLVE_SUPABASE_CONNECTION_ID:connection,
  SOLVE_MIRROR_ENABLED:'true',SOLVE_GOVERNANCE_PROJECT_REF:'local',SOLVE_MIRROR_PROJECT_REF:'local'};
const user={id:'closer-ficticia',app_metadata:{solve_org_id:org,solve_connections:[connection],solve_desk_role:'closer',solve_governance_role:'summary'}};
const request={method:'GET',url:'/api/hubspot/threads',headers:{host:'127.0.0.1:4175',authorization:'Bearer token_ficticio'},socket:{remoteAddress:'127.0.0.1'}};

test('Supabase Auth local só é aceito no runtime de desenvolvimento e no endereço fixo do CLI',()=>{
  assert.equal(supabaseAuthDestination(env).origin,'http://127.0.0.1:54321');
  for(const value of ['http://localhost:54321','http://127.0.0.1:54322','https://127.0.0.1:54321','http://192.168.1.1:54321',
    'http://127.0.0.1:54321/private','http://127.0.0.1:54321/?x=1','http://name:pass@127.0.0.1:54321','http://127.0.0.1:54321/#key']) {
    assert.throws(()=>supabaseAuthDestination({...env,SOLVE_SUPABASE_URL:value}));
  }
  for(const runtime of ['production',undefined,'test'])assert.throws(()=>supabaseAuthDestination({...env,SOLVE_RUNTIME:runtime}));
});

test('identidade e governança locais mantêm a verificação de empresa, conexão e papel',async()=>{
  const transport=async url=>{assert.equal(String(url),'http://127.0.0.1:54321/auth/v1/user');return Response.json(user);};
  const result=await authorizeDesk(request,env,transport);assert.equal(result.org[1],'http://127.0.0.1:54321');
  assert.equal((await createGovernanceAccess(env,transport)(request,'summary')).role,'summary');
  await assert.rejects(authorizeDesk(request,env,async()=>Response.json({...user,app_metadata:{...user.app_metadata,solve_connections:[]}})),{status:403});
  await assert.rejects(authorizeDesk(request,env,async()=>Response.json({...user,app_metadata:{...user.app_metadata,solve_org_id:'outra'}})),{status:403});
  await assert.rejects(authorizeDesk(request,{...env,SOLVE_RUNTIME:'production'},()=>assert.fail('Destino local recusado antes do transporte')),{status:503});
});

test('login e leitura de sessão funcionam com o Supabase CLI, sem autorizar destino local em produção',async t=>{
  const calls=[];
  const transport=async url=>{
    calls.push(String(url));
    if(String(url).includes('/auth/v1/token'))return Response.json({access_token:'token_ficticio',expires_in:1800});
    return Response.json(user);
  };
  async function login(handler){
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({email:'closer@example.test',password:'senha fictícia'}))]),{
      method:'POST',url:'/api/session/login',headers:{host:'127.0.0.1:4175',origin:'http://127.0.0.1:4175','content-type':'application/json'},socket:{remoteAddress:'127.0.0.1'}});
    const res={headers:{},writeHead(status,headers){this.status=status;Object.assign(this.headers,headers);return this;},
      setHeader(key,value){this.headers[key]=value;},end(body){this.body=JSON.parse(body);}};
    await handler(req,res,()=>assert.fail());return res;
  }
  const session=createDeskSession({env,transport});t.after(()=>session.close());
  const accepted=await login(session);assert.equal(accepted.status,200);assert.equal(accepted.body.authenticated,true);
  assert.ok(accepted.headers['Set-Cookie']);assert.equal(calls.length,2);
  calls.length=0;
  const production=createDeskSession({env:{...env,SOLVE_RUNTIME:'production'},transport});t.after(()=>production.close());
  assert.equal((await login(production)).status,503);assert.equal(calls.length,0);
});
