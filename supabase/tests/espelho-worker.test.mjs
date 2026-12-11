import assert from 'node:assert/strict';
import test from 'node:test';
import {createHmac} from 'node:crypto';
import {batch,receive,sha,verifySignature} from '../functions/_shared/mirror-signature.mjs';
import {executeJob} from '../functions/_shared/mirror-worker.mjs';

const cfg={app:'44',portal:'33',secret:'ficticio',signatureVersion:'v3',publicUrl:'https://example.test/functions/v1/test',
  token:'token-ficticio',inboxId:'11',channelAccountId:'22',version:'00000000-0000-4000-8000-000000000003'};
const e={appId:44,portalId:33,eventId:1,subscriptionId:2,subscriptionType:'conversation.newMessage',occurredAt:1000,objectId:101,messageId:'m1'};
const raw=JSON.stringify([e]);const now=Date.now();
function req(body=raw,ts=now){const signature=createHmac('sha256',cfg.secret).update('POST'+cfg.publicUrl+body+ts).digest('base64');
 return new Request(cfg.publicUrl,{method:'POST',body,headers:{'x-hubspot-signature-v3':signature,'x-hubspot-request-timestamp':String(ts)}});}
test('assina bytes originais, fixa versão e instalação, exige gravação antes de confirmar',async()=>{
 assert.ok(verifySignature(req(),Buffer.from(raw),cfg,now));
 assert.equal(verifySignature(req(),Buffer.from(raw+' '),cfg,now),false);
 assert.equal(verifySignature(req(raw,now-301000),Buffer.from(raw),cfg,now),false);
 for(const version of ['v1','v2']){
   const signature=sha(cfg.secret+(version==='v2'?'POST'+cfg.publicUrl:'')+raw);
   const legacy=new Request(cfg.publicUrl,{method:'POST',headers:{'x-hubspot-signature':signature,'x-hubspot-signature-version':version}});
   assert.ok(verifySignature(legacy,Buffer.from(raw),{...cfg,signatureVersion:version}));
   assert.equal(verifySignature(legacy,Buffer.from(raw),cfg),false,'A versão instalada impede downgrade.');
 }
 assert.throws(()=>batch(JSON.stringify([{...e,portalId:9}]),cfg));
 const keys=batch(JSON.stringify([e,{...e,attemptNumber:2},{...e,objectId:102}]),cfg).map(v=>v.key);
 assert.equal(keys[0],keys[1]);assert.notEqual(keys[1],keys[2]);
 assert.equal((await receive(req(),cfg,async()=>{throw Error('db');})).status,503);
 let saved=false;assert.equal((await receive(req(),cfg,async()=>{saved=true;})).status,204);assert.ok(saved);
});
const job={id:'1',threadId:'101',lease:'demo',kind:'refresh',checkpoint:{}};
const thread={id:'101',inboxId:'11',originalChannelAccountId:'22',assignedTo:'A-8',createdAt:'2026-01-01T00:00:00Z',status:'OPEN'};
function harness(upstream){
 const calls=[],writes=[],bytes=new Map();
 return {calls,writes,bytes,deps:{write:async(op,v)=>{writes.push([op,v]);return op==='reserve_media'?v.path:true;},
 fetchImpl:async(url,init)=>{calls.push([url.href,init.headers]);return upstream(url,init);},
 storeStream:async(key,stream)=>bytes.set(key,Buffer.from(await new Response(stream).arrayBuffer())),
 copyStream:async(from,to)=>bytes.set(to,bytes.get(from))}};
}

test('sincroniza IDs opacos com dois-pontos sem rejeitar a conversa inteira',async()=>{
 const m={id:'msg:exemplo-1',createdAt:thread.createdAt,channelAccountId:'22',type:'MESSAGE',direction:'INCOMING',text:'Texto fictício',senders:[{name:'Teste'}]};
 const h=harness(url=>url.pathname.endsWith('/101')?Response.json(thread):Response.json({results:[m]}));
 await executeJob(job,cfg,h.deps);
 assert.equal(h.writes.find(([op])=>op==='page')[1].messages[0].projection.id,m.id);
 assert.equal(batch(JSON.stringify([{...e,messageId:m.id}]),cfg)[0].messageId,m.id);
});

test('espelho marca o lembrete do número WhatsApp como automático sem depender de ator de bot',async()=>{
 const m={id:'reminder:1',createdAt:thread.createdAt,channelAccountId:'22',type:'MESSAGE',direction:'OUTGOING',
  text:'Olá! Não esquecemos o seu caso. Sua consultora já vai te atender por aqui. Obrigado pela paciência!',senders:[{deliveryIdentifier:{type:'HS_PHONE_NUMBER',value:'+5511999990000'}}]};
 const h=harness(url=>url.pathname.endsWith('/101')?Response.json(thread):Response.json({results:[m]}));
 await executeJob(job,cfg,h.deps);
 assert.equal(h.writes.find(([op])=>op==='page')[1].messages[0].projection.automated,true);
});

test('anexo sem legenda preserva os dados brutos e guarda projeção legível',async()=>{
 const m={id:'anexo:1',createdAt:thread.createdAt,channelAccountId:'22',type:'MESSAGE',direction:'INCOMING',
  text:'  \n ',attachments:[{type:'IMAGE'}],senders:[{name:'Pessoa de teste'}]};
 const h=harness(url=>url.pathname.endsWith('/101')?Response.json(thread):Response.json({results:[m]}));
 await executeJob(job,cfg,h.deps);
 const saved=h.writes.find(([op])=>op==='page')[1].messages[0];
 assert.equal(saved.raw.text,m.text);assert.equal(saved.projection.text,'Mensagem com anexo');
 assert.ok(saved.projection.attachments.length>0);
});
test('consulta somente a thread autorizada, guarda original, nota e mídia integral e registra transporte sem conteúdo',async()=>{
 const m={id:'m1',createdAt:thread.createdAt,channelAccountId:'22',type:'COMMENT',senders:[{name:'Teste'}],
   text:'parcial',truncationStatus:'TRUNCATED',attachments:[{type:'FILE',fileId:123,name:'demo.pdf'}]};
 const h=harness((url,init)=>{
  if(url.hostname!=='api.hubapi.com'){assert.equal(init.headers.Authorization,undefined);return new Response('midia');}
  assert.equal(init.headers.Authorization,'Bearer '+cfg.token);
  if(url.pathname.endsWith('/101'))return Response.json(thread);
  if(url.pathname.endsWith('original-content'))return Response.json({text:'conteúdo completo',richText:'<p>conteúdo completo</p>'});
  if(url.pathname.endsWith('signed-url'))return Response.json({url:'https://f.hubspotusercontent40.net/demo?token=ficticio',size:5});
  return Response.json({results:[m,{...m,id:'fora',channelAccountId:'outro'}]});
 });
 await executeJob(job,cfg,h.deps);
 const page=h.writes.find(([k])=>k==='page')[1];
 assert.equal(page.messages.length,1);
 assert.equal(page.messages[0].projection.text,'conteúdo completo');assert.equal(page.messages[0].projection.kind,'note');
 const file=page.messages[0].media[0];assert.equal(file.sha256,sha('midia'));assert.equal(h.bytes.get(file.object).toString(),'midia');
 assert.equal(page.messages[0].projection.attachments[0].object,undefined);
 const logs=h.writes.filter(([k])=>k==='transport');assert.equal(logs.length,h.calls.length*2);
 assert.ok(!JSON.stringify(logs).includes('parcial'));assert.ok(!JSON.stringify(h.writes).includes('token=ficticio'));
});
test('nega caixa divergente antes de ler conteúdo, repete 429 e mensagem ainda invisível',async()=>{
 const out=harness(()=>Response.json({...thread,inboxId:'outra'}));await executeJob(job,cfg,out.deps);
 assert.equal(out.calls.length,1);assert.equal(out.writes.at(-1)[0],'remove');
 const rate=harness(()=>new Response(null,{status:429,headers:{'Retry-After':'72'}}));
 await assert.rejects(executeJob(job,cfg,rate.deps),{code:'rate',wait:72});
 const delayed=harness(url=>url.pathname.endsWith('/101')?Response.json(thread):new Response(null,{status:404}));
 await assert.rejects(executeJob({...job,kind:'live',event:{messageId:'m1'}},cfg,delayed.deps),{code:'not_visible'});
});
test('varredura ordenada por ID preserva top de atividade e checkpoint sem perder empates',async()=>{
 const h=harness(()=>Response.json({results:[{...thread,id:'102',latestMessageTimestamp:thread.createdAt}],paging:{next:{after:'next'}}}));
 await executeJob({...job,kind:'catalog',checkpoint:{top:[{id:'99',time:thread.createdAt}]}},cfg,h.deps);
 const cp=h.writes.at(-1)[1].next;assert.equal(cp.after,'next');assert.equal(cp.top.length,2);
 const h2=harness(()=>Response.json({results:[],paging:{next:{after:'next'}}}));
 await assert.rejects(executeJob({...job,kind:'catalog',checkpoint:cp},cfg,h2.deps),{code:'cycle'});
});
