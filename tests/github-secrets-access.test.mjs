import test from 'node:test';
import assert from 'node:assert/strict';
import {checkSecretsAccess} from '../scripts/github-secrets-access.mjs';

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
  await checkSecretsAccess(token,repo,{transport:async()=>Response.json({key:'ficticia'})});
});
