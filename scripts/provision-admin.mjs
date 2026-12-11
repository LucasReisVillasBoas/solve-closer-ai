import {pathToFileURL} from 'node:url';
import {mesaServiceHeaders} from '../server/supabase-store.mjs';
import {deploymentFetch} from './deployment-http.mjs';

export async function provisionAdmin(env,{transport=deploymentFetch}={}) {
  const email=env.SOLVE_ADMIN_EMAIL?.trim().toLowerCase();
  if(!email||!/^\S+@\S+\.\S+$/.test(email))throw new Error('Configure SOLVE_ADMIN_EMAIL para o administrador da mesa.');
  const local=env.SOLVE_RUNTIME==='development' && env.SOLVE_SUPABASE_URL==='http://127.0.0.1:54321';
  if(!local && env.SOLVE_SUPABASE_URL!=='https://intxefwzjkhysxoargll.supabase.co')throw new Error('Projeto de identidade divergente.');
  const headers=mesaServiceHeaders(env.SOLVE_SUPABASE_SERVICE_ROLE_KEY);
  async function call(path,method='GET',body) {
    const r=await transport(env.SOLVE_SUPABASE_URL+'/auth/v1/admin/'+path,{method,headers,redirect:'error',signal:AbortSignal.timeout(15000),
      ...(body?{body:JSON.stringify(body)}:{})});
    if(!r.ok){await r.body?.cancel();throw new Error('Cadastro do administrador falhou (HTTP '+r.status+').');}return r.json();
  }
  let user;
  for(let page=1;page<=1000;page++) {
    const result=await call('users?page='+page+'&per_page=100');
    if(!Array.isArray(result.users))throw new Error('Resposta de identidade inválida.');
    user=result.users.find(x=>x.email?.toLowerCase()===email);
    if(user || result.users.length<100)break;
    if(page===1000)throw new Error('Cadastro de identidades excedeu a janela de busca.');
  }
  if(user?.app_metadata?.solve_org_id && user.app_metadata.solve_org_id!==env.SOLVE_SUPABASE_ORG_ID)throw new Error('O administrador informado pertence a outra organização.');
  const metadata={...user?.app_metadata,solve_org_id:env.SOLVE_SUPABASE_ORG_ID,
    solve_connections:[...new Set([...(user?.app_metadata?.solve_connections||[]),env.SOLVE_SUPABASE_CONNECTION_ID])],
    solve_desk_role:'admin',solve_governance_role:'admin'};
  if(user)await call('users/'+user.id,'PUT',{app_metadata:metadata});
  else {
    const password=env.SOLVE_ADMIN_INITIAL_PASSWORD;
    if(!password||password.length<12)throw new Error('Defina SOLVE_ADMIN_INITIAL_PASSWORD com pelo menos 12 caracteres para criar o primeiro login.');
    await call('users','POST',{email,password,email_confirm:true,app_metadata:metadata});
  }
  console.log('Identidade administrativa da Solve conferida.');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  try{await provisionAdmin(process.env);}catch(error){console.error(error.message);process.exitCode=1;}
}
