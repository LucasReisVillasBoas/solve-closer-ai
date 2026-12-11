import {createHash} from 'node:crypto';
import {appendFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createSupabaseStore,mesaRpcEndpoint,mesaServiceHeaders} from '../server/supabase-store.mjs';
import {deploymentFetch} from './deployment-http.mjs';

export async function provisionDatabase(env,{transport=deploymentFetch}={}) {
  const origin=new URL(env.SOLVE_SUPABASE_URL);
  const local=env.SOLVE_RUNTIME==='development' && origin.origin==='http://127.0.0.1:54321';
  if(!local && origin.origin!=='https://intxefwzjkhysxoargll.supabase.co')throw new Error('O destino não é o Supabase autorizado da Solve.');
  if(![env.SOLVE_HUBSPOT_INBOX_ID,env.SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID,env.SOLVE_HUBSPOT_PORTAL_ID,env.SOLVE_HUBSPOT_APP_ID].every(x=>/^\d{1,32}$/.test(x||'')))throw new Error('Configure os IDs reais da caixa, canal, portal e app HubSpot.');
  if(!env.SOLVE_HUBSPOT_TOKEN?.trim())throw new Error('Configure SOLVE_HUBSPOT_TOKEN.');
  const headers=mesaServiceHeaders(env.SOLVE_SUPABASE_SERVICE_ROLE_KEY);
  const scope={p_org:env.SOLVE_SUPABASE_ORG_ID,p_connection:env.SOLVE_SUPABASE_CONNECTION_ID};
  async function rpc(name,input){
    const r=await transport(mesaRpcEndpoint(env.SOLVE_SUPABASE_URL,name),{method:'POST',headers,body:JSON.stringify({...scope,...input}),redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!r.ok){await r.body?.cancel();throw new Error('Provisionamento Supabase falhou em '+name+' (HTTP '+r.status+').');}return r.json();
  }
  await rpc('solve_mesa_enroll_v1',{});
  const store=createSupabaseStore({...env,SOLVE_SUPABASE_ENABLED:'true'},transport);
  const reference='env SOLVE_HUBSPOT_TOKEN sha256:'+createHash('sha256').update(env.SOLVE_HUBSPOT_TOKEN.trim()).digest('hex');
  let saved=await store.loadConfig();
  if(saved && (saved.token!==reference||saved.inboxId!==env.SOLVE_HUBSPOT_INBOX_ID||saved.channelAccountId!==env.SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID)) {
    throw new Error('A conexão ativa difere do deploy. Confira a rotação no painel antes de substituir o vínculo.');
  }
  saved??=await store.saveConfig({token:reference,inboxId:env.SOLVE_HUBSPOT_INBOX_ID,channelAccountId:env.SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID});
  await rpc('solve_mesa_mirror_write_v1',{p_action:'init',p_input:{version:saved.version,inboxId:saved.inboxId,
    channelAccountId:saved.channelAccountId,portal:env.SOLVE_HUBSPOT_PORTAL_ID,app:env.SOLVE_HUBSPOT_APP_ID}});
  return {version:saved.version};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const {version}=await provisionDatabase(process.env);
    if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,'mirror_version='+version+'\n');
    console.log('Cadastro Supabase e vínculo do espelho conferidos.');
  }catch(error){console.error(error.message);process.exitCode=1;}
}
