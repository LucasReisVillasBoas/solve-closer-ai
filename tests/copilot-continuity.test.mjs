import assert from 'node:assert/strict';
import test from 'node:test';
import {generateRecommendation} from '../server/copilot-model.mjs';
import {conversationPrefix} from '../server/copilot-policy.mjs';
import {negotiation} from '../server/copilot-negotiation.mjs';

const env={SOLVE_G4OS_API_KEY:'TESTE_FICTICIO',SOLVE_G4OS_MODEL:'modelo-ficticio'};
const proposal='Seguem as condições de parcelamento: à vista R$ 7.200,00; 6x de R$ 1.300,00; 12x de R$ 700,00. Primeira parcela em 20/12/2026. Qual dessas condições fica melhor para você?';
const message=(kind,text,index,extra={})=>({id:'m'+index,kind,text,author:kind==='in'?'Cliente de teste':'Closer de teste',createdAt:new Date(Date.UTC(2026,11,index===0?4:11,10,index)).toISOString(),...extra});
const fallbackCandidate={plan:['Acolher a pessoa.'],draft:'Olá! Como posso ajudar você hoje?',reason:'A pessoa cumprimenta.',tools:[],next:{owner:'Cliente',event:'Informar o pedido.'}};

async function run(prior=proposal,inputs=['Oi','Bom dia'],candidate=fallbackCandidate){
 const messages=[...(prior?[message('out',prior,0)]:[]),...inputs.map((text,i)=>message('in',text,i+1))];
 const requests=[];
 const result=await generateRecommendation({env,messages,targetId:messages.at(-1).id,
  transport:async(_url,init)=>{requests.push(JSON.parse(init.body));return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(candidate)}}]});}});
 return {result,requests};
}

test('cumprimentos consecutivos após proposta fazem acompanhamento sem reiniciar a negociação',async()=>{
 const {result,requests}=await run();
 assert.doesNotMatch(result.draft,/como posso ajudar|qual.*motivo/i);
 assert.match(result.draft,/avali|proposta|condições|opções/i);
 assert.ok(result.tools.some(tool=>tool.id==='buscar_negocio'));
 assert.doesNotMatch(result.draft,/7\.200|1\.300|700|20\/12|aprovad|garant/i);
 assert.match(result.plan.join(' '),/proposta|condições/i);
 const prefix=JSON.parse(requests[0].messages[1].content);
 assert.equal(prefix.quantidadeNoBloco,2);assert.equal(prefix.mensagens.length,3);
 assert.match(prefix.mensagens[0].texto,/parcelamento/);
});

test('primeiro contato continua simples e novo pedido explícito tem prioridade sobre a proposta',async()=>{
 const first=(await run(null)).result;
 assert.match(first.draft,/como posso ajudar/i);assert.equal(first.tools.length,0);
 const paid=(await run(proposal,['Bom dia','Já paguei e quero conferir o pagamento.'])).result;
 assert.ok(paid.tools.some(tool=>tool.id==='consultar_financeiro'));
 assert.doesNotMatch(paid.draft,/conseguiu avaliar|qual opção/i);
});

test('etapa humana mais recente tem prioridade e nudges do bot não reiniciam a negociação',()=>{
 const history=[message('out',proposal,0),message('out','Vou conferir o retorno da análise e te atualizar.',1),
  message('out','Sua consultora já vai atender por aqui.',2,{automated:true}),message('in','Bom dia',3)];
 assert.equal(negotiation(conversationPrefix(history,'m3',false)).route,'retomar_pendencia');
 history[1].text='Encaminhei a minuta para assinatura digital.';
 assert.equal(negotiation(conversationPrefix(history,'m3',false)).route,'retomar_assinatura');
 history[1].text='O Financeiro está conferindo o comprovante.';
 assert.equal(negotiation(conversationPrefix(history,'m3',false)).route,'retomar_pagamento');
 history[1].text='Este atendimento foi encerrado.';
 assert.equal(negotiation(conversationPrefix(history,'m3',false)).route,'saudacao');
 for(const [text,route] of [['Vou verificar e te retorno.','retomar_pendencia'],['Segue o link D4Sign.','retomar_assinatura'],['Acordo quitado.','saudacao']]) {
  history[1].text=text;
  assert.equal(negotiation(conversationPrefix(history,'m3',false)).route,route);
 }
});

test('proposta permanece no contexto após muitas mensagens curtas, sem incluir notas ou futuro',()=>{
 const history=[message('out',proposal,0),...Array.from({length:38},(_,i)=>message('out','Mensagem de acompanhamento.',i+1,{automated:true})),
  message('note','Nota privada que não deve entrar.',39),message('in','Oi',40),message('in','Bom dia',41),message('out','Futuro indisponível.',42)];
 const prefix=conversationPrefix(history,'m41',false);
 assert.ok(prefix.mensagens.some(m=>m.de==='equipe'&&m.texto.includes('parcelamento')));
 assert.equal(prefix.quantidadeNoBloco,2);assert.equal(prefix.historicoParcial,true);
 assert.doesNotMatch(JSON.stringify(prefix),/Nota privada|Futuro indisponível/);
 assert.equal(negotiation(prefix).route,'retomar_proposta');
});

test('saudação e confirmação breve não equivalem a aceite e falha do modelo mantém o follow-up',async()=>{
 const ack=(await run(proposal,['Ok','Bom dia'])).result;
 assert.ok(!ack.tools.some(tool=>tool.id==='preparar_registro_aceite'));
 assert.match(ack.draft,/avali|opção/i);
 const failed=(await run(proposal,['Oi','Bom dia'],{})).result;
 assert.equal(failed.draftSource,'local');assert.match(failed.draft,/avali|opção/i);
});

test('rascunho contextual natural é aceito e cumprimento genérico com a palavra proposta é descartado',async()=>{
 const safe='Olá! Conseguiu avaliar as condições que conversamos? Qual opção faz mais sentido para você, ou precisa de algum ajuste?';
 const contextual=(await run(proposal,['Bom dia'],{...fallbackCandidate,draft:safe})).result;
 assert.equal(contextual.draftSource,'model');assert.equal(contextual.draft,safe);
 const generic=(await run(proposal,['Bom dia'],{...fallbackCandidate,draft:'Olá! Como posso ajudar você com a proposta?'})).result;
 assert.doesNotMatch(generic.draft,/como posso ajudar/i);
});
