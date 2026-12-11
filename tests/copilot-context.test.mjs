import assert from 'node:assert/strict';
import test from 'node:test';
import {createCopilotContext} from '../server/copilot-context.mjs';
import {loadHubSpotTurn} from '../server/hubspot-turn.mjs';

const scope={version:'33333333-3333-4333-8333-333333333333',inboxId:'12',channelAccountId:'34'};
const connection={...scope,token:'token_ficticio'};
const thread={id:'123',inboxId:'12',originalChannelAccountId:'34',status:'OPEN',latestMessageTimestamp:'2026-12-11T12:02:00Z'};
const message=(id,direction,extra={})=>({id,type:'MESSAGE',direction,channelAccountId:'34',conversationsThreadId:'123',
 createdAt:'2026-12-11T12:0'+id+':00Z',text:'Mensagem fictícia '+id,senders:[{actorId:direction==='OUTGOING'?'A-2':'V-1'}],...extra});
const entries=[message('0','OUTGOING'),message('1','INCOMING'),message('2','INCOMING'),message('3','OUTGOING')];

function sourceFixture() {
 let denied=false,mutated=false;const calls=[];
 const transport=async(url)=>{
   calls.push(url.pathname);
   if(denied)return new Response(null,{status:403});
   if(url.pathname.endsWith('/123'))return Response.json(thread);
   if(url.pathname.endsWith('/messages'))return Response.json({results:mutated?[...entries,message('4','INCOMING')]:entries});
   throw Error('Recurso inesperado');
 };
 return {transport,calls,deny:()=>{denied=true;},mutate:()=>{mutated=true;}};
}

test('recupera o bloco completo sem resposta futura nem nota e valida alterações na origem',async()=>{
 const fixture=sourceFixture();
 const context=await loadHubSpotTurn(connection,'123','2',fixture.transport);
 assert.deepEqual(context.turnMessageIds,['1','2']);
 assert.deepEqual(context.messages.map(m=>m.id),['0','1','2']);
 assert.equal(await context.valid(),true);fixture.mutate();assert.equal(await context.valid(),false);
 fixture.deny();await assert.rejects(context.valid(),{code:'access'});
});

test('leitura ao vivo reúne contestação e urgência atravessando lembrete pelo telefone do canal',async()=>{
 const reminder=message('2','OUTGOING',{text:'Olá! Não esquecemos o seu caso. Sua consultora já vai te atender por aqui. Obrigado pela paciência!',senders:[{deliveryIdentifier:{type:'HS_PHONE_NUMBER',value:'+5511999990000'}}]});
 const events=[entries[0],message('1','INCOMING',{text:'Por que recebi cobrança se estou em dia?'}),reminder,message('3','INCOMING',{text:'Estou com urgência por favor'})];
 const context=await loadHubSpotTurn(connection,'123','3',async url=>url.pathname.endsWith('/123')?Response.json(thread):Response.json({results:events}));
 assert.deepEqual(context.turnMessageIds,['1','3']);
 assert.equal(context.messages.find(message=>message.id==='2').automated,true);
 assert.equal(await context.valid(),true);
});

test('aceita identificadores opacos do HubSpot com dois-pontos e codifica chamadas de conteúdo original',async()=>{
 const id='msg:exemplo-1',paths=[];
 const transport=async(url)=>{
   paths.push(url.pathname);
   if(url.pathname.endsWith('/123'))return Response.json(thread);
   if(url.pathname.endsWith('/original-content'))return Response.json({text:'Conteúdo integral'});
   return Response.json({results:[entries[0],{...entries[1],id,truncationStatus:'TRUNCATED'}]});
 };
 const context=await loadHubSpotTurn(connection,'123',id,transport);
 assert.deepEqual(context.turnMessageIds,[id]);assert.equal(await context.valid(),true);
 assert.ok(paths.some(path=>path.endsWith('/msg%3Aexemplo-1/original-content')));
});

test('texto íntegro com anexo indisponível segue, texto truncado exige original e não inventa conteúdo',async()=>{
 const withFile=message('1','INCOMING',{attachments:[{fileId:'55',url:'https://invalid.test/a?signature=1'}]});
 let signature=1,original=false;
 const transport=async(url)=>url.pathname.endsWith('/123')?Response.json(thread):url.pathname.endsWith('/original-content')?
   Response.json(original?{text:'Texto completo fictício'}:{richText:'<p>não usar</p>'}):Response.json({results:[entries[0],{...withFile,attachments:[{fileId:'55',url:'https://invalid.test/a?signature='+signature++}]}]});
 const context=await loadHubSpotTurn(connection,'123','1',transport);
 assert.equal(context.messages.at(-1).hasAttachment,true);assert.equal(await context.valid(),true);
 withFile.truncationStatus='TRUNCATED';await assert.rejects(loadHubSpotTurn(connection,'123','1',transport),{code:'context_unavailable'});
 original=true;assert.equal((await loadHubSpotTurn(connection,'123','1',transport)).messages.at(-1).text,'Texto completo fictício');
});

test('continua paginação até a fronteira do bloco, recusa ciclo e pedido antigo do mesmo bloco',async()=>{
 let cycle=false;const calls=[];
 const transport=async(url)=>{
   if(url.pathname.endsWith('/123'))return Response.json(thread);
   if(url.pathname.includes('/actors/'))return Response.json({name:'Pessoa de teste'});
   const after=url.searchParams.get('after');calls.push(after);
   return Response.json(after?{results:[entries[0]],...(cycle?{paging:{next:{after:'older'}}}:{})}:
     {results:entries.slice(1,3),paging:{next:{after:'older'}}});
 };
 assert.deepEqual((await loadHubSpotTurn(connection,'123','2',transport)).turnMessageIds,['1','2']);
 assert.deepEqual(calls,[null,'older']);
 assert.deepEqual(await loadHubSpotTurn(connection,'123','1',transport),{superseded:true});
 cycle=true;await assert.rejects(loadHubSpotTurn(connection,'123','2',transport),{code:'context_unavailable'});
 const wrong=async()=>Response.json({...thread,inboxId:'99'});
 await assert.rejects(loadHubSpotTurn(connection,'123','2',wrong),{code:'access'});
});

test('autor do lembrete resolvido pela API de atores preserva o mesmo bloco',async()=>{
 const reminder=message('2','OUTGOING',{text:'Olá! Não esquecemos o seu caso. Sua consultora já vai te atender por aqui. Obrigado pela paciência!',senders:[{actorId:'A-99'}]});
 const events=[entries[0],entries[1],reminder,message('3','INCOMING',{text:'Estou com urgência'})];
 const context=await loadHubSpotTurn(connection,'123','3',async url=>url.pathname.endsWith('/123')?Response.json(thread):
  url.pathname.includes('/actors/')?Response.json({name:url.pathname.endsWith('/A-99')?'+5511999990000':'Pessoa de teste'}):Response.json({results:events}));
 assert.deepEqual(context.turnMessageIds,['1','3']);assert.equal(context.messages.find(message=>message.id==='2').automated,true);
});

test('revalida texto e exclusão em página antiga e o original de texto truncado',async()=>{
 let edited=false,deleted=false,original='Texto integral fictício';
 const target=message('1','INCOMING',{truncationStatus:'TRUNCATED'});
 const transport=async(url)=>{
   if(url.pathname.endsWith('/123'))return Response.json(thread);
   if(url.pathname.endsWith('/original-content'))return Response.json({text:original});
   if(!url.searchParams.has('after'))return Response.json({results:[entries[3]],paging:{next:{after:'older'}}});
   return Response.json({results:deleted?[entries[0]]:[entries[0],{...target,text:edited?'Editado':'Original'}]});
 };
 const context=await loadHubSpotTurn(connection,'123','1',transport);
 assert.equal(await context.valid(),true);
 edited=true;assert.equal(await context.valid(),false);edited=false;
 deleted=true;assert.equal(await context.valid(),false);deleted=false;
 original='Original corrigido';assert.equal(await context.valid(),false);
});

function resolverFixture() {
 let version=scope.version,denied=false,count=0;
 const activeScope=async()=>({...scope,version});
 const checkpoint={activeScope,activeConnection:async()=>({...connection,version})};
 const mirror={history:async()=>null,visible:async()=>denied?[]:['123'],ensureReference:async(s,t)=>{assert.equal(t.id,'123');return true;}};
 let release;const barrier=new Promise(resolve=>{release=resolve;});
 const resolve=createCopilotContext({mirror,checkpoint,transport:()=>{},loadTurn:async()=>{
   count++;await barrier;return {thread,messages:[],turnMessageIds:['2'],valid:async()=>true};
 }});
 return {resolve,mirror,release,count:()=>count,rotate:()=>{version='44444444-4444-4444-8444-444444444444';},deny:()=>{denied=true;}};
}

test('espelho ausente compartilha a recuperação e usa somente Supabase para guardar a referência',async()=>{
 const fixture=resolverFixture(),req={};
 const responses=await Promise.all([fixture.resolve(req,'123','2'),fixture.resolve(req,'123','2')]);
 assert.ok(responses.every(response=>response.pending));
 await new Promise(resolve=>setImmediate(resolve));assert.equal(fixture.count(),1);
 fixture.release();await fixture.resolve.close();
 const context=await fixture.resolve(req,'123','2');assert.deepEqual(context.mirrorScope,scope);assert.equal(await context.valid(),true);
 fixture.deny();assert.equal(await context.valid(),false);
});

test('rotação durante a recuperação impede vincular ou gerar orientação na conexão antiga',async()=>{
 const fixture=resolverFixture();await fixture.resolve({},'123','2');
 await new Promise(resolve=>setImmediate(resolve));fixture.rotate();fixture.release();await fixture.resolve.close();
 assert.equal((await fixture.resolve({},'123','2')).pending,true);
 await fixture.resolve.close();
});
