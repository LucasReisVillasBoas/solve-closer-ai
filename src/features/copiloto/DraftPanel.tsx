import { useId, useState } from 'react';
import type { Recommendation } from './api';
import { fillDraft, installmentPreview, type ApprovedOptions } from './draft-values';

export function DraftPanel({run}: {run: Recommendation}) {
  const [values,setValues] = useState<Record<string,string>>({});
  const [checked,setChecked] = useState(false);
  const [notConfirmed,setNotConfirmed] = useState(false);
  const [approved,setApproved] = useState<ApprovedOptions>('both');
  const [notice,setNotice] = useState('');
  const formId = useId();
  const mode = run.draftMode;
  if (mode === 'wait' || !run.draft) return <div className="cop-draft cop-wait">
    <h4>{mode === 'wait' ? 'Aguardar retorno' : 'Sem rascunho para envio'}</h4>
    <p>{mode === 'wait' ? run.draftReason || run.reason : 'Nenhum texto sugerido para envio neste turno.'}</p>
  </div>;
  const isTemplate = mode === 'template';
  const allFields = run.draftFields ?? [];
  const comparison = isTemplate && ['parcelas','valor_parcela','total','primeiro_vencimento'].every(
    key=>[key,key+'_2'].every(id=>allFields.some(field=>field.key===id)));
  const {template:draft,fields} = installmentPreview(run.draft,allFields,comparison ? approved : 'both');
  const filled = fillDraft(draft,fields,values);
  const legacyTemplate = !mode && /[\[\]]/.test(draft);
  const suspended = notConfirmed || !draft || filled.overLimit;
  const copyable = checked && filled.complete && !legacyTemplate && !suspended;
  async function copy(text:string, model=false) {
    if (!model && !copyable) return;
    try {
      await navigator.clipboard.writeText(text);
      setNotice(model ? 'Modelo com campos pendentes copiado.' : 'Resposta conferida copiada.');
    } catch { setNotice('A cópia não foi concluída. Verifique a permissão da área de transferência e tente novamente.'); }
  }
  return <div className="cop-draft">
    <h4>{isTemplate ? 'Modelo para completar após consulta' : 'Rascunho para o cliente'}</h4>
    {run.draftReason && <p className="cop-meta">{run.draftReason}</p>}
    {!suspended && <p className="cop-client-text">{isTemplate && filled.complete ? filled.text : draft}</p>}
    {isTemplate && <>
      {comparison && <label className="cop-field">Opções elegíveis na consulta
        <select value={approved} onChange={e=>{
          setApproved(e.target.value as ApprovedOptions);setChecked(false);setNotice('');
        }}>
          <option value="both">Conferir as duas opções</option>
          <option value="first">Somente a primeira opção</option>
          <option value="second">Somente a segunda opção</option>
          <option value="none">Nenhuma opção elegível</option>
        </select>
      </label>}
      {!suspended && <button className="cop-button" onClick={()=>copy(draft,true)}>Copiar modelo com campos</button>}
      {fields.length>0 && <fieldset className="cop-values"><legend>Dados a conferir</legend>
        {fields.map(field=>{
          const inputId = formId+'-'+field.key;
          const error = values[field.key]?.trim() ? filled.errors.get(field.key) : '';
          return <div key={field.key} className="cop-value">
            <label htmlFor={inputId}>{field.label}</label>
            <input id={inputId} type={field.kind==='date'?'date':'text'} maxLength={200} autoComplete="off"
              inputMode={field.kind==='money'?'decimal':field.kind==='count'?'numeric':'text'}
              value={values[field.key] || ''} aria-invalid={Boolean(error)} aria-describedby={inputId+'-hint'}
              onChange={e=>{
                const recalculate = values[field.key] && /^primeiro_vencimento(?:_\d+)?$/.test(field.key);
                setValues({...values,[field.key]:e.target.value});
                setChecked(false);
                setNotice(recalculate ? 'O vencimento mudou. Recalcule a condição e confira os valores da nova versão antes de copiar.' : '');
              }}/>
            <small id={inputId+'-hint'}>{field.source}{field.max != null && <> · Limite {field.kind==='money'?'R$ ':''}{field.max.toLocaleString('pt-BR')}</>}
              {error && <strong className="cop-warning"> {error}</strong>}
            </small>
          </div>;
        })}
      </fieldset>}
      <label className="cop-confirm"><input type="checkbox" checked={notConfirmed}
        onChange={e=>{setNotConfirmed(e.target.checked);setChecked(false);setNotice('');}}/>A consulta não confirmou a condição necessária.</label>
      {filled.overLimit && <p role="status" className="cop-warning">Suspenda a oferta. Confira se há outra condição vigente dentro do limite informado. Se precisar alinhar a alternativa, pergunte “Você quer que eu avalie outra forma de parcelar dentro desse limite?”</p>}
      {notConfirmed && <p role="status" className="cop-warning">Suspenda este rascunho e confira a pendência com a fonte indicada antes de apresentar a condição ao cliente.</p>}
      {comparison && approved==='none' && <p role="status" className="cop-warning">Nenhuma das opções pode ser apresentada. Pergunte ao cliente “Você quer que eu verifique outra forma de parcelar dentro do seu limite?”</p>}
      {filled.inconsistent && <p role="status" className="cop-warning">O total diverge da soma das parcelas e da entrada. Confira se os valores são da mesma simulação.</p>}
    </>}
    {legacyTemplate ? <p className="cop-meta">Esta versão anterior contém campos sem fonte registrada. Solicite uma orientação atual antes de usar a resposta.</p> :
      <label className="cop-confirm"><input type="checkbox" checked={checked} disabled={!filled.complete || suspended} onChange={e=>{setChecked(e.target.checked);setNotice('');}}/>
        {isTemplate ? 'Conferi os dados na mesma versão vigente, as condições de aprovação e a autorização para compartilhar.' :
          'Revisei o texto e confirmei que posso compartilhá-lo com o cliente.'}</label>}
    <button type="button" className="cop-button" disabled={!copyable} onClick={()=>copy(filled.text)}>
      {mode ? 'Copiar resposta pronta' : 'Copiar rascunho'}</button>
    <span className="cop-notice" role="status">{notice}</span>
  </div>;
}

