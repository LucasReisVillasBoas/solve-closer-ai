import assert from 'node:assert/strict';
import test from 'node:test';
import {negotiation} from '../server/copilot-negotiation.mjs';
import {generateRecommendation} from '../server/copilot-model.mjs';

const complaint='Gostaria de saber o porquê das cobranças pois acredito que estou em dia com as parcelas do condomínio.';
const incoming=(texto,extra={})=>({de:'cliente',texto,noBloco:true,...extra});
const bot=texto=>({de:'equipe',texto,automatico:true,noBloco:false});
const block=[bot('Informe o condomínio e a unidade.'),incoming('Condomínio fictício, unidade de teste.'),
  incoming('Quero falar com uma pessoa.'),incoming(complaint),incoming('?'),
  bot('Ainda deseja continuar seu atendimento?'),incoming('Olá'),incoming('Estou com urgência por favor')];
const card=(messages)=>negotiation({mensagens:messages});

test('contestação antes do lembrete e da urgência conduz à conferência das cobranças',()=>{
  const decision=card(block);
  assert.equal(decision.route,'contestacao_cobranca');
  assert.match(decision.draft,/urgência/i);
  assert.match(decision.draft,/conferir|verificar/i);
  assert.match(decision.draft,/competências|meses|períodos/i);
  assert.doesNotMatch(decision.draft,/\?|até amanhã|está em dia|pendência confirmada/);
  assert.deepEqual(decision.tools.map(t=>t.id),['buscar_negocio']);
  assert.match(decision.tools[0].check,/acordo/i);
  assert.match(decision.tools[0].check,/parcelas/i);
  assert.ok(decision.plan.some(p=>/financeiro/i.test(p)&&/se |caso /i.test(p)));
  assert.equal(decision.next.owner,'Closer');
});

test('novo assunto expresso depois da contestação prevalece sobre a triagem e a urgência',()=>{
  assert.equal(card([...block,incoming('Mudando de assunto, preciso da segunda via do boleto do acordo.')]).route,'boleto');
  assert.equal(card([...block,incoming('Já paguei e estou enviando o comprovante.',{hasAttachment:true})]).route,'pagamento');
  assert.equal(card([...block,incoming('Agora quero negociar um parcelamento padrão sem entrada.')]).route,'parcelamento');
  assert.equal(card([...block,incoming('Mudei de ideia. Quero pedir uma exceção para parcelas diferentes.')]).route,'excecao');
});

test('mencionar boleto e parcelamento não pede nova via e somente arquivo da contestação requer revisão',()=>{
  const before=card([incoming('Identificação do imóvel.',{hasAttachment:true}),...block,
    incoming('Essas cobranças aparecem no boleto do parcelamento anterior.')]);
  assert.equal(before.route,'contestacao_cobranca');
  assert.deepEqual(before.tools.map(t=>t.id),['buscar_negocio']);
  const after=card([...block,incoming('Aqui está o arquivo da cobrança.',{hasAttachment:true})]);
  assert.deepEqual(after.tools.map(t=>t.id),['buscar_negocio','revisar_anexo']);
  assert.doesNotMatch(after.draft,/recebi o comprovante|crédito identificado/i);
});

test('orientação gerada rejeita cumprimento genérico e mantém a conferência sem reconhecer crédito',async()=>{
  const messages=block.map((m,index)=>({id:'m'+index,kind:m.de==='cliente'?'in':'out',text:m.texto,
    createdAt:new Date(Date.UTC(2026,11,11,12,0,index)).toISOString(),automated:m.automatico===true}));
  const sample={plan:['Conferir o cadastro.'],draft:'Olá! Como posso ajudar?',reason:'O contato enviou uma mensagem.',
    next:{owner:'Closer',event:'Conferir o atendimento.'},tools:[]};
  const result=await generateRecommendation({env:{SOLVE_G4OS_API_KEY:'sintetica',SOLVE_G4OS_MODEL:'modelo-sintetico'},
    messages,targetId:messages.at(-1).id,turnMessageIds:messages.filter(m=>m.kind==='in').map(m=>m.id),
    transport:async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(sample)}}]})});
  assert.equal(result.draftMode,'ready');
  assert.equal(result.draftSource,'local');
  assert.match(result.draft,/urgência/i);
  assert.match(result.draft,/cobranças/i);
  assert.doesNotMatch(result.draft,/como posso ajudar|crédito confirmado/i);
});
