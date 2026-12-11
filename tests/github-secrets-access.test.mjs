import test from 'node:test';
import assert from 'node:assert/strict';
import {checkSecretsAccess} from '../scripts/github-secrets-access.mjs';
import {configureGithubSecrets} from '../scripts/github-secrets.mjs';
import sodium from 'libsodium-wrappers';

const token='github_pat_APENAS_FICTICIO',repo='LucasReisVillasBoas/solve-closer-ai';
test('403 identifica a permissão de secrets sem divulgar o token ou o corpo remoto',async()=>{
  await assert.rejects(checkSecretsAccess(token,repo,{transport:async()=>new Response(token,{status:403})}),error=>{
    assert.match(error.message,/Secrets > Read and write/);
    assert.match(error.message,/HTTP 403/);
    assert.ok(!error.message.includes(token));return true;
  });
});
test('autenticação, repositório e falha transitória exigem recuperações diferentes',async()=>{
  for(const [status,match] of [[401,/expirou/],[404,/Repository access/],[429,/limite de chamadas/]])
    await assert.rejects(checkSecretsAccess(token,repo,{transport:async()=>new Response(null,{status})}),match);
  await assert.rejects(checkSecretsAccess(token,repo,{transport:async()=>{throw Error(token);}}),error=>{
    assert.match(error.message,/conectar ao GitHub/);assert.ok(!error.message.includes(token));return true;
  });
  await checkSecretsAccess(token,repo,{transport:async()=>Response.json({key:'ficticia',key_id:'1'})});
});

test('secrets seguem criptografados e uma repetição conserva os nomes dos destinos',async()=>{
  await sodium.ready;
  const pair=sodium.crypto_box_keypair(),saved=[];
  const values={SOLVE_TEST:'valor-ficticio-ç',SOLVE_OTHER:'outra chave ficticia'};
  const transport=async(url,init)=>{
    if(!init?.method)return Response.json({key_id:'key-ficticia',key:sodium.to_base64(pair.publicKey,sodium.base64_variants.ORIGINAL)});
    assert.equal(init.method,'PUT');assert.equal(init.headers.Authorization,'Bearer '+token);
    const body=JSON.parse(init.body),name=String(url).split('/').at(-1);
    assert.equal(body.key_id,'key-ficticia');assert.ok(!init.body.includes(values[name]));
    const opened=sodium.crypto_box_seal_open(sodium.from_base64(body.encrypted_value,sodium.base64_variants.ORIGINAL),pair.publicKey,pair.privateKey);
    assert.equal(sodium.to_string(opened),values[name]);saved.push(name);
    return new Response(null,{status:204});
  };
  assert.equal((await configureGithubSecrets(token,repo,values,{transport})).count,2);
  await configureGithubSecrets(token,repo,values,{transport});
  assert.deepEqual(saved,['SOLVE_TEST','SOLVE_OTHER','SOLVE_TEST','SOLVE_OTHER']);
  await assert.rejects(configureGithubSecrets(token,repo,values,{transport:async(url,init)=>init?.method?
    new Response(token,{status:403}):transport(url,init)}),error=>{
      assert.match(error.message,/Read and write/);assert.ok(!error.message.includes(token));return true;
    });
});
