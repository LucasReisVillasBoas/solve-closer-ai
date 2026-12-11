import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../conversas/hubspot';
import { FeedbackPanel } from './FeedbackPanel';
import { TracePanel } from './TracePanel';
import { DraftPanel } from './DraftPanel';
import { VersionComparison } from './VersionComparison';
import { RecommendationError, requestRecommendation, type Recommendation } from './api';
import './copiloto.css';

interface Props {
  threadId: string;
  messageId: string;
  messageCount: number;
  automatic: boolean;
  scheduled?: boolean;
  watch?: boolean;
  historyStart: string;
  onEarlier?: () => void;
}

export function RecommendationCard({threadId, messageId, messageCount, automatic, scheduled=false, watch=false, historyStart, onEarlier}: Props) {
  const endpoint = '/api/copilot/threads/' + encodeURIComponent(threadId) + '/messages/' + encodeURIComponent(messageId) + '/recommendation';
  const [run, setRun] = useState<Recommendation | null>(null);
  const [requested, setRequested] = useState(0);
  const [stage, setStage] = useState<'idle' | 'reading' | 'generating' | 'available' | 'error'>('idle');
  const [error, setError] = useState('');
  const [needsHistory, setNeedsHistory] = useState(false);
  const [coveredStart, setCoveredStart] = useState('');
  const completedRequest = useRef(-1);
  const hasResult = Boolean(run);

  useEffect(() => {
    if (hasResult && completedRequest.current === requested) return;
    if (!automatic && !requested) { setStage('idle'); return; }
    const controller = new AbortController();
    let poll: number | undefined;
    let remaining = 15;
    // No espelho, a geração é agendada pela entrada. A mesa acompanha a versão salva.
    async function readScheduled() {
      try {
        const result = await requestRecommendation(endpoint, controller.signal);
        if (controller.signal.aborted) return;
        if (result) {
          completedRequest.current = requested;
          setCoveredStart(historyStart);
          setStage('idle');
          setRun(result);
          return;
        }
        if (!watch) {
          setStage('available');
        } else if (--remaining > 0) {
          setStage('generating');
          poll = window.setTimeout(readScheduled,3000);
        } else {
          setError('A orientação ainda não está disponível. Você pode solicitar outra tentativa.');
          setStage('error');
        }
      } catch (reason) {
        if (!controller.signal.aborted) {setError(errorMessage(reason)); setStage('error');}
      }
    }
    const timer = window.setTimeout(async () => {
      setStage('reading');
      setError('');
      setNeedsHistory(false);
      if (scheduled && !requested) {void readScheduled(); return;}
      try {
        let result = await requestRecommendation(endpoint, controller.signal);
        if (controller.signal.aborted) return;
        if (!result) {
          setStage('generating');
          result = await requestRecommendation(endpoint, controller.signal, {});
        }
        if (controller.signal.aborted) return;
        if (!result) throw new Error('Nenhuma orientação recebida. Atualize a mesa e tente novamente.');
        completedRequest.current = requested;
        setCoveredStart(historyStart);
        setStage('idle');
        setRun(result);
      } catch (reason) {
        if (!controller.signal.aborted) {
          setError(errorMessage(reason));
          setNeedsHistory(reason instanceof RecommendationError && reason.code === 'turn_incomplete');
          setStage('error');
        }
      }
    }, requested || scheduled ? 0 : 2000);
    return () => { window.clearTimeout(timer); window.clearTimeout(poll); controller.abort(); };
  }, [endpoint, automatic, scheduled, watch, requested, hasResult, historyStart]);

  const ask = () => { setStage('reading'); setRequested(n => n + 1); };
  if (!run && (stage === 'available' || (!automatic && stage === 'idle'))) return <div className="cop-on-demand">
    <button className="cop-history" onClick={ask}>{stage === 'available' ? 'Solicitar orientação para este bloco' :
      messageCount > 1 ? `Ver orientação para as ${messageCount} mensagens` : 'Ver orientação desta entrada'}</button>
    <VersionComparison endpoint={endpoint}/>
  </div>;
  const coveredMessages = run?.turnMessageIds?.length ?? messageCount;
  return <section className="cop-card" aria-label="Orientação do copiloto">
    <header className="cop-heading"><strong>Copiloto da closer</strong>{run && <span>{run.model}</span>}</header>
    {coveredMessages > 1 && <p className="cop-meta">Orientação para as {coveredMessages} mensagens do cliente</p>}
    {!run ? stage === 'error' ? <><h4>Orientação indisponível</h4><p role="alert">{error}</p><button className="cop-button" onClick={ask}>Tentar novamente</button>
      {needsHistory && onEarlier && <button className="cop-button" onClick={onEarlier}>Carregar histórico anterior</button>}
      <VersionComparison endpoint={endpoint}/></> :
      <p role="status">{stage === 'generating' ? 'Preparando orientação com o G4OS…' : 'Consultando orientação salva…'}</p>
      : <>
        <h4>Plano da closer</h4>
        <ol>{run.plan.map((step, i) => <li key={i}>{step}</li>)}</ol>
        {run.partial && <div className="cop-partial"><strong>Histórico parcial.</strong> O contexto disponível para esta versão cobre parte da conversa.
          {onEarlier && <> <button className="cop-button" onClick={onEarlier}>Carregar histórico anterior</button></>}
          {coveredStart !== historyStart && <><p>Você está vendo a orientação anterior ao carregamento dessas mensagens.</p>
            <button className="cop-button" disabled={stage === 'reading' || stage === 'generating'} onClick={ask}>Reavaliar com histórico ampliado</button>
            <span className="cop-notice" role="status">{stage === 'error' ? error : stage === 'reading' || stage === 'generating' ? 'Consultando a nova orientação…' : ''}</span></>}
        </div>}
        {run.tools.length > 0 && <><h4>Consultas sugeridas, em ordem</h4>
          <ol className="cop-tools">{run.tools.map(tool => <li key={tool.id}><strong>{tool.name}</strong><p>{tool.check}</p></li>)}</ol></>}
        <DraftPanel key={'draft-'+run.id} run={run}/>
        <h4>Motivo da orientação</h4><p>{run.reason}</p>
        <h4>Próximo passo{!run.draft && ' e retomada'}</h4><p><strong>{run.next.owner}</strong> · {run.next.event}</p>
        {Array.isArray(run.trace) && run.trace.length > 0 && <TracePanel key={'trace-'+run.id} events={run.trace}/>}
        <FeedbackPanel key={run.id} run={run} endpoint={endpoint}
          onSaved={(target, vote) => setRun(previous => previous && ({...previous, feedback: {...previous.feedback, [target]: vote}}))}/>
        <VersionComparison key={'versions-'+run.id} run={run} endpoint={endpoint}/>
      </>}
  </section>;
}
