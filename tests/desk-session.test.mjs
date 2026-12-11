import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {createServer} from 'node:http';
import {createDeskSession} from '../server/desk-session.mjs';
import {createGovernance} from '../server/governance.mjs';

const ref='abcdefghijklmnopqrst',org='11111111-1111-4111-8111-111111111111',connection='22222222-2222-4222-8222-222222222222';
const env={SOLVE_SUPABASE_URL:'https://'+ref+'.supabase.co',SOLVE_MIRROR_PROJECT_REF:ref,SOLVE_SUPABASE_ORG_ID:org,
  SOLVE_SUPABASE_CONNECTION_ID:connection,SOLVE_GOVERNANCE_AUTH:'supabase',SOLVE_MIRROR_ENABLED:'true',SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_secret_fixture'};
const grant={email:'teste@invalid.example',password:'SENHA-FICTICIA-somente-teste'};
const accessToken='ACCESS_TOKEN_FICTICIO',refresh='REFRESH_FICTICIO';
const normal={solve_org_id:org,solve_desk_role:'closer',solve_connections:[connection]};
function fixture(custom={}) {
  const calls=[],state={meta:normal,expires:3600,fail:0};
  async function transport(url,options){
    assert.equal(url.origin,env.SOLVE_SUPABASE_URL);
    assert.equal(options.redirect,'error');
    calls.push([url.pathname,options]);
    if(state.fail)return new Response(grant.password,{status:state.fail});
    if(url.pathname==='/auth/v1/token'){
      assert.deepEqual(JSON.parse(options.body),grant);assert.equal(url.searchParams.get('grant_type'),'password');
      return Response.json({access_token:accessToken,refresh_token:refresh,expires_in:state.expires});
    }
    if(url.pathname==='/auth/v1/user'){
      assert.equal(options.headers.Authorization,'Bearer '+accessToken);
      return Response.json({id:'pessoa-ficticia',app_metadata:state.meta});
    }
    assert.equal(url.pathname,'/auth/v1/logout');assert.equal(url.searchParams.get('scope'),'local');
    return new Response(null,{status:204});
  }
  const handler=createDeskSession({env:{...env,...custom},transport});
  return {handler,calls,state,transport};
}
const local='http://127.0.0.1:4175';
async function call(handler,route='/api/session',method='GET',body,headers={},peer='127.0.0.1') {
  const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
  Object.assign(req,{url:route,method,headers:{host:'127.0.0.1:4175',origin:local,'content-type':'application/json',...headers},socket:{remoteAddress:peer}});
  const res={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v;},removeHeader(){},writeHead(status,fields){this.status=status;Object.assign(this.headers,fields);},
    end(payload){this.data=JSON.parse(payload);}};
  let passed=false;
  await handler(req,res,()=>{passed=true;});
  return {req,res,passed};
}
const login=handler=>call(handler,'/api/session/login','POST',grant);
const cookie=res=>res.headers['set-cookie'].split(';')[0];

test('cookie opaco e de curta validade atende SSE e anexos, preserva bearer explícito e encerra requisições longas no logout',async()=>{
  const {handler,calls}=fixture();
  const initial=await call(handler);assert.deepEqual(initial.res.data,{mode:'supabase',authenticated:false});
  const {res}=await login(handler);assert.equal(res.status,200);assert.equal(res.data.access,'desk');
  for(const value of ['HttpOnly','SameSite=Strict','Secure','Path=/api','Max-Age=1800'])assert.ok(res.headers['set-cookie'].includes(value));
  assert.doesNotMatch(JSON.stringify(res),/ACCESS_TOKEN_FICTICIO|REFRESH_FICTICIO|SENHA-FICTICIA|teste@invalid/);
  const cred={cookie:cookie(res)};
  for(const route of ['/api/hubspot/live','/api/hubspot/threads/19/attachments/99']) {
    const proxied=await call(handler,route,'GET',null,cred);assert.ok(proxied.passed);
    assert.equal(proxied.req.headers.authorization,'Bearer '+accessToken);
    assert.ok(!JSON.stringify(proxied.req.headers).includes(accessToken));
  }
  const staticRequest=await call(handler,'/@vite/client','GET',null,cred);assert.equal(staticRequest.req.headers.authorization,undefined);
  assert.equal((await call(handler,'/api/hubspot/live','GET',null,{...cred,authorization:'Bearer cliente-existente'})).req.headers.authorization,'Bearer cliente-existente');
  const live=await call(handler,'/api/hubspot/live','GET',null,cred);
  const ended=await call(handler,'/api/session','DELETE',null,cred);assert.equal(ended.res.status,200);
  assert.match(ended.res.headers['set-cookie'],/Max-Age=0/);assert.equal(live.req.headers.authorization,undefined);
  assert.equal((await call(handler,'/api/session','GET',null,cred)).res.data.authenticated,false);
  assert.equal(calls.filter(c=>c[0]==='/auth/v1/logout').length,1);
});

test('rejeita CSRF, hostname, projeto divergente, credenciais inválidas e org/papel fora da caixa',async()=>{
  const {handler,state,calls}=fixture();
  for(const hdr of [{origin:undefined},{origin:'http://outro'},{'sec-fetch-site':'same-site'},{'content-type':'text/plain'}]) {
    assert.ok([403,415].includes((await call(handler,'/api/session/login','POST',grant,hdr)).res.status));
  }
  assert.equal((await call(handler,'/api/session/login','POST',grant,{},'192.0.2.1')).res.status,403);
  assert.equal(calls.length,0);
  const wrong=fixture({SOLVE_MIRROR_PROJECT_REF:'zyxwvutsrqponmlkjihg'});
  assert.equal((await login(wrong.handler)).res.status,503);assert.equal(wrong.calls.length,0);
  state.fail=400;
  const rejected=await login(handler);assert.equal(rejected.res.status,401);assert.ok(!JSON.stringify(rejected.res).includes(grant.password));
  for(const metadata of [{...normal,solve_org_id:'outra'}, {...normal,solve_connections:[]}, {...normal,solve_desk_role:'desconhecido'}]) {
    state.fail=0;state.meta=metadata;
    const failure=await login(handler);assert.equal(failure.res.status,403);assert.equal(failure.res.headers['set-cookie'],undefined);
  }
});

test('auditoria com papel de consulta só usa GET de governança e expiração vale no servidor da estação',async t=>{
  const {handler,state}=fixture();state.expires=5;
  state.meta={solve_org_id:org,solve_governance_role:'summary'};
  let now=Date.now();t.mock.method(Date,'now',()=>now);
  const {res}=await login(handler);assert.equal(res.data.access,'audit');assert.match(res.headers['set-cookie'],/Max-Age=5/);
  const cred={cookie:cookie(res)};
  for(const [url,method] of [['/api/hubspot/live','GET'],['/api/copilot/threads/1','POST'],['/api/governance/requests','POST']]){
    assert.equal((await call(handler,url,method,null,cred)).res.status,403);
  }
  const read=await call(handler,'/api/governance/summary','GET',null,cred);
  assert.ok(read.passed);assert.equal(read.req.headers.authorization,'Bearer '+accessToken);
  now+=5001;assert.equal(read.req.headers.authorization,undefined);
  assert.equal((await call(handler,'/api/session','GET',null,cred)).res.data.authenticated,false);
});

test('modo local preserva consumidores e alteração de permissões invalida uma sessão existente',async()=>{
  const localMode=fixture({SOLVE_GOVERNANCE_AUTH:'local',SOLVE_MIRROR_ENABLED:'false'});
  assert.equal((await call(localMode.handler)).res.data.mode,'local');
  assert.ok((await call(localMode.handler,'/api/hubspot/threads')).passed);assert.equal(localMode.calls.length,0);
  const {handler,state}=fixture();
  const {res}=await login(handler),cred={cookie:cookie(res)};
  state.meta={...normal,solve_org_id:'outra'};
  assert.equal((await call(handler,'/api/session','GET',null,cred)).res.data.authenticated,false);
  assert.equal((await call(handler,'/api/hubspot/threads','GET',null,cred)).req.headers.authorization,undefined);
});

test('login HTTP auditado guarda somente metadados e consulta de governança recebe sessão por cookie',async t=>{
  const upstream=fixture();upstream.state.meta={...normal,solve_governance_role:'admin'};
  const governance=createGovernance(env,{fetchImpl:upstream.transport,directory:':memory:',remote:null});
  const session=createDeskSession({env,transport:governance.fetch});
  const server=createServer((req,res)=>governance.middleware(req,res,()=>session(req,res,()=>
    governance.api(req,res,()=>res.writeHead(404).end()))));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});session.close();await governance.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const response=await fetch(origin+'/api/session/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(grant)});
  assert.equal(response.status,200);
  const sessionCookie=response.headers.get('set-cookie').split(';')[0];
  const headers={Cookie:sessionCookie,Origin:origin};
  const events=await (await fetch(origin+'/api/governance/requests',{headers})).json();
  assert.ok(events.events.some(e=>e.direction==='in' && e.method==='POST'));
  assert.ok(events.events.some(e=>e.provider==='supabase' && e.method==='POST'));
  const captured=events.events.filter(e=>e.method==='POST');
  for(const event of captured) {
    const detail=await (await fetch(origin+'/api/governance/requests/'+event.id,{headers})).json();
    assert.equal(detail.request.body,null);assert.equal(detail.response.body,null);
    assert.ok([sessionCookie,env.SOLVE_SUPABASE_SERVICE_ROLE_KEY,grant.email,grant.password,accessToken,refresh].every(s=>!JSON.stringify(detail).includes(s)));
  }
});
