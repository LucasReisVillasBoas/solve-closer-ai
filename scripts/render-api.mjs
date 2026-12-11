import {setTimeout as pause} from 'node:timers/promises';
import {deploymentFetch} from './deployment-http.mjs';

export function renderApi(key, transport=deploymentFetch) {
  if (!key?.trim() || /\s/.test(key)) throw new Error('Configure RENDER_API_KEY.');
  return async (path,method='GET',body) => {
    if (!/^\/services(?:[/?]|$)|^\/owners(?:[/?]|$)/.test(path)) throw new Error('Operação Render inválida.');
    const response=await transport('https://api.render.com/v1'+path,{method,redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json',Accept:'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    if (!response.ok) {await response.body?.cancel();throw new Error('Render retornou HTTP '+response.status+'. Confira o acesso e a configuração.');}
    if(response.status===204)return null;
    const content=await response.text();
    if(!content.trim())return null;
    try{return JSON.parse(content);}catch{throw new Error('O Render retornou uma resposta inválida (HTTP '+response.status+').');}
  };
}

export async function waitForDeploy(api,serviceId,deployId,sha,{timeoutMs=20*60000,delay=pause}={}) {
  const start=Date.now();
  while(Date.now()-start<timeoutMs) {
    const deploy=await api('/services/'+serviceId+'/deploys/'+deployId);
    if (deploy.commit?.id && deploy.commit.id!==sha) throw new Error('O deploy contém outra revisão.');
    if (deploy.status==='live') {
      if (deploy.commit?.id!==sha) throw new Error('O Render não confirmou o SHA publicado.');
      return deploy;
    }
    if (['build_failed','update_failed','pre_deploy_failed','canceled','deactivated'].includes(deploy.status)) throw new Error('Publicação Render falhou: '+deploy.status);
    await delay(10000);
  }
  throw new Error('Tempo de publicação excedido. Confira o painel do Render antes de repetir.');
}
