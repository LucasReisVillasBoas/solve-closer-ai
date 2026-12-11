import {pathToFileURL} from 'node:url';

export function checkProductionEnv(env) {
  const required=['SUPABASE_ACCESS_TOKEN','SUPABASE_DB_PASSWORD','RENDER_API_KEY','SOLVE_SUPABASE_SERVICE_ROLE_KEY',
    'SOLVE_SUPABASE_ORG_ID','SOLVE_SUPABASE_CONNECTION_ID','SOLVE_HUBSPOT_TOKEN','SOLVE_HUBSPOT_INBOX_ID',
    'SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID','SOLVE_HUBSPOT_PORTAL_ID','SOLVE_HUBSPOT_APP_ID','SOLVE_MIRROR_WORKER_SECRET','SOLVE_G4OS_API_KEY','SOLVE_ADMIN_EMAIL'];
  for(const key of required) if(!env[key]?.trim() || /[\r\n]/.test(env[key]))throw new Error('Configure o secret '+key+' antes de publicar.');
  if(env.SOLVE_MIRROR_WORKER_SECRET.length<32)throw new Error('SOLVE_MIRROR_WORKER_SECRET precisa ter pelo menos 32 caracteres.');
  for(const key of ['SOLVE_SUPABASE_ORG_ID','SOLVE_SUPABASE_CONNECTION_ID'])if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(env[key]))throw new Error('Confira '+key+'.');
  for(const key of ['SOLVE_HUBSPOT_INBOX_ID','SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID','SOLVE_HUBSPOT_PORTAL_ID','SOLVE_HUBSPOT_APP_ID'])if(!/^\d{1,32}$/.test(env[key]))throw new Error('Confira '+key+'.');
  if(env.SOLVE_SUPABASE_URL!=='https://intxefwzjkhysxoargll.supabase.co')throw new Error('Projeto Supabase divergente.');
  if(!/^[a-f0-9]{40}$/.test(env.SOLVE_RELEASE_SHA||''))throw new Error('SHA completo ausente.');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {checkProductionEnv(process.env);console.log('Configuração necessária presente.');}
  catch(error){console.error(error.message);process.exitCode=1;}
}
