import {pathToFileURL} from 'node:url';
import {renderApi} from './render-api.mjs';

export const runtimeKeys=['SOLVE_SUPABASE_URL','SOLVE_SUPABASE_SERVICE_ROLE_KEY','SOLVE_SUPABASE_ORG_ID','SOLVE_SUPABASE_CONNECTION_ID',
  'SOLVE_HUBSPOT_TOKEN','SOLVE_HUBSPOT_INBOX_ID','SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID','SOLVE_MIRROR_VERSION','SOLVE_G4OS_API_KEY'];
const repo='https://github.com/LucasReisVillasBoas/solve-closer-ai';

export async function configureRender(env,{api=renderApi(env.RENDER_API_KEY)}={}) {
  if (!/^tea-[a-z0-9]+$/.test(env.RENDER_OWNER_ID||'')) throw new Error('Configure RENDER_OWNER_ID.');
  if (!/^[a-f0-9]{40}$/.test(env.SOLVE_RELEASE_SHA||'')) throw new Error('Informe o SHA completo para publicação.');
  for(const key of runtimeKeys) if(!env[key]?.trim() || /[\r\n]/.test(env[key])) throw new Error('Configure '+key+'.');
  const name='solve-cross-mesa';
  const list=await api('/services?ownerId='+encodeURIComponent(env.RENDER_OWNER_ID)+'&name='+name+'&limit=100');
  let service=list.map(x=>x.service).find(x=>x.name===name);
  const constants={SOLVE_RUNTIME:'production',SOLVE_STORAGE:'supabase',SOLVE_SUPABASE_ENABLED:'true',SOLVE_GOVERNANCE_SUPABASE_ENABLED:'true',
    SOLVE_GOVERNANCE_AUTH:'supabase',SOLVE_GOVERNANCE_ENVIRONMENT:'production',SOLVE_MIRROR_ENABLED:'true',
    SOLVE_MIRROR_PROJECT_REF:'intxefwzjkhysxoargll',SOLVE_GOVERNANCE_PROJECT_REF:'intxefwzjkhysxoargll',
    SOLVE_G4OS_MODEL:env.SOLVE_G4OS_MODEL||'claude-haiku-4-5-20251001',SOLVE_RELEASE_SHA:env.SOLVE_RELEASE_SHA};
  const values={...Object.fromEntries(runtimeKeys.map(key=>[key,env[key]])),...constants};
  const envVars=()=>Object.entries(values).map(([key,value])=>({key,value}));
  if(!service) {
    const created=await api('/services','POST',{type:'web_service',name,ownerId:env.RENDER_OWNER_ID,repo,branch:'main',autoDeployTrigger:'off',
      envVars:envVars(),serviceDetails:{runtime:'docker',plan:'free',region:'oregon',numInstances:1,healthCheckPath:'/healthz',
        envSpecificDetails:{dockerfilePath:'./Dockerfile',dockerContext:'.'}}});
    service=created.service??created;
  }
  if(service.ownerId!==env.RENDER_OWNER_ID || service.type!=='web_service' || service.repo?.replace(/\.git$/,'')!==repo || service.branch!=='main' || service.serviceDetails?.plan!=='free') {
    throw new Error('O serviço existente diverge do destino gratuito da Solve. Confira antes de alterar.');
  }
  const origin=service.serviceDetails?.url;
  if(!origin || !/^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(origin)) throw new Error('O Render não retornou uma origem HTTPS válida.');
  values.SOLVE_PUBLIC_ORIGIN=origin;
  await api('/services/'+service.id,'PATCH',{autoDeployTrigger:'off',serviceDetails:{healthCheckPath:'/healthz'}});
  // Atualizações por chave conservam secrets adicionais e evitam imprimir seus valores.
  for(const {key,value} of envVars()) await api('/services/'+service.id+'/env-vars/'+key,'PUT',{value});
  return {serviceId:service.id,url:origin};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {const result=await configureRender(process.env);console.log(JSON.stringify(result));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
