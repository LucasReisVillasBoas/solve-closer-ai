import {readdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {deploymentFetch} from './deployment-http.mjs';

// Reviewed adjacent schema history; this pair lacks the usual v2_test_ name prefix.
// Only comment-only references are generated, never the remote SQL statements.
const reviewedExternal=new Map([['20261211141222','sales_copilot_tool_memory']]);

// O projeto é compartilhado com a área v2-test. Seus registros já aplicados são
// referências de histórico para o CLI. O arquivo transitório contém só comentário.
export async function reconcileMigrations(env,{directory=resolve('supabase/migrations'),transport=deploymentFetch}={}) {
  if(!env.SUPABASE_ACCESS_TOKEN?.trim())throw new Error('Configure SUPABASE_ACCESS_TOKEN.');
  const response=await transport('https://api.supabase.com/v1/projects/intxefwzjkhysxoargll/database/query',{
    method:'POST',headers:{Authorization:'Bearer '+env.SUPABASE_ACCESS_TOKEN,'Content-Type':'application/json'},
    body:JSON.stringify({query:'select version,name from supabase_migrations.schema_migrations order by version'}),
    redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!response.ok){await response.body?.cancel();throw new Error('Falha ao conferir histórico Supabase (HTTP '+response.status+').');}
  let rows;
  try {rows=await response.json();}catch {throw new Error('Histórico Supabase inválido.');}
  if(!Array.isArray(rows))throw new Error('Histórico Supabase inválido.');
  const present=new Set((await readdir(directory)).map(file=>/^(\d+)_.*\.sql$/.exec(file)?.[1]).filter(Boolean));
  const missing=rows.filter(row=>!present.has(row.version));
  for(const row of missing) {
    const reviewed=reviewedExternal.has(row.version) && reviewedExternal.get(row.version)===row.name;
    if(typeof row.name!=='string' || !/^\d{12,20}$/.test(row.version)||(!/^v2_test_[a-z0-9_]{1,100}$/.test(row.name) && !reviewed))
      throw new Error('Há uma migração fora do histórico da mesa. Atualize o repositório antes de publicar.');
  }
  for(const row of missing) {
    const path=join(directory,row.version+'_'+row.name+'.sql');
    await writeFile(path,'-- Registro já aplicado pela área v2-test: '+row.version+' '+row.name+'.\n',{flag:'wx'});
    console.log('Histórico externo conferido: '+row.version+' '+row.name+'.');
  }
  return {externalReferences:missing.length};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {await reconcileMigrations(process.env);}catch(error){console.error(error.message);process.exitCode=1;}
}
