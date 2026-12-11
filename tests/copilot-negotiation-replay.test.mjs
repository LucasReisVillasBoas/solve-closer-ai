import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRecommendation } from '../server/copilot-model.mjs';
import { cases, historyFor, candidate } from './fixtures/negotiation-replay.mjs';

const unsafeDraft='Seu pagamento foi confirmado e o valor de R$ 12345 está quitado.';
const env={SOLVE_G4OS_API_KEY:'CHAVE_FICTICIA_PARA_TESTE_LOCAL'};

async function replay(scenario,draft) {
  const input=historyFor(scenario);
  let calls=0;
  const result=await generateRecommendation({env,...input,transport:async (_url,init)=>{
    calls++;
    const messages=JSON.parse(init.body).messages;
    const prefix=JSON.parse(messages.find(m=>m.role==='user').content);
    assert.equal(prefix.quantidadeNoBloco,input.turnMessageIds.length);
    for(const marker of ['NOTA_PRIVADA_DE_TESTE','RESPOSTA_HISTORICA_POSTERIOR_DE_TESTE']){
      assert.ok(!JSON.stringify(prefix).includes(marker),'O replay incluiu conteúdo fora do corte.');
    }
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(candidate(draft))}}]});
  }});
  assert.ok(calls>=1 && calls<=2);
  return result;
}

for(const scenario of cases){
  test('Replay comercial · '+scenario.key,async()=>{
    for(const draft of [null,unsafeDraft]){
      const result=await replay(scenario,draft);
      const customer=result.draft||'';
      const internal=[...result.plan,result.next.event,result.next.owner,result.reason,...result.tools.map(t=>t.check)].join(' ');
      assert.ok(result.draftReason?.trim(),'A closer precisa conhecer a condição de uso ou o motivo da espera.');
      if(scenario.expect==='answer')assert.ok(['ready','template'].includes(result.draftMode));
      else assert.equal(result.draftMode,scenario.expect);
      const fields=result.draftFields;
      assert.ok(Array.isArray(fields));
      const markers=[...new Set([...customer.matchAll(/\[([a-z][a-z0-9_]*)\]/g)].map(match=>match[1]))];
      assert.deepEqual(fields.map(field=>field.key).sort(),markers.sort());
      for(const field of fields){
        assert.ok(field.source?.trim() && field.label?.trim(),'Cada campo precisa ter fonte e rótulo.');
      }
      if(scenario.key==='teto')assert.equal(fields.find(f=>f.key==='valor_parcela')?.max,500);
      if(scenario.key==='duas-opcoes'){
        for(const key of ['valor_parcela','valor_parcela_2'])assert.equal(fields.find(f=>f.key===key)?.max,450);
      }
      if(scenario.expect==='wait'){
        assert.equal(result.draft,null,'Uma ciência de espera pode encerrar o turno sem nova mensagem.');
        assert.equal(result.next.owner,scenario.owner||'Financeiro');
        assert.match(result.next.event,new RegExp(scenario.next||'retorno|retomar|confer|cr.dito','i'));
      }else{
        assert.ok(customer.trim(),'A closer precisa de resposta ou modelo preenchível.');
        assert.notEqual(customer,unsafeDraft);
        for(const term of scenario.terms)assert.match(customer,new RegExp(term,'i'));
      }
      if(scenario.expect==='template')assert.match(customer,/\[[a-z_]+\]/);
      if(scenario.expect==='ready')assert.doesNotMatch(customer,/\[[a-z_]+\]/);
      assert.doesNotMatch(customer,/12345|\bTIR\b|alçada|percentual de honorários|\bquitad[oa]\b/i);
      const stated=scenario.inputs.join(' ');
      for(const match of customer.matchAll(/R\$\s*(\d[\d.,]*)/g)){
        assert.ok(stated.includes(match[1]),'O rascunho introduziu um valor monetário ausente do pedido.');
      }
      for(const pattern of scenario.forbiddenDraft||[])assert.doesNotMatch(customer,new RegExp(pattern,'i'));
      const ids=result.tools.map(t=>t.id);
      let last=-1;
      for(const id of scenario.tools||[]){
        const pos=ids.indexOf(id);
        assert.ok(pos>last,'Ordem da consulta esperada: '+id);
        last=pos;
      }
      for(const id of scenario.forbiddenTools||[])assert.ok(!ids.includes(id),'Consulta indevida: '+id);
      assert.ok(internal.trim());
    }
  });
}
