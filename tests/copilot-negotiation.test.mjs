import assert from 'node:assert/strict';
import test from 'node:test';
import {generateRecommendation} from '../server/copilot-model.mjs';

const env={SOLVE_G4OS_API_KEY:'FICTICIA_DE_TESTE',SOLVE_G4OS_MODEL:'modelo-teste'};
const candidate={plan:['Conferir a unidade.'],draft:null,reason:'A pessoa solicita orientação.',next:{owner:'Closer',event:'Conferir o pedido.'},tools:[]};
async function run(inputs,{prior,draft=null,patch={},file=false}={}) {
  const msg=(kind,text,id)=>({id,kind,text,author:'Pessoa fictícia',createdAt:new Date(Date.UTC(2026,0,8,10,0,id)).toISOString()});
  const messages=[...(prior?[msg('out',prior,0)]:[]),...inputs.map((text,i)=>({...msg('in',text,i+1),...(file&&i===inputs.length-1?{hasAttachment:true}:{})}))].map(m=>({...m,id:String(m.id)}));
  return generateRecommendation({env,messages,targetId:messages.at(-1).id,transport:async()=>Response.json({choices:[{finish_reason:'stop',
    message:{content:JSON.stringify({...candidate,draft,...patch})}}]})});
}
const reference=['Sem entrada.','Consigo até R$ 500 por mês.','Recebo dia 25.'];

test('referência da negociação, proveniência, última correção de teto, entrada positiva e opção acima do limite',async()=>{
  const first=await run(reference);
  assert.equal(first.draftMode,'template');assert.equal(first.draftSource,'local');
  assert.deepEqual(first.tools.map(t=>t.id),['buscar_negocio','consultar_calculadora_cross']);
  assert.deepEqual(first.draftFields.map(f=>f.key),['parcelas','valor_parcela','total','primeiro_vencimento']);
  assert.equal(first.draftFields.find(f=>f.key==='valor_parcela').max,500);
  assert.ok(first.draftFields.every(f=>f.source.includes('Calculadora')));
  assert.match(first.draftReason,/titularidade|titular/);
  const updated=await run([...reference,'Corrigindo, agora só consigo R$ 350 por mês. Posso dar R$ 200 de entrada.']);
  assert.equal(updated.draftFields.find(f=>f.key==='valor_parcela').max,350);
  assert.ok(updated.draft.includes('[entrada]'));
  assert.equal(updated.draftFields.find(f=>f.key==='entrada').min,0.01);
  const rejected=await run(['A parcela está muito alta.'],{prior:'Todas as opções foram reprovadas.'});
  assert.equal(rejected.draftMode,'ready');assert.ok(!rejected.draft.includes('[parcelas]'));
});

test('uma redação natural pode ser preservada; troca de papéis ou de opção não é liberada',async()=>{
  const inputs=[...reference,'Quero comparar duas opções, com e sem entrada.'];
  const template=await run(inputs),canonical=template.draft;
  assert.ok(canonical.includes('[entrada_2]')&&canonical.includes('[entrada]'));
  assert.equal(template.draftFields.find(f=>f.key==='entrada').max,0);
  assert.equal(template.draftFields.find(f=>f.key==='entrada_2').max,undefined);
  assert.equal(template.draftFields.find(f=>f.key==='entrada_2').min,0.01);
  assert.equal(template.draftFields.find(f=>f.key==='entrada').min,undefined);
  const bothZero=await run([...reference,'Quero comparar duas opções sem entrada.']);
  assert.equal(bothZero.draftFields.find(f=>f.key==='entrada').max,0);
  assert.equal(bothZero.draftFields.find(f=>f.key==='entrada_2').max,0);
  assert.equal(bothZero.draftFields.find(f=>f.key==='entrada_2').min,undefined);
  const natural=canonical.replace('Essa condição funciona para você?','Você gostaria de seguir assim?').replace('Qual das duas funciona melhor para você?','Qual das duas você prefere?');
  assert.notEqual(natural,canonical);
  assert.equal((await run(inputs,{draft:natural})).draftSource,'model');
  for(const key of ['valor_parcela','total','primeiro_vencimento','entrada']) {
    const swapped=canonical.replace('['+key+']','[TMP]').replace('['+key+'_2]','['+key+']').replace('[TMP]','['+key+'_2]');
    const out=await run(inputs,{draft:swapped});assert.equal(out.draftSource,'local');assert.equal(out.draft,canonical);
  }
  const unsafe=await run(inputs,{draft:canonical+' Seu desconto está aprovado.'});
  assert.equal(unsafe.draft,canonical);
  const alternative=await run(inputs,{draft:natural,patch:{reason:'O acordo está aprovado.'}});
  assert.equal(alternative.draftSource,'model');assert.equal(alternative.draft,natural);
  assert.ok(!JSON.stringify(alternative).includes('O acordo está aprovado.'));
});

test('terceiro pode consultar o débito identificado e precisa do proprietário para negociar',async()=>{
  const consulta=await run(['Sou inquilino. Qual é o saldo do acordo?']);
  assert.deepEqual(consulta.tools.map(t=>t.id),['buscar_negocio']);
  assert.match(consulta.draft,/planilha/);
  const nego=await run(['Sou inquilino. Quero negociar o saldo do acordo.']);
  assert.match(nego.draft,/proprietário/);
});

test('pergunta natural de orçamento é pronta; proposta por extenso sem cálculo é substituída',async()=>{
  const ask='Qual valor mensal você considera confortável para seu orçamento?';
  const good=await run(['Gostaria de parcelar.'],{draft:ask});
  assert.equal(good.draftSource,'model');assert.equal(good.draft,ask);
  const bad=await run(['Gostaria de parcelar.'],{draft:'Qual opção mensal cabe no seu orçamento, dez parcelas ou vinte?'});
  assert.equal(bad.draftSource,'local');assert.doesNotMatch(bad.draft,/dez|vinte/);
});

test('recusa, contexto ausente, duas opções e escolha de versão reprovada impedem preparar minuta',async()=>{
  for(const [input,prior] of [['Não aceito a proposta.','Sua proposta está disponível.'],
    ['Aceito.','Há duas opções disponíveis. Qual prefere?'],['Aceito a primeira opção.','Há duas opções. A primeira foi recusada e a segunda foi aprovada.'],
    ['Aceito a opção B.',null],['Aceito a opção B.','A opção A está disponível.'],['Aceito.','A condição venceu.']]){
    const out=await run([input],{prior});assert.ok(!out.tools.some(t=>t.id==='preparar_registro_aceite'));
    assert.doesNotMatch(out.draft,/minuta|assinatura/);
  }
  const yes=await run(['Aceito essa condição.'],{prior:'Esta condição está vigente e disponível. Quer seguir?'});
  assert.ok(yes.tools.some(t=>t.id==='preparar_registro_aceite'));
});

test('aprovação precisa ser do objeto e da modalidade e sempre vira conferência humana',async()=>{
  for(const prior of ['O boleto foi aprovado para reemissão.','O desconto está em análise para aprovação.','O desconto da unidade X foi aprovado.']){
    const out=await run(['Quero desconto para quitar a unidade Y.'],{prior});
    assert.ok(!out.draft.includes('[valor_aprovado]'));
  }
  const approved=await run(['Quero quitar a unidade X.'],{prior:'O desconto da unidade X foi aprovado.'});
  assert.equal(approved.draftMode,'template');assert.ok(approved.draft.includes('[valor_aprovado]'));assert.match(approved.draftReason,/Mayara ou João Pedro/);
});

test('espera, nova autorização, negação de pagamento, arquivo no turno e cliente que descarta exceção',async()=>{
  const wait=await run(['Certo, aguardo.'],{prior:'Eu aviso por aqui quando o Financeiro responder.'});
  assert.equal(wait.draftMode,'wait');assert.equal(wait.draft,null);
  const submit=await run(['Sim.'],{prior:'Vou conferir a pendência. Você consegue assinar hoje se a condição for aprovada?'});
  assert.equal(submit.draftMode,'ready');assert.ok(submit.tools.some(t=>t.id==='preparar_pedido_aprovacao'));
  const bill=await run(['Não paguei o boleto e quero uma segunda via.']);
  assert.ok(!bill.tools.some(t=>t.id==='consultar_financeiro'));assert.match(bill.draft,/boleto/);
  const paid=await run(['Já paguei.'],{file:true});assert.ok(paid.tools.some(t=>t.id==='revisar_anexo'));assert.match(paid.draft,/Recebi o arquivo/);
  const noFile=await run(['Já paguei. Enviei o comprovante.']);assert.doesNotMatch(noFile.draft,/recebi/i);
  const standard=await run(['Não quero pedir uma exceção e não posso assinar hoje. Quero seguir com o parcelamento padrão.']);
  assert.ok(!standard.tools.some(t=>t.id==='preparar_pedido_aprovacao'));
  const both=await run(['Já paguei e preciso do boleto do próximo mês.']);assert.match(both.draft,/pagamento/);assert.match(both.draft,/boleto/);
});
