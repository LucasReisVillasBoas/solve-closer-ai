const base=process.env.SOLVE_SUPABASE_URL,key=process.env.SOLVE_MIRROR_WORKER_SECRET;
const local=process.env.SOLVE_RUNTIME==='development' && base==='http://127.0.0.1:54321';
if((!local&&base!=='https://intxefwzjkhysxoargll.supabase.co')||!key||key.length<32)throw new Error('Confira o projeto e o secret do consumidor.');
let total=0;
for(let i=0;i<(process.argv.includes('--initial')?12:3);i++) {
  const response=await deploymentFetch(base+'/functions/v1/solve-mirror-worker',{method:'POST',redirect:'error',
    headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(60000)});
  if(!response.ok){await response.body?.cancel();throw new Error('Sincronização falhou (HTTP '+response.status+').');}
  const result=await response.json();
  if(!Number.isInteger(result.processed)||result.processed<0)throw new Error('Resultado de sincronização inválido.');
  total+=result.processed;
  if(result.processed===0)break;
}
console.log('Sincronização concluída. Trabalhos processados: '+total+'.');
import {deploymentFetch} from './deployment-http.mjs';
