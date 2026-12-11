import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {renderApi,waitForDeploy} from './render-api.mjs';
import {configureRender} from './configure-render.mjs';
import {deploymentFetch} from './deployment-http.mjs';

export async function deployRender(env,{transport=deploymentFetch,delay=pause,api=renderApi(env.RENDER_API_KEY,transport)}={}) {
  const sha=env.SOLVE_RELEASE_SHA;
  if(!/^[a-f0-9]{40}$/.test(sha||''))throw new Error('SHA de publicação inválido.');
  if(env.GITHUB_ACTIONS==='true') {
    const response=await transport('https://api.github.com/repos/LucasReisVillasBoas/solve-closer-ai/commits/main',{
      headers:{Authorization:'Bearer '+env.GITHUB_TOKEN,Accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw new Error('Não foi possível confirmar a revisão atual de main.');
    if((await response.json()).sha!==sha)throw new Error('Main avançou. A revisão mais recente deve ser publicada.');
  }
  const target=await configureRender(env,{api});
  const started=await api('/services/'+target.serviceId+'/deploys','POST',{commitId:sha,clearCache:'do_not_clear'});
  const deploy=started.deploy??started;
  if(!deploy.id)throw new Error('O Render não informou o ID da publicação.');
  await waitForDeploy(api,target.serviceId,deploy.id,sha,{delay});
  const end=Date.now()+120000;
  while(Date.now()<end) {
    try {
      const response=await transport(target.url+'/healthz',{redirect:'error',signal:AbortSignal.timeout(15000),cache:'no-store'});
      const body=await response.json();
      if(response.ok && (body.sha??body.release)===sha)return target;
    }catch{/* O serviço pode estar trocando a instância. */}
    await delay(5000);
  }
  throw new Error('O healthcheck não confirmou a revisão publicada.');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {const result=await deployRender(process.env);console.log('Publicação verificada: '+result.url);}
  catch(error){console.error(error.message);process.exitCode=1;}
}
