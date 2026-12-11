import assert from 'node:assert/strict';
import test from 'node:test';
import { fillDraft, installmentPreview } from '../src/features/copiloto/draft-values.ts';

test('a quitação precisa de data aprovada vigente, mesmo quando o valor foi preenchido',()=>{
  const fields=[{key:'valor_aprovado',kind:'money'},{key:'data',kind:'date'}];
  const draft='A condição para quitar em [data] fica em R$ [valor_aprovado].';
  const expired=fillDraft(draft,fields,{valor_aprovado:'500',data:'2020-01-01'});
  assert.equal(expired.complete,false);
  assert.match(expired.errors.get('data'),/já passou/);
  assert.equal(fillDraft(draft,fields,{valor_aprovado:'500',data:'2099-01-17'}).complete,true);
});

test('o total precisa corresponder à soma exata com entrada confirmada ou modalidade sem entrada',()=>{
  const fields=[{key:'parcelas',kind:'count'},{key:'valor_parcela',kind:'money'},{key:'total',kind:'money'}];
  const draft='São [parcelas] de R$ [valor_parcela], total de R$ [total].';
  const values={parcelas:'2',valor_parcela:'100',total:'501'};
  assert.equal(fillDraft(draft,fields,values).complete,false);
  const withEntry=[...fields,{key:'entrada',kind:'money'}];
  assert.equal(fillDraft(draft+' Entrada [entrada].',withEntry,{...values,entrada:'301'}).complete,true);
  assert.equal(fillDraft('Sem entrada. '+draft,fields,{...values,total:'200'}).complete,true);
});

test('isolar uma alternativa conserva a modalidade de entrada e a sua conferência',()=>{
  const keys=['parcelas','valor_parcela','total','primeiro_vencimento','entrada'];
  const kinds=['count','money','money','date','money'];
  const fields=['','_2'].flatMap(suffix=>keys.map((key,i)=>({key:key+suffix,kind:kinds[i],
    ...(key==='entrada' ? suffix ? {min:0.01} : {max:0} : {})})));
  const values={parcelas:'2',valor_parcela:'100',total:'200',primeiro_vencimento:'2099-01-20',entrada:'0'};
  const first=installmentPreview('Uma com entrada e outra sem entrada.',fields,'first');
  assert.match(first.template,/sem entrada/);
  assert.doesNotMatch(first.template,/com entrada|\[entrada\]/);
  assert.equal(fillDraft(first.template,first.fields,values).complete,true);
  assert.equal(fillDraft(first.template,first.fields,{...values,entrada:'10'}).complete,false);
  const second=installmentPreview('Uma com entrada e outra sem entrada.',fields,'second');
  const zero=Object.fromEntries(Object.entries(values).map(([key,value])=>[key+'_2',value]));
  assert.equal(fillDraft(second.template,second.fields,zero).complete,false);
  assert.equal(fillDraft(second.template,second.fields,{...zero,entrada_2:'50',total_2:'250'}).complete,true);
});
