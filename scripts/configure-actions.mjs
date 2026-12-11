import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {createServerEnvironment} from '../server/environment.mjs';
import {createLocalConnection} from '../server/local-connection.mjs';
import {checkSecretsAccess} from './github-secrets-access.mjs';

// Credenciais chegam pelo stdin do formulário local e ficam fora dos argumentos do processo.
const chunks=[];
for await(const chunk of process.stdin)chunks.push(chunk);
const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
const env={...createServerEnvironment('deploy',process.cwd())()};
if(env.SOLVE_SUPABASE_URL!=='https://intxefwzjkhysxoargll.supabase.co')throw new Error('Use as credenciais do projeto produtivo em .env.deploy.local para configurar o GitHub.');
const githubToken=input.githubToken?.trim();
if(!githubToken)throw new Error('Informe o token GitHub com acesso aos secrets do repositório.');
const saved=await createLocalConnection({SOLVE_CHECKPOINT_KEY:input.checkpointKey}).loadConfig();
if(!saved?.inboxId||!saved?.channelAccountId)throw new Error('Confira a configuração local do HubSpot antes de configurar o deploy.');
const source={SUPABASE_ACCESS_TOKEN:input.supabaseToken,SUPABASE_DB_PASSWORD:input.databasePassword,
  RENDER_API_KEY:input.renderKey,SOLVE_SUPABASE_SERVICE_ROLE_KEY:env.SOLVE_SUPABASE_SERVICE_ROLE_KEY,
  SOLVE_SUPABASE_ORG_ID:env.SOLVE_SUPABASE_ORG_ID,SOLVE_SUPABASE_CONNECTION_ID:env.SOLVE_SUPABASE_CONNECTION_ID,
  SOLVE_HUBSPOT_TOKEN:env.SOLVE_HUBSPOT_TOKEN,SOLVE_HUBSPOT_INBOX_ID:saved.inboxId,SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID:saved.channelAccountId,
  SOLVE_HUBSPOT_PORTAL_ID:'21589332',SOLVE_HUBSPOT_APP_ID:'65725591',
  SOLVE_G4OS_API_KEY:env.SOLVE_G4OS_API_KEY,SOLVE_ADMIN_EMAIL:input.adminEmail,SOLVE_ADMIN_INITIAL_PASSWORD:input.adminPassword,
  SOLVE_MIRROR_WORKER_SECRET:input.workerSecret};
for(const [key,value] of Object.entries(source))if(typeof value!=='string'||!value.trim()||/[\r\n]/.test(value))throw new Error('Preencha '+key+'.');
const repo='LucasReisVillasBoas/solve-closer-ai';
const windowsCli=join(process.env.LOCALAPPDATA||'','gh-cli','bin','gh.exe');
const githubCli=process.platform==='win32'&&existsSync(windowsCli)?windowsCli:'gh';
try {await checkSecretsAccess(githubToken,repo);}
catch(error){console.error(error.message);process.exit(1);}
for(const [name,value] of Object.entries(source)) {
  const result=spawnSync(githubCli,['secret','set',name,'--repo',repo],{input:value,encoding:'utf8',
    env:{...process.env,GH_TOKEN:githubToken},stdio:['pipe','pipe','pipe'],timeout:30000});
  if(result.status!==0)throw new Error('Não foi possível configurar '+name+'. Confira o acesso GitHub CLI.');
  console.log('Configurado '+name+'.');
}
console.log('Secrets configurados. Revise e envie o código testado para main para iniciar a publicação.');
