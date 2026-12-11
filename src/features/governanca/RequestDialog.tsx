import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { duration, errorText, read, resultLabel, rootLabel, time, type AuditEvent, type Detail, type Payload } from './api';

const tabs = ['Request', 'Response', 'Chamadas relacionadas'] as const;
type Tab = typeof tabs[number];
const bodyLabels = {
  available: 'Corpo disponível', empty: 'Corpo vazio', protected: 'Corpo protegido por política',
  truncated: 'Corpo truncado', expired: 'Detalhe expirado', no_response: 'Sem resposta do provedor',
};

function DataBlock({ title, value }: { title: string; value: unknown }) {
  if (value == null || (typeof value === 'object' && !Object.keys(value).length)) return null;
  return <section className="gov-data"><h4>{title}</h4><pre>{JSON.stringify(value, null, 2)}</pre></section>;
}

function PayloadView({ data }: { data: Payload | null }) {
  if (!data) return <p className="gov-state">Detalhe indisponível para esta requisição.</p>;
  return <div className="gov-payload"><dl className="gov-properties">
    <div><dt>Destino</dt><dd>{data.host || '—'}</dd></div>
    <div><dt>Tamanho</dt><dd>{data.bytes == null ? '—' : data.bytes.toLocaleString('pt-BR') + ' bytes'}</dd></div>
  </dl><DataBlock title="Parâmetros" value={data.query} /><DataBlock title="Cabeçalhos" value={data.headers} />
    <div className="gov-body-state">{bodyLabels[data.bodyState] ?? 'Estado do corpo indisponível'}</div>
    {(data.bodyState === 'available' || data.bodyState === 'truncated') && data.body != null &&
      <pre className="gov-json">{JSON.stringify(data.body, null, 2)}</pre>}
  </div>;
}

function Trace({ traceId, selected, open }: { traceId: string; selected: string; open: (id: string) => void }) {
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    setError(''); setEvents(null);
    read<{ events: AuditEvent[] }>('traces/' + encodeURIComponent(traceId), ctrl.signal)
      .then(result => { if (!ctrl.signal.aborted) setEvents(result.events); })
      .catch(e => { if (!ctrl.signal.aborted) setError(errorText(e)); });
    return () => ctrl.abort();
  }, [traceId, retry]);
  if (error) return <p role="alert" className="gov-error">{error} <button className="gov-button" onClick={() => setRetry(n => n + 1)}>Tentar novamente</button></p>;
  if (!events) return <p role="status">Carregando chamadas…</p>;
  if (!events.length) return <p>Nenhuma chamada relacionada disponível.</p>;
  return <ol className="gov-trace">{events.map(e => <li key={e.id} className={e.parentId ? 'child' : ''}>
    <span>{e.direction === 'in' ? 'Entrada' : 'Saída'} · {e.provider} · {time(e.startedAt)}</span>
    <button className="gov-row-link" aria-current={e.id === selected ? 'true' : undefined} onClick={() => open(e.id)}>{e.method} {e.route}</button>
    <small>{e.operation} · {resultLabel(e)}</small>
  </li>)}</ol>;
}

export function RequestDialog({ id, trigger, close }: { id: string; trigger: HTMLElement | null; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(id);
  const [tab, setTab] = useState<Tab>('Request');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => { modal.close(); if (trigger?.isConnected) trigger.focus({ preventScroll: true }); };
  }, [trigger]);
  useEffect(() => {
    const ctrl = new AbortController();
    setError(''); setDetail(null);
    read<Detail>('requests/' + encodeURIComponent(selected), ctrl.signal)
      .then(result => { if (!ctrl.signal.aborted) setDetail(result); })
      .catch(e => { if (!ctrl.signal.aborted) setError(errorText(e)); });
    return () => ctrl.abort();
  }, [selected, retry]);

  function changeTab(next: Tab) {
    setTab(next);
    dialog.current?.querySelector<HTMLElement>('#gov-tab-' + tabs.indexOf(next))?.focus();
  }
  function keyTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const target = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0, End: tabs.length - 1 }[event.key];
    if (target != null) { event.preventDefault(); changeTab(tabs[target]); }
  }
  const e = detail?.event;
  return <dialog ref={dialog} className="gov-dialog" aria-labelledby="gov-dialog-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><p>Inspeção de requisição</p><h2 id="gov-dialog-title">{e ? e.method + ' ' + e.route : 'Detalhes da requisição'}</h2></div>
      <button type="button" className="gov-button" onClick={close} autoFocus>Fechar</button></header>
    <div className="gov-dialog-scroll">
      {error && <p className="gov-error" role="alert">{error} <button className="gov-button" onClick={() => setRetry(n => n + 1)}>Tentar novamente</button></p>}
      {!detail && !error && <p role="status">Carregando detalhes…</p>}
      {e && detail && <>
        <dl className="gov-properties">{[
          ['Ação de origem', rootLabel(e)], ['Operação', e.operation], ['Resultado', resultLabel(e)],
          ['Início', time(e.startedAt)], ['Fim', time(e.finishedAt)], ['Duração', duration(e.durationMs)], ['Tentativa', e.attempt],
          ['Ambiente', e.environment], ['Origem', e.origin], ['Provedor', e.provider], ['Direção', e.direction === 'in' ? 'Entrada' : 'Saída'],
        ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}</dl>
        <details className="gov-identifiers"><summary>Identificadores de correlação</summary>
          <dl className="gov-properties">{[['Evento', e.id], ['Trace', e.traceId], ['Evento pai', e.parentId]].map(([label, value]) =>
            <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}</dl></details>
        <div className="gov-tabs" role="tablist" aria-label="Detalhes da requisição">{tabs.map((name, index) =>
          <button id={'gov-tab-' + index} key={name} role="tab" aria-selected={tab === name} tabIndex={tab === name ? 0 : -1}
            aria-controls="gov-panel" onKeyDown={ev => keyTab(ev, index)} onClick={() => setTab(name)}>{name}</button>)}</div>
        <div id="gov-panel" className="gov-tab-panel" role="tabpanel" tabIndex={0} aria-labelledby={'gov-tab-' + tabs.indexOf(tab)}>
          {tab === 'Chamadas relacionadas' ? <Trace traceId={e.traceId} selected={e.id} open={next => {
            if (next !== selected) { setDetail(null); setSelected(next); }
            changeTab('Request');
          }} /> : <PayloadView data={tab === 'Request' ? detail.request : detail.response} />}
        </div>
      </>}
    </div>
  </dialog>;
}
