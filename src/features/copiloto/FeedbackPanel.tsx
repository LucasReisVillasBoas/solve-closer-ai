import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { errorMessage } from '../conversas/hubspot';
import { requestRecommendation, type Feedback, type Reaction, type Recommendation, type Vote } from './api';

interface Props {
  run: Recommendation;
  endpoint: string;
  title?: string;
  onSaved: (target: string, vote: Feedback) => void;
}
const reactions: [Reaction, string][] = [['positive', 'Positiva'], ['neutral', 'Neutra'], ['negative', 'Negativa']];

export function FeedbackPanel({run, endpoint, onSaved, title='Avaliar orientação'}: Props) {
  const [visited, setVisited] = useState(false);
  const [target, setTarget] = useState(run.id);
  return <details className="cop-feedback" onToggle={e => { if (e.currentTarget.open) setVisited(true); }}>
    <summary>{title}</summary>
    {visited && <>
      <label className="cop-field">O que você quer avaliar?
        <select value={target} onChange={e => setTarget(e.target.value)}>
          <option value={run.id}>Recomendação completa</option><option value="model">Resposta do modelo · {run.model}</option>
          <option value="next">Próximo passo</option>
          {run.tools.map(tool => <option key={tool.id} value={tool.id}>Ferramenta sugerida · {tool.name}</option>)}
        </select>
      </label>
      <VoteForm key={target} target={target} run={run} endpoint={endpoint} onSaved={onSaved}/>
    </>}
  </details>;
}

function VoteForm({target, run, endpoint, onSaved}: Props & {target: string}) {
  const current = run.feedback[target];
  const [reaction, setReaction] = useState<Reaction | ''>(current?.reaction || '');
  const [comment, setComment] = useState(current?.comment || '');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const pending = useRef<Vote | null>(null);
  const group = useId();
  const joint = target === run.id;
  useEffect(() => () => controller.current?.abort(), []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!reaction || controller.current) return;
    const text = comment.trim();
    if (reaction !== 'positive' && !text) { setNotice('Descreva o que precisa ser ajustado.'); return; }
    const vote = pending.current;
    if (!vote || vote.reaction !== reaction || vote.comment !== text) {
      pending.current = {runId: run.id, target, reaction, comment: text, operationId: crypto.randomUUID()};
    }
    const request = new AbortController();
    controller.current = request;
    setSaving(true);
    setNotice('Salvando avaliação…');
    try {
      const result = await requestRecommendation(endpoint + '/feedback', request.signal, pending.current!);
      if (request.signal.aborted) return;
      const saved = result?.feedback[target];
      if (!saved || result?.id !== run.id) throw new Error('O servidor não confirmou a avaliação. Tente salvar novamente.');
      onSaved(target, saved);
      pending.current = null;
      setNotice('Avaliação salva.');
    } catch (reason) {
      if (!request.signal.aborted) setNotice(errorMessage(reason));
    } finally {
      controller.current = null;
      if (!request.signal.aborted) setSaving(false);
    }
  }
  return <form onSubmit={submit}>
    {current && <p className="cop-meta">Avaliação registrada · {reactions.find(([id]) => id === current.reaction)?.[1]}</p>}
    <fieldset disabled={saving} className="cop-reactions">
      <legend>{joint ? 'Você seguiria a orientação e usaria este texto?' : target==='next' ? 'Esse próximo passo é adequado para o caso?' :
        target==='model' ? 'A resposta proposta atende ao pedido deste bloco?' : 'A consulta usa a ferramenta, os dados e os critérios corretos?'}</legend>
      {joint && run.draftMode === 'template' && <p className="cop-meta">Preencher os campos previstos faz parte da conferência. Considere edição quando precisar mudar o texto ou a abordagem.</p>}
      {reactions.map(([id, label]) => <label key={id}><input type="radio" name={group} required checked={reaction === id}
        onChange={() => { setReaction(id); setNotice(''); }}/> {label}{joint && ' · '+({positive:'usaria como está',neutral:'usaria após edição',negative:'descartaria'})[id]}</label>)}
    </fieldset>
    <label className="cop-field">{reaction === 'neutral' || reaction === 'negative' ? 'O que precisa ser ajustado?' : 'Observação (opcional)'}
      <textarea rows={2} maxLength={2000} disabled={saving} value={comment} required={reaction === 'neutral' || reaction === 'negative'}
        onChange={e => { setComment(e.target.value); setNotice(''); }}/>
    </label>
    <button type="submit" disabled={saving} className="cop-button">Salvar avaliação</button>
    <span className="cop-notice" role="status">{notice}</span>
  </form>;
}
