import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { Icon } from '../design-system/Icon';
import logo from '../design-system/solve.png';
import { cases } from '../features/conversas/data';
import { visibleCases, type Filter } from '../features/conversas/fila';
import { Conversation, RecordPane } from '../features/conversas/Panes';
import { Queue } from '../features/conversas/Queue';
import { HubspotSettings } from '../features/conversas/HubspotSettings';
import { GovernancePage } from '../features/governanca/GovernancePage';
import { formatTimestamp, type InboxItem } from '../features/conversas/hubspot';
import { useHubspotQueue } from '../features/conversas/useHubspotQueue';
import { useConversationChanges } from '../features/conversas/useConversationChanges';
import { PeoplePage } from '../features/pessoas/PeoplePage';
import { SessionMenu, useDeskIdentity } from '../features/sessao/session-context';

const phone = matchMedia('(max-width:760px)');
const compact = matchMedia('(max-width:1199px)');
const currentRow = '.row[aria-current="true"]';
type Overlay = 'menu' | 'record' | null;
type Page = 'settings' | 'desk' | 'hubspot' | 'governance' | 'people';
const routes: Record<string, Page> = {
  '#administracao/pessoas': 'people',
  '#configuracoes/hubspot': 'settings', '#configuracoes/hubspot/requisicoes': 'hubspot', '#governanca': 'governance',
};

function focus(selector: string) {
  document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
}

export function App() {
  const live = new URLSearchParams(window.location.search).get('demo') !== '1';
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const update = () => setHash(window.location.hash);
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  const page = live ? routes[hash] ?? 'desk' : 'desk';
  return <DeskShell key={page} live={live} page={page} />;
}

function DeskShell({ live, page }: { live: boolean; page: Page }) {
  const identity = useDeskIdentity();
  const settings = page === 'settings' || page === 'hubspot';
  const desk = page === 'desk';
  const waiting = cases.filter(item => item.waiting).length;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const changes = useConversationChanges(live && desk);
  const queue = useHubspotQueue(live && desk, query, filter, changes);
  const [selection, select] = useState<string | undefined>();
  const [showChat, setShowChat] = useState(false);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const items: InboxItem[] = live ? queue.threads : visibleCases(cases, query, filter);
  const item = items.find(row => row.id === selection) ?? items[0];
  const selectedId = item?.id;
  useEffect(() => {
    if (!desk) focus('main h1');
  }, [desk]);
  useEffect(() => {
    select(selectedId);
    if (!selectedId) {
      setShowChat(false);
      setOverlay(current => current === 'record' ? null : current);
    }
  }, [selectedId]);

  function changeFilters(text: string, stage: Filter) {
    setQuery(text);
    setFilter(stage);
    if (!live) {
      const shown = visibleCases(cases, text, stage);
      select(shown.some(row => row.id === selectedId) ? selectedId : shown[0]?.id);
      if (!shown.length) setShowChat(false);
    }
    setOverlay(null);
  }

  function changeOverlay(next: Overlay, target: string) {
    flushSync(() => setOverlay(next));
    focus(target);
  }

  function returnToQueue(target: string) {
    flushSync(() => { setOverlay(null); setShowChat(false); });
    focus(target);
  }

  useEffect(() => {
    function handleResize() {
      if (overlay === 'menu' && !phone.matches) changeOverlay(null, '#side-nav a');
      if (overlay === 'record' && !compact.matches) changeOverlay(null, '.record-link');
      if (overlay === 'record' && phone.matches && !showChat) changeOverlay(null, currentRow);
    }
    function handleKey(event: KeyboardEvent) {
      if (!overlay) return;
      if (event.key === 'Escape') {
        changeOverlay(null, overlay === 'menu' ? '#menu-toggle' : '.panel-button');
      } else if (event.key === 'Tab') {
        const [first, last] = overlay === 'menu' ? ['#menu-toggle', document.querySelector('#side-nav .session-menu button') ? '#side-nav .session-menu button' : '#side-nav nav a:last-of-type'] : ['.record-close', '.record-link'];
        const boundary = event.shiftKey ? first : last;
        if (document.activeElement?.matches(boundary)) {
          event.preventDefault();
          focus(event.shiftKey ? last : first);
        }
      }
    }
    phone.addEventListener('change', handleResize);
    compact.addEventListener('change', handleResize);
    document.addEventListener('keydown', handleKey);
    return () => {
      phone.removeEventListener('change', handleResize);
      compact.removeEventListener('change', handleResize);
      document.removeEventListener('keydown', handleKey);
    };
  }, [overlay, showChat]);

  return <>
    <header className="mobile-nav-bar"><button id="menu-toggle" aria-label="Menu principal" aria-controls="side-nav"
      aria-expanded={overlay === 'menu'} onClick={() => overlay === 'menu' ? changeOverlay(null, '#menu-toggle') : changeOverlay('menu', '#side-nav a')}>
      <Icon name="menu" /></button><span>Copilot Negociador</span></header>
    <aside className={'side-nav' + (overlay === 'menu' ? ' open' : '')} id="side-nav" aria-label="Menu do Copilot">
      <div className="brand"><img src={logo} alt="Solve" /><span>Copilot Negociador</span></div>
      <nav aria-label="Navegação principal"><a href="#mesa" aria-current={desk ? 'page' : undefined} title="Conversas" onClick={event => {
        if (phone.matches && desk) { event.preventDefault(); returnToQueue('#search'); }
      }}><Icon name="inbox" /><span>Conversas</span></a>
        {live && <a href="#governanca" title="Governança" aria-current={page === 'governance' ? 'page' : undefined}
          onClick={() => { if (phone.matches && page === 'governance') changeOverlay(null, 'main h1'); }}>
          <Icon name="governance" /><span>Governança</span></a>}
        {live && <a href="#configuracoes/hubspot" title="Configurações" aria-current={settings ? 'page' : undefined}
          onClick={() => { if (page === 'settings' && phone.matches) changeOverlay(null, '#configuracoes h1'); }}>
          <Icon name="settings" /><span>Configurações</span></a>}
        {live && identity.admin && <a href="#administracao/pessoas" title="Pessoas" aria-current={page === 'people' ? 'page' : undefined} onClick={() => { if (phone.matches && page === 'people') changeOverlay(null, 'main h1'); }}><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="9" cy="7" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6m3 11v-3a6 6 0 0 0-3-5"/></svg><span>Pessoas</span></a>}
        <SessionMenu />
      </nav>
      <span className="environment"><i /><span>{live ? 'HubSpot' : 'Demonstração'}</span></span>
    </aside>
    <button id="menu-scrim" className="menu-scrim" aria-label="Fechar menu" hidden={overlay !== 'menu'} onClick={() => changeOverlay(null, '#menu-toggle')} />
    {page === 'people' ? <PeoplePage /> : page === 'settings' ? <HubspotSettings /> : !desk ? <GovernancePage hubspot={page === 'hubspot'} /> : <main id="mesa">
      <section className="hero" aria-labelledby="titulo">
        <div><div className="eyebrow"><span />Operação Cross</div><h1 id="titulo">Mesa de negociação</h1></div>
        <dl className="metrics" aria-label={live ? 'Resumo das conversas recentes carregadas' : 'Resumo da carteira'}>
          <div><dt>{live ? 'Recentes' : 'Conversas'}</dt><dd id="total">{live ? queue.total : cases.length}</dd></div>
          <div><dt>{live ? 'Abertas' : 'Em negociação'}</dt><dd id="neg">{live ? queue.openCount : cases.length - waiting}</dd></div>
          <div><dt>{live ? 'Encerradas' : 'Aguardando'}</dt><dd id="wait">{live ? queue.closedCount : waiting}</dd></div>
        </dl>
      </section>
      <div id="desk" className={'desk' + (showChat ? ' show-chat' : '') + (overlay === 'record' ? ' show-record' : '')}>
        <Queue items={items} selected={selectedId} query={query} filter={filter}
          total={live ? queue.total : cases.length} live={live} loading={queue.loading} error={queue.error} onRefresh={queue.refresh}
          onMore={live && queue.nextCursor ? queue.more : undefined}
          onPreview={live ? queue.enrich : undefined}
          stale={queue.stale} capturedAt={queue.updatedAt} unavailablePreviews={queue.unavailablePreviews}
          onSearch={value => changeFilters(value, filter)} onFilter={value => changeFilters(query, value)}
          onReset={() => { changeFilters('', 'all'); focus('#search'); }}
          onSelect={row => {
            flushSync(() => { select(row.id); setShowChat(true); setOverlay(null); });
            focus(phone.matches ? '.mobile-back' : currentRow);
          }} />
        <Conversation item={item} refreshId={queue.manualRevision} changes={changes} showChat={showChat} recordOpen={overlay === 'record'}
          onBack={() => returnToQueue(currentRow)} onDetails={() => changeOverlay('record', '.record-close')} />
        <RecordPane item={item} open={overlay === 'record'} onClose={() => changeOverlay(null, '.panel-button')} />
      </div>
      <footer className="page-foot"><span>{live ? 'WhatsApp · HubSpot' : 'Dados fictícios para demonstração'}</span>
        {(!live || queue.updatedAt) && <span><Icon name="cal" />{live ? (queue.stale ? 'Captura de ' : 'Atualizado em ') + formatTimestamp(queue.updatedAt) : '07 dez 2026'}</span>}
      </footer>
    </main>}
  </>;
}
