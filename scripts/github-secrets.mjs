import sodium from 'libsodium-wrappers';
import {checkSecretsAccess} from './github-secrets-access.mjs';
import {deploymentFetch} from './deployment-http.mjs';

export async function configureGithubSecrets(token,repo,values,{transport=deploymentFetch,onSaved=()=>{}}={}) {
  const entries=Object.entries(values);
  if(entries.some(([name,value])=>!/^[A-Z][A-Z0-9_]*$/.test(name)||typeof value!=='string'||!value))throw new Error('Secret GitHub inválido.');
  const {keyId,publicKey}=await checkSecretsAccess(token,repo,{transport});
  await sodium.ready;
  let encryptionKey;
  try {encryptionKey=sodium.from_base64(publicKey,sodium.base64_variants.ORIGINAL);}catch{throw new Error('A chave pública GitHub é inválida.');}
  if(encryptionKey.length!==sodium.crypto_box_PUBLICKEYBYTES)throw new Error('A chave pública GitHub é inválida.');
  for(const [name,value] of entries) {
    const plain=sodium.from_string(value);
    let encrypted;
    try {encrypted=sodium.to_base64(sodium.crypto_box_seal(plain,encryptionKey),sodium.base64_variants.ORIGINAL);}
    finally {sodium.memzero(plain);}
    let response;
    try {
      response=await transport('https://api.github.com/repos/'+repo+'/actions/secrets/'+name,{
        method:'PUT',redirect:'error',signal:AbortSignal.timeout(30000),
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/vnd.github+json'},
        body:JSON.stringify({key_id:keyId,encrypted_value:encrypted})});
    }catch{throw new Error('Falha de conexão ao cadastrar '+name+'. Repita com os acessos salvos.');}
    await response.body?.cancel();
    if(!response.ok)throw new Error('GitHub HTTP '+response.status+' ao cadastrar '+name+'. Confira Secrets → Read and write e repita com os acessos salvos.');
    onSaved(name);
  }
  return {count:entries.length};
}
