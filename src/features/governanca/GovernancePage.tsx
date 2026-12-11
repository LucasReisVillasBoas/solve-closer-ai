import { useEffect, useRef, useState, type FormEvent } from 'react';
import { HubspotTabs } from './HubspotTabs';
import { MirrorHealth } from './MirrorHealth';
import { RequestDialog } from './RequestDialog';
import { duration, errorText, GovernanceError, outcomes, read, resultLabel, rootLabel, time, type AuditEvent, type Health, type Page, type Ranking, type Summary } from './api';

const initial = { hours: '24', environment: '', provider: '', route: '', operation: '', direction: '', result: '', connectionId: '' };
type Filters = typeof initial;

function startQuery(filters: Filters, hubspot: boolean) {
  const now = Date.now();
  const params = new URLSearchParams({
    from: new Date(now - Number(filters.hours) * 3600_000).toISOString(), to: new Date(now).toISOString(),
  });
  for (const [key, value] of Object.entries(filters)) {
    if (key !== 'hours' && value.trim()) params.set(key, value.trim());
  }
  if (hubspot) { params.set('provider', 'hubspot'); params.set('direction', 'out'); }
  return params;
}

function Rankings({ title, values }: { title: string; values: Ranking[] }) {
  return <details className="gov-ranking"><summary>{title}</summary>
    {values.length ? <ol>{values.map(item => <li key={item.name}><span>{item.name}</span><strong>{item.count}</strong></li>)}</ol>
      : <p>Sem dados no período.</p>}</details>;
}

function Metrics({ summary, hubspot }: { summary: Summary; hubspot: boolean }) {
  const metrics = [...(hubspot ? [] : [['Entradas na API', summary.incoming]]), [hubspot ? 'Saídas para HubSpot' : 'Saídas para provedores', summary.outgoing],
    ['Falhas', summary.failures], ['Respostas 429', summary.rateLimited], ['Indeterminados', summary.unknown ?? '—'], ['Latência p95', duration(summary.p95)]];
  return <>
    <dl className="gov-metrics">{metrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <div className="gov-rankings"><Rankings title="Volume por endpoint" values={summary.byEndpoint} />
      <Rankings title="Volume por operação" values={summary.byOperation} /></div>
  </>;
}

function HealthPanel({ health }: { health: Health }) {
  return <div className={'gov-health' + (health.degraded ? ' degraded' : '')} role="status">
    <strong>{health.degraded ? 'Coleta degradada' : 'Saúde da coleta'}</strong>
    {health.storage === 'local' && <span>Armazenamento local</span>}
    {health.storage === 'supabase' && !health.degraded && <span>Armazenamento no Supabase</span>}
    <span>{health.pending == null ? 'Pendências indisponíveis' : health.pending + ' pendentes'}</span>
    <span>Última confirmação: {time(health.lastConfirmedAt)}</span>
    {health.oldestPendingAt && <span>Pendência mais antiga: {time(health.oldestPendingAt)}</span>}
    {health.expiredPending != null && <span>Pendências expiradas: {health.expiredPending}</span>}
    {health.lastExpiredAt && <span>Última expiração: {time(health.lastExpiredAt)}</span>}
    {health.lastWriteFailureAt && <span>Última falha de gravação: {time(health.lastWriteFailureAt)}</span>}
    {health.capacityExceeded && <span>Fila de gravação no limite.</span>}
    {health.degraded && <p>O histórico pode estar incompleto. Confira a última confirmação antes de usar os totais.</p>}
  </div>;
}

async function failureHealth(error: unknown, signal: AbortSignal) {
  if (!(error instanceof GovernanceError) || error.status !== 503) return null;
  if (error.health) return error.health;
  try { return await read<Health>('health', signal); }
  catch (e) { return e instanceof GovernanceError ? e.health : null; }
}

function EventTable({ events, canReadDetail, open }: { events: AuditEvent[]; canReadDetail: boolean; open: (id: string, trigger: HTMLElement) => void }) {
  return <div className="gov-table-scroll" tabIndex={0} role="region" aria-label="Tabela de requisições, rolagem horizontal">
    <table className="gov-table"><thead><tr>
      {['Horário', 'Ação de origem', 'Operação', 'Direção / provedor', 'Método / rota', 'Resultado', 'Duração', 'Tentativa'].map(label => <th key={label} scope="col">{label}</th>)}
    </tr></thead><tbody>{events.map(e => <tr key={e.id} className={canReadDetail ? 'can-inspect' : undefined} onClick={event => {
      if (canReadDetail && !(event.target as Element).closest('button')) event.currentTarget.querySelector('button')?.click();
    }}><td><time dateTime={e.startedAt}>{time(e.startedAt)}</time></td>
      <td>{rootLabel(e)}</td>
      <td>{canReadDetail ? <button type="button" className="gov-row-link" onClick={event => open(e.id, event.currentTarget)}
        aria-label={'Abrir requisição ' + e.operation + ', ' + e.method + ' ' + e.route}>{e.operation}</button> : e.operation}</td>
      <td>{e.direction === 'out' ? 'Saída' : 'Entrada'}<small>{e.provider}</small></td>
      <td><b>{e.method}</b> <code>{e.route}</code></td>
      <td><span className={'gov-outcome ' + e.outcome}>{resultLabel(e)}</span></td>
      <td>{duration(e.durationMs)}</td><td>{e.attempt}</td>
    </tr>)}</tbody></table></div>;
}

export function GovernancePage({ hubspot }: { hubspot: boolean }) {
  const [draft, setDraft] = useState(initial);
  const [connectionMode, setConnectionMode] = useState('');
  const [query, setQuery] = useState(() => startQuery(initial, hubspot));
  const [page, setPage] = useState<Page | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<string | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const paging = useRef<AbortController | null>(null);
  const seenCursors = useRef(new Set<string>());

  useEffect(() => {
    const ctrl = new AbortController();
    setBusy(true); setError(''); setPage(null); setSummary(null); setHealth(null); seenCursors.current.clear();
    async function load() {
      const result = await read<Page>('requests', ctrl.signal, query);
      if (ctrl.signal.aborted) return;
      setPage(result);
      const fixed = new URLSearchParams(query);
      fixed.set('cutoff', result.cutoff);
      const totals = await read<Summary>('summary', ctrl.signal, fixed);
      if (!ctrl.signal.aborted) { setSummary(totals); setHealth(totals.health); }
    }
    load().catch(async e => {
      if (ctrl.signal.aborted) return;
      setError(errorText(e));
      const lastHealth = await failureHealth(e, ctrl.signal);
      if (!ctrl.signal.aborted) setHealth(lastHealth);
    })
      .finally(() => { if (!ctrl.signal.aborted) setBusy(false); });
    return () => { ctrl.abort(); paging.current?.abort(); };
  }, [query]);

  async function more() {
    if (!page?.nextCursor || busy) return;
    const ctrl = new AbortController();
    paging.current = ctrl;
    setBusy(true); setError('');
    const fixed = new URLSearchParams(query);
    fixed.set('cutoff', page.cutoff); fixed.set('cursor', page.nextCursor);
    try {
      const next = await read<Page>('requests', ctrl.signal, fixed);
      if (ctrl.signal.aborted) return;
      if (next.cutoff !== page.cutoff || (next.nextCursor && (next.nextCursor === page.nextCursor || seenCursors.current.has(next.nextCursor)))) {
        setPage({ ...page, nextCursor: null });
        throw new Error('Paginação inconsistente. Atualize o período.');
      }
      seenCursors.current.add(page.nextCursor);
      const all = new Map(page.events.map(e => [e.id, e]));
      for (const e of next.events) all.set(e.id, e);
      setPage({ ...next, events: [...all.values()] });
    } catch (e) { if (!ctrl.signal.aborted) setError(errorText(e)); }
    finally { if (!ctrl.signal.aborted) setBusy(false); }
  }

  function update(key: keyof Filters, value: string) { setDraft(current => ({ ...current, [key]: value })); }
  function apply(event: FormEvent) { event.preventDefault(); setQuery(startQuery(draft, hubspot)); }
  return <main id="governanca" className="gov-page"><header className="hero"><div>
    <div className="eyebrow"><span />{hubspot ? 'Configurações' : 'Operação Cross'}</div><h1 tabIndex={-1}>{hubspot ? 'HubSpot' : 'Governança'}</h1></div></header>
    {hubspot && <HubspotTabs active="requests" />}
    <section className="gov-workspace" aria-label="Histórico de requisições">
      <header className="gov-title"><div><h2>{hubspot ? 'Requisições ao HubSpot' : 'Histórico de requisições'}</h2>
        <p>{hubspot ? 'Tentativas de saída desta mesa, incluindo testes de conexão.' : 'Entradas na API e chamadas aos provedores. Horários de São Paulo.'}</p></div></header>
      <form className="gov-filters" onSubmit={apply}>
        <label>Período<select value={draft.hours} onChange={e => update('hours', e.target.value)}>
          <option value="1">Última hora</option><option value="24">Últimas 24 horas</option><option value="168">Últimos 7 dias</option><option value="720">Últimos 30 dias</option></select></label>
        {!hubspot && <label>Direção<select value={draft.direction} onChange={e => update('direction', e.target.value)}>
          <option value="">Todas</option><option value="in">Entrada</option><option value="out">Saída</option></select></label>}
        {hubspot && <label>Conexão<select value={connectionMode} onChange={e => {
          setConnectionMode(e.target.value); update('connectionId', e.target.value === 'unconfigured' ? 'unconfigured' : '');
        }}>
          <option value="">Todas, incluindo testes</option><option value="unconfigured">Sem conexão salva</option>
          <option value="id">Por identificador</option></select></label>}
        {hubspot && connectionMode === 'id' && <label>ID da conexão<input value={draft.connectionId} required
          onChange={e => update('connectionId', e.target.value)} /></label>}
        <label>Resultado<select value={draft.result} onChange={e => update('result', e.target.value)}><option value="">Todos</option>
          {Object.entries(outcomes).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
        {([['environment', 'Ambiente'], ...(!hubspot ? [['provider', 'Integração']] : []), ['operation', 'Operação'], ['route', 'Endpoint']] as [keyof Filters, string][]).map(([key, label]) =>
          <label key={key}>{label}<input value={draft[key]} list={key === 'route' || key === 'operation' ? 'gov-options-' + key : undefined}
            placeholder={key === 'route' ? 'Rota da API' : 'Todos'} onChange={e => update(key, e.target.value)} /></label>)}
        {summary && <><datalist id="gov-options-route">{summary.byEndpoint.map(row => <option key={row.name} value={row.name} />)}</datalist>
          <datalist id="gov-options-operation">{summary.byOperation.map(row => <option key={row.name} value={row.name} />)}</datalist></>}
        <button className="gov-button primary" type="submit">Aplicar filtros</button>
        <button className="gov-button" type="button" onClick={() => { setDraft(initial); setConnectionMode(''); setQuery(startQuery(initial, hubspot)); }}>Limpar</button>
      </form>
      {summary && <Metrics summary={summary} hubspot={hubspot} />}
      {health && <HealthPanel health={health} />}
      {summary && <MirrorHealth />}
      <div className="gov-table-head"><h3>Requisições</h3>{page && <span>{page.events.length} exibidas · Corte em {time(page.cutoff)}</span>}</div>
      {error && <div className="gov-error" role="alert">{error} <button className="gov-button" onClick={() => setQuery(new URLSearchParams(query))}>Tentar novamente</button></div>}
      {page?.canReadDetail === false && <p className="gov-readonly">Perfil de consulta. Os detalhes de request e response exigem acesso de administrador.</p>}
      {!!page?.events.length && <EventTable events={page.events} canReadDetail={page.canReadDetail !== false} open={(id, element) => {
        trigger.current = element; setDetail(id);
      }} />}
      {busy && <p className="gov-state" role="status">Carregando registros…</p>}
      {!error && !busy && page && !page.events.length && <p className="gov-state">{summary?.health.degraded ? 'Nenhum registro disponível neste recorte. A coleta está degradada.' : 'Nenhuma requisição encontrada para os filtros selecionados.'}</p>}
      {page?.nextCursor && <button className="gov-button gov-more" disabled={busy} onClick={() => void more()}>Carregar mais requisições</button>}
    </section>
    {detail && <RequestDialog id={detail} trigger={trigger.current} close={() => setDetail(null)} />}
  </main>;
}
