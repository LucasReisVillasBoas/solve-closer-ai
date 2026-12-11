import {spawnSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {randomBytes} from 'node:crypto';
import {createServerEnvironment} from '../server/environment.mjs';
import {provisionDatabase} from './provision-database.mjs';
import {provisionAdmin} from './provision-admin.mjs';
import {deploymentFetch} from './deployment-http.mjs';

function cli(args) {
  const result=spawnSync('supabase',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  if(result.status!==0)throw new Error('Supabase local indisponível. Confira a CLI e o Docker Engine.');
  return result.stdout;
}
const base=createServerEnvironment('development',process.cwd())();
cli(['start']);
cli(['migration','up','--local']);
const status=parseEnv(cli(['status','-o','env']));
if(status.API_URL!=='http://127.0.0.1:54321')throw new Error('O comando local recusou um destino externo.');
let inbox=base.SOLVE_HUBSPOT_INBOX_ID,channel=base.SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID;
if(!inbox||!channel) {
  // Lê apenas a seleção da mesa existente, que não devolve a credencial.
  try {
    const response=await deploymentFetch('http://127.0.0.1:4175/api/config/hubspot');
    if(response.ok){const selected=await response.json();inbox=selected.inboxId;channel=selected.channelAccountId;}
  }catch{/* Configuração explícita é aceita quando a mesa está desligada. */}
}
const settings={...base,SOLVE_RUNTIME:'development',SOLVE_STORAGE:'supabase',SOLVE_SUPABASE_URL:status.API_URL,
  SOLVE_SUPABASE_SERVICE_ROLE_KEY:status.SERVICE_ROLE_KEY,SOLVE_SUPABASE_ENABLED:'true',SOLVE_GOVERNANCE_SUPABASE_ENABLED:'true',
  SOLVE_GOVERNANCE_AUTH:'supabase',SOLVE_GOVERNANCE_ENVIRONMENT:'development',SOLVE_GOVERNANCE_PROJECT_REF:'intxefwzjkhysxoargll',
  SOLVE_SUPABASE_ORG_ID:'11111111-1111-4111-8111-111111111111',SOLVE_SUPABASE_CONNECTION_ID:'22222222-2222-4222-8222-222222222222',
  SOLVE_MIRROR_ENABLED:'true',SOLVE_MIRROR_PROJECT_REF:'intxefwzjkhysxoargll',SOLVE_HUBSPOT_INBOX_ID:inbox,SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID:channel,
  SOLVE_HUBSPOT_PORTAL_ID:base.SOLVE_HUBSPOT_PORTAL_ID||'21589332',SOLVE_HUBSPOT_APP_ID:base.SOLVE_HUBSPOT_APP_ID||'65725591',
  SOLVE_MIRROR_WORKER_SECRET:base.SOLVE_MIRROR_WORKER_SECRET||randomBytes(32).toString('base64url')};
const {version}=await provisionDatabase(settings);
settings.SOLVE_MIRROR_VERSION=version;
await provisionAdmin(settings);
const keys=Object.keys(settings).filter(key=>key.startsWith('SOLVE_') && key!=='SOLVE_CHECKPOINT_KEY');
await writeFile('.env.development.local',keys.map(key=>key+'='+JSON.stringify(settings[key])).join('\n')+'\n',{mode:0o600});
const functions=keys.filter(key=>!['SOLVE_SUPABASE_SERVICE_ROLE_KEY','SOLVE_G4OS_API_KEY','SOLVE_ADMIN_INITIAL_PASSWORD'].includes(key))
  .map(key=>key+'='+JSON.stringify(settings[key])).join('\n')+'\n';
await writeFile('.local/functions-local.env',functions,{mode:0o600});
console.log('Supabase local configurado. Execute npm run dev e, em outro terminal, supabase functions serve --env-file .local/functions-local.env.');
