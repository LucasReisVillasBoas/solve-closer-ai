import { Icon } from '../../design-system/Icon';
import { useEffect, useRef } from 'react';
import { formatTimestamp, secondaryStage, stageLabel, type InboxItem } from './hubspot';
import { Avatar } from './Panes';
import type { Filter } from './fila';

const demoFilters = [['all', 'Todas'], ['negotiating', 'Negociação'], ['waiting', 'Aguardando']] as const;
const liveFilters = [['all', 'Todas'], ['open', 'Abertas'], ['closed', 'Encerradas']] as const;

interface QueueProps {
  items: InboxItem[];
  total: number;
  live: boolean;
  stale?: boolean;
  capturedAt: string;
  unavailablePreviews?: number;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onMore?: () => void;
  onPreview?: (ids: string[]) => void;
  selected?: string;
  query: string;
  filter: Filter;
  onSearch: (query: string) => void;
  onFilter: (filter: Filter) => void;
  onSelect: (item: InboxItem) => void;
  onReset: () => void;
}

export function Queue({ items, total, live, stale, capturedAt, unavailablePreviews = 0, loading, error, selected, query, filter, onSearch, onFilter, onSelect, onReset, onRefresh, onMore, onPreview }: QueueProps) {
  const filters = live ? liveFilters : demoFilters;
  const filtered = Boolean(query.trim()) || filter !== 'all';
  const placeholder = live ? 'Contato, conversa ou mensagem' : 'Nome, imóvel ou processo';
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!onPreview || !list.current || stale) return;
    const observer = new IntersectionObserver(entries => {
      const visible = entries.filter(entry=>entry.isIntersecting).map(entry=>(entry.target as HTMLElement).dataset.id!);
      if (visible.length) onPreview(visible);
    }, {root:list.current});
    list.current.querySelectorAll('[data-preview-pending]').forEach(row=>observer.observe(row));
    return () => observer.disconnect();
  }, [items, stale, onPreview]);
  return <aside className="queue" aria-label="Fila de conversas">
    <div className="queue-head">
      <div className="queue-title"><h2>Fila de conversas</h2><span id="shown" aria-live="polite">
        {items.length === total ? total : items.length + ' / ' + total}
      </span></div>
      <label className="search"><Icon name="search" /><input id="search" type="search" value={query}
        placeholder={placeholder} aria-label={live ? 'Buscar nas conversas recentes' : 'Buscar por nome, imóvel ou processo'}
        onChange={event => onSearch(event.target.value)} /></label>
      <div className="filters" role="group" aria-label="Filtrar conversas">{filters.map(([value, label]) =>
        <button key={value} data-filter={value} aria-pressed={value === filter} onClick={() => onFilter(value)}>{label}</button>
      )}</div>
      {live && (stale || unavailablePreviews > 0) && <div className="queue-read-status" role="status">
        {stale && <p><strong>Falha temporária ao atualizar.</strong> Exibindo a fila capturada em{' '}
          <time dateTime={capturedAt}>{formatTimestamp(capturedAt, true)}</time>.</p>}
        {unavailablePreviews > 0 && <p>{unavailablePreviews === 1 ? '1 prévia indisponível na fila.' :
          unavailablePreviews + ' prévias indisponíveis na fila.'}</p>}
      </div>}
    </div>
    <div id="list" ref={list} className="list" onScroll={event => {
      const element = event.currentTarget;
      if (!error && !loading && element.scrollHeight - element.clientHeight - element.scrollTop < 120) onMore?.();
    }}>{items.map(item => {
      const isLive = 'status' in item;
      const [kind, time, message] = isLive
        ? ['in' as const, formatTimestamp(item.latestMessageTimestamp), item.previewUnavailable ? 'Prévia indisponível' : item.preview]
        : item.messages[item.messages.length - 1];
      const prefix = { note: 'Nota interna · ', out: 'Closer · ', in: '' }[kind];
      return <button className="row" key={item.id} data-id={item.id}
        data-preview-pending={isLive && !item.preview && !item.previewUnavailable ? true : undefined}
        aria-current={item.id === selected} onClick={() => onSelect(item)}>
        <Avatar item={item} /><span><span className="row-line"><strong>{item.name}</strong><time>{time}</time></span>
          {!isLive && <span className="row-property">{item.property}</span>}<span className="snippet">{prefix}{message}</span>
          <span className={secondaryStage(item) ? 'row-stage waiting' : 'row-stage'}>{stageLabel(item)}</span>
        </span>
      </button>;
    })}
      {onMore && <button type="button" className="older-messages" onClick={onMore} disabled={loading}>Carregar mais conversas</button>}
      {error && <div className="empty-pane"><p role="alert">{error}</p>
        {live && <a href="#configuracoes/hubspot">Ver configuração do HubSpot</a>}</div>}
      {loading && <p className="empty-pane" role="status">Consultando o HubSpot…</p>}
      {!loading && !error && !items.length && <div className="empty-pane">
        <p>{filtered ? 'Nenhuma conversa encontrada.' : 'Nenhuma conversa de WhatsApp disponível nesta caixa.'}</p>
        {filtered && <button onClick={onReset}>Limpar busca e filtros</button>}
      </div>}
    </div>
    <div className="queue-footer"><Icon name="inbox" />{live ? 'Até 100 conversas recentes' : 'Caixa Cross'} {live ?
      <button className="refresh-threads" disabled={loading} onClick={onRefresh}>Atualizar</button> : <span>HubSpot</span>}</div>
  </aside>;
}
