import {mesaRpcEndpoint,mesaServiceHeaders} from '../server/supabase-store.mjs';
import {deploymentFetch} from './deployment-http.mjs';

const base=process.env.SOLVE_SUPABASE_URL,key=process.env.SOLVE_MIRROR_WORKER_SECRET;
if(base!=='https://intxefwzjkhysxoargll.supabase.co'||!key||key.length<32)throw new Error('Confira o projeto e o segredo do consumidor.');
const response=await deploymentFetch(mesaRpcEndpoint(base,'solve_mesa_schedule_v1'),{method:'POST',
  headers:mesaServiceHeaders(process.env.SOLVE_SUPABASE_SERVICE_ROLE_KEY),redirect:'error',signal:AbortSignal.timeout(15000),
  body:JSON.stringify({p_url:base+'/functions/v1/solve-mirror-worker',p_secret:key})});
if(!response.ok || await response.json()!==true)throw new Error('Não foi possível configurar o agendamento no Supabase.');
console.log('Agendamento da captura configurado no Supabase.');
