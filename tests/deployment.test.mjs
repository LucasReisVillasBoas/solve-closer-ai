import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {configureRender,runtimeKeys} from '../scripts/configure-render.mjs';
import {renderApi,waitForDeploy} from '../scripts/render-api.mjs';
import {deployRender} from '../scripts/deploy-render.mjs';
import {provisionDatabase} from '../scripts/provision-database.mjs';
import {provisionAdmin} from '../scripts/provision-admin.mjs';

const sha='a'.repeat(40),org='11111111-1111-4111-8111-111111111111',connection='22222222-2222-4222-8222-222222222222';
const env={...Object.fromEntries(runtimeKeys.map(key=>[key,'ficticio'])),RENDER_API_KEY:'chave-ficticia',RENDER_OWNER_ID:'tea-ficticio',SOLVE_RELEASE_SHA:sha,
  SOLVE_SUPABASE_URL:'https://intxefwzjkhysxoargll.supabase.co',SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_secret_ficticia',
  SOLVE_SUPABASE_ORG_ID:org,SOLVE_SUPABASE_CONNECTION_ID:connection,SOLVE_HUBSPOT_INBOX_ID:'12',SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID:'34',
  SOLVE_HUBSPOT_PORTAL_ID:'56',SOLVE_HUBSPOT_APP_ID:'78',SOLVE_ADMIN_EMAIL:'admin@example.test',SOLVE_ADMIN_INITIAL_PASSWORD:randomBytes(18).toString('base64url')};
const service={id:'srv-ficticio',name:'solve-cross-mesa',ownerId:env.RENDER_OWNER_ID,type:'web_service',branch:'main',
  repo:'https://github.com/LucasReisVillasBoas/solve-closer-ai',serviceDetails:{plan:'free',url:'https://solve-ficticio.onrender.com'}};

test('aceita atualização Render bem-sucedida sem corpo e protege erros de formato',async()=>{
  for(const status of [200,201,204]) {
    const api=renderApi('chave-ficticia',async()=>new Response(null,{status}));
    assert.equal(await api('/services/srv-ficticio/env-vars/SOLVE_STORAGE','PUT',{value:'supabase'}),null);
  }
  const api=renderApi('chave-ficticia',async()=>Response.json({id:'srv-ficticio'}));
  assert.deepEqual(await api('/services/srv-ficticio'),{id:'srv-ficticio'});
  await assert.rejects(renderApi('chave-ficticia',async()=>new Response('CORPO_PRIVADO',{status:200}))('/services'),error=>{
    assert.match(error.message,/resposta inválida/);assert.ok(!error.message.includes('CORPO_PRIVADO'));return true;
  });
});

test('provisiona exclusivamente web gratuito, conserva secrets adicionais e recusa outro destino',async()=>{
  const calls=[];
  const api=async(path,method='GET',body)=>{
    calls.push({path,method,body});
    if(path.startsWith('/services?'))return [];
    if(path==='/services')return {service};
    return {};
  };
  assert.deepEqual(await configureRender(env,{api}),{serviceId:service.id,url:service.serviceDetails.url});
  const created=calls.find(c=>c.path==='/services').body;
  assert.equal(created.type,'web_service');assert.equal(created.serviceDetails.plan,'free');assert.equal(created.autoDeployTrigger,'off');
  assert.equal(created.serviceDetails.disk,undefined);
  assert.ok(calls.some(c=>c.path.endsWith('/env-vars/SOLVE_STORAGE')&&c.body.value==='supabase'));
  assert.ok(calls.some(c=>c.path.endsWith('/env-vars/SOLVE_PUBLIC_ORIGIN')&&c.body.value===service.serviceDetails.url));
  assert.ok(!calls.some(c=>c.method==='PUT'&&c.path.endsWith('/env-vars')));
  let writes=0;
  await assert.rejects(configureRender(env,{api:async(path,method='GET')=>{if(method!=='GET')writes++;return [{service:{...service,ownerId:'tea-outra'}}];}}),/diverge/);
  assert.equal(writes,0);
});

test('repetir configuração usa o mesmo serviço e o deploy publica apenas o SHA testado',async()=>{
  const calls=[];
  const api=async(path,method='GET',body)=>{
    calls.push({path,method,body});
    if(path.startsWith('/services?'))return [{service}];
    if(path.endsWith('/deploys')&&method==='POST')return {id:'dep-ficticio'};
    if(path.endsWith('/deploys/dep-ficticio'))return {id:'dep-ficticio',status:'live',commit:{id:sha}};
    return {};
  };
  const result=await deployRender({...env,GITHUB_ACTIONS:'true',GITHUB_TOKEN:'github-ficticio'},{api,delay:async()=>{},
    transport:async url=>Response.json(String(url).includes('api.github.com')?{sha}:{status:'ready',sha})});
  assert.equal(result.serviceId,service.id);
  assert.ok(!calls.some(c=>c.path==='/services'&&c.method==='POST'));
  assert.deepEqual(calls.find(c=>c.path.endsWith('/deploys')).body,{commitId:sha,clearCache:'do_not_clear'});
  await assert.rejects(waitForDeploy(async()=>({status:'live',commit:{id:'b'.repeat(40)}}),service.id,'dep',sha),/revisão/);
  await assert.rejects(waitForDeploy(async()=>({status:'build_failed'}),service.id,'dep',sha),/falhou/);
  const before=calls.length;
  await assert.rejects(deployRender({...env,GITHUB_ACTIONS:'true'},{api,transport:async()=>Response.json({sha:'b'.repeat(40)})}),/Main avançou/);
  assert.equal(calls.length,before);
});

test('cadastro de conexão usa referência ao token e preserva versão em nova publicação',async()=>{
  let saved=null;const calls=[];
  const transport=async(url,init)=>{
    const name=new URL(url).pathname.split('/').at(-1),input=JSON.parse(init.body);calls.push({name,input});
    if(name==='solve_mesa_enroll_v1')return Response.json(true);
    if(name==='solve_mesa_mirror_write_v1')return Response.json(true);
    if(input.p_op==='probe')return Response.json('solve-mesa/v1');
    if(input.p_op==='load')return Response.json(saved);
    if(input.p_op==='save'){
      saved={token:input.p_token,inboxId:input.p_inbox,channelAccountId:input.p_channel,version:'33333333-3333-4333-8333-333333333333'};
      return Response.json(saved.version);
    }
    throw Error('Chamada inesperada.');
  };
  const first=await provisionDatabase(env,{transport}),second=await provisionDatabase(env,{transport});
  assert.equal(first.version,second.version);
  assert.equal(calls.filter(c=>c.input.p_op==='save').length,1);
  assert.match(saved.token,/^env SOLVE_HUBSPOT_TOKEN sha256:/);
  assert.ok(!saved.token.includes(env.SOLVE_HUBSPOT_TOKEN));
  await assert.rejects(provisionDatabase({...env,SOLVE_HUBSPOT_INBOX_ID:'999'},{transport}),/conexão ativa difere/);
});

test('cria o login solicitado sem email externo e conserva senha e metadados de usuário existente',async()=>{
  const calls=[];let existing=[];
  const transport=async(url,init)=>{
    calls.push({url:String(url),method:init.method,body:init.body&&JSON.parse(init.body)});
    if(init.method==='GET')return Response.json({users:existing});
    return Response.json({id:'admin-ficticio'});
  };
  await provisionAdmin(env,{transport});
  const created=calls.at(-1);assert.ok(created.url.endsWith('/users'));assert.equal(created.method,'POST');
  assert.equal(created.body.email_confirm,true);assert.equal(created.body.password,env.SOLVE_ADMIN_INITIAL_PASSWORD);
  assert.equal(created.body.app_metadata.solve_org_id,org);
  existing=[{id:'admin-ficticio',email:env.SOLVE_ADMIN_EMAIL,app_metadata:{solve_org_id:org,custom:'preservado'}}];
  await provisionAdmin(env,{transport});
  assert.equal(calls.at(-1).method,'PUT');assert.equal(calls.at(-1).body.password,undefined);
  assert.equal(calls.at(-1).body.app_metadata.custom,'preservado');
  existing[0].app_metadata.solve_org_id='outra';const size=calls.length;
  await assert.rejects(provisionAdmin(env,{transport}),/outra organização/);
  assert.equal(calls.length,size+1);
});
