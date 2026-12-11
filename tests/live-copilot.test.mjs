import assert from 'node:assert/strict';
import {test} from 'node:test';
import {processLiveTurn} from '../server/live-copilot-worker.mjs';
import {mirrorTurn} from '../server/mirror-turn.mjs';
import {createAttachmentReader} from '../server/mirror-attachment.mjs';

const scope={version:'00000000-0000-4000-8000-000000000003',inboxId:'11',channelAccountId:'22'};
function fixture() {
  const messages=['out','in','note','in','in'].map((kind,i)=>({id:String(i),kind,text:'Teste '+i,
    author:kind==='in'?'Comprador':'Closer',createdAt:'2026-12-11T12:00:0'+i+'Z'}));
  const attempts=[];
  const mirror={history:async(_s,_t,after)=>after ? {messages:messages.slice(0,3),revision:'5'} :
    {messages:messages.slice(3),nextAfter:'mirror:middle',revision:'5'},
  run:async(_s,action,args)=>{
    if (action==='claim') return {threadId:'123',messageId:'4',lease:'lease1'};
    if (action==='lease') return true;
    attempts.push(args.result);
  }};
  return {messages,mirror,attempts};
}
test('três entradas entre páginas geram um turno confirmado, omitindo a nota privada',async()=>{
  const {mirror,attempts}=fixture();
  const result=await processLiveTurn({mirror,scope,forLiveTurn:async(t,id,history)=>{
    assert.equal(t,'123');assert.equal(id,'4');assert.equal(await history.valid(),true);
    assert.deepEqual(history.turnMessageIds,['1','3','4']);assert.deepEqual(history.messages.map(m=>m.id),['0','1','3','4']);
  }});
  assert.equal(result,'complete');assert.deepEqual(attempts,['complete']);
});
test('lacuna, resposta de closer e ausência de evento deixam o modelo ocioso',async()=>{
  const {mirror,messages}=fixture();
  const fn=()=>processLiveTurn({mirror,scope,forLiveTurn:()=>assert.fail('Chamada indevida')});
  messages.push({...messages[0],id:'5',createdAt:'2026-12-11T12:00:05Z'});
  assert.equal(await fn(),'superseded');
  mirror.history=async()=>({coverage:{complete:false}});
  assert.equal(await fn(),'context_pending');
  mirror.run=async()=>null;
  assert.equal(await fn(),'idle');
});
test('mudança de revisão entre páginas exige reler o contexto',async()=>{
  const {mirror}=fixture();
  const history=mirror.history;
  mirror.history=async(...args)=>({...await history(...args),revision:args[2]?'6':'5'});
  await assert.rejects(mirrorTurn(mirror,scope,'123','4'),{code:'changed'});
});
test('falha de modelo guarda erro estável e mantém as mensagens',async()=>{
  const {mirror,messages,attempts}=fixture();
  assert.equal(await processLiveTurn({mirror,scope,forLiveTurn:async()=>{throw Object.assign(new Error('privado'),{code:'model_output'});}}),'model_output');
  assert.deepEqual(attempts,['model_output']);assert.equal(messages.length,5);
});
test('anexo registrado expira em 30s e só redireciona após confirmar de novo o escopo',async()=>{
  const object=scope.version+'/'+'a'.repeat(64);
  const env={SOLVE_SUPABASE_URL:'http://localhost:54321',SOLVE_SUPABASE_SERVICE_ROLE_KEY:'sb_secret_exemplo'};
  let active=true,revoke=false,signatures=0;
  const middleware=createAttachmentReader({env,activeScope:async()=>scope,mirror:{attachment:async()=>active?{status:'stored',object}:null},
    transport:async(url,init)=>{
      signatures++;assert.deepEqual(JSON.parse(init.body),{expiresIn:30});assert.ok(url.pathname.endsWith(object));
      if (revoke) active=false;
      return Response.json({signedURL:'/object/sign/solve-mirror-private/'+object+'?token=ficticio'});
    }});
  const req={url:'/api/hubspot/threads/123/messages/m4/attachments/55',method:'GET',socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1'}};
  const request=async()=>{const res={writeHead(status,headers){this.status=status;this.headers=headers;return this;},end(){}};
    await middleware(req,res,()=>assert.fail());return res;};
  const ok=await request();assert.equal(ok.status,302);assert.match(ok.headers.Location,/^http:\/\/localhost:54321\/storage\/v1\/object\/sign\//);
  revoke=true;assert.equal((await request()).status,403);
  assert.equal((await request()).status,404);assert.equal(signatures,2);
});
