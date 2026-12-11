import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const fields=['SOLVE_SUPABASE_ORG_ID','SOLVE_SUPABASE_CONNECTION_ID','SOLVE_HUBSPOT_TOKEN','SOLVE_HUBSPOT_INBOX_ID',
  'SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID','SOLVE_HUBSPOT_PORTAL_ID','SOLVE_HUBSPOT_APP_ID','SOLVE_MIRROR_VERSION',
  'SOLVE_MIRROR_WORKER_SECRET','SOLVE_WEBHOOK_PUBLIC_URL','SOLVE_WEBHOOK_SIGNATURE_VERSION'];
const values=fields.map(key=>{
  const value=process.env[key];if(!value||/[\r\n]/.test(value))throw new Error('Configure '+key+'.');return key+'='+JSON.stringify(value);
});
if(process.env.SOLVE_HUBSPOT_CLIENT_SECRET)values.push('SOLVE_HUBSPOT_CLIENT_SECRET='+JSON.stringify(process.env.SOLVE_HUBSPOT_CLIENT_SECRET));
const directory=await mkdtemp(join(tmpdir(),'solve-functions-'));
try {
  const file=join(directory,'secrets.env');
  await writeFile(file,values.join('\n')+'\n',{mode:0o600});
  const result=spawnSync('supabase',['secrets','set','--project-ref','intxefwzjkhysxoargll','--env-file',file],{stdio:['ignore','pipe','pipe']});
  if(result.status!==0)throw new Error('Falha ao configurar os secrets das funções. Confira a credencial administrativa.');
  console.log('Secrets das funções configurados.');
}finally{await rm(directory,{recursive:true,force:true});}
