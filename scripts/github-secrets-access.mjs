import {deploymentFetch} from './deployment-http.mjs';

export async function checkSecretsAccess(token,repo,{transport=deploymentFetch}={}) {
  if(!token?.trim() || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))throw new Error('Confira o token e o repositório GitHub.');
  let response;
  try {
    response=await transport('https://api.github.com/repos/'+repo+'/actions/secrets/public-key',{
      headers:{Authorization:'Bearer '+token.trim(),Accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(15000)});
  }catch{throw new Error('Não foi possível conectar ao GitHub. Confira a rede antes de repetir.');}
  if(response.ok){
    const key=await response.json().catch(()=>null);
    if(typeof key?.key_id!=='string'||typeof key?.key!=='string')throw new Error('O GitHub não retornou a chave pública dos secrets.');
    return {keyId:key.key_id,publicKey:key.key};
  }
  await response.body?.cancel();
  if(response.status===401)throw new Error('GitHub HTTP 401. Confira se o token foi revogado ou expirou.');
  if(response.status===404)throw new Error('GitHub HTTP 404. Em Repository access do token, selecione '+repo+'.');
  if(response.status===403 && response.headers.get('x-ratelimit-remaining')!=='0')throw new Error(
    'GitHub HTTP 403. Edite o token em https://github.com/settings/personal-access-tokens e habilite Repository permissions > Secrets > Read and write para '+repo+'. Depois repita a configuração com os acessos salvos.');
  if(response.status===429 || response.headers.get('x-ratelimit-remaining')==='0')throw new Error('O GitHub atingiu o limite de chamadas. Aguarde antes de repetir.');
  throw new Error('GitHub HTTP '+response.status+'. A configuração de secrets foi interrompida.');
}
