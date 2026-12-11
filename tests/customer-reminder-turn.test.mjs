import assert from 'node:assert/strict';
import test from 'node:test';
import {customerTurns,isCloserReply,isAutomatedOutgoing} from '../shared/customer-turns.mjs';
import {conversationPrefix} from '../server/copilot-policy.mjs';

test('lembrete padronizado do número WhatsApp não encerra o pedido do cliente',()=>{
 const messages=[{id:'1',kind:'in',text:'Por que recebi cobranças? Acredito estar em dia.'},
  {id:'2',kind:'in',text:'?'},{id:'3',kind:'in',text:'Olá'},
  {id:'4',kind:'out',author:'+5511999990000',text:'Olá, PESSOA TESTE! Não esquecemos o seu caso 😊 Sua consultora já vai te atender por aqui. Obrigado pela paciência!'},
  {id:'5',kind:'in',text:'Estou com urgência por favor'}];
 assert.deepEqual(customerTurns(messages),[{messageIds:['1','2','3','5'],lastId:'5',open:true}]);
 const dated=messages.map((message,i)=>({...message,createdAt:new Date(Date.UTC(2026,11,11,14,i)).toISOString()}));
 const prefix=conversationPrefix(dated,'5',false);
 assert.equal(prefix.quantidadeNoBloco,4);assert.equal(prefix.mensagens.find(message=>message.de==='equipe').automatico,true);
});

test('a identidade de telefone isolada não transforma a resposta da closer em automação',()=>{
 for(const author of ['Leticia de teste','+5511999990000']) {
  assert.equal(isCloserReply({kind:'out',author,text:'Vou conferir o extrato para te orientar.'}),true);
 }
 const reminder='Olá! Não esquecemos seu caso. Sua consultora já vai te atender por aqui. Obrigado pela paciência!';
 assert.equal(isCloserReply({kind:'out',author:'Leticia de teste',text:reminder}),true);
 assert.equal(isAutomatedOutgoing({kind:'out',author:'Equipe',actorId:'L-123',text:'Qual é a unidade?'}),true);
 assert.equal(isAutomatedOutgoing({kind:'in',author:'+5511999990000',text:reminder}),false);
});
