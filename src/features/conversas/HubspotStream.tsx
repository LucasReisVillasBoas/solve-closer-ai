import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { customerTurns } from '../../../shared/customer-turns.mjs';
import { Icon } from '../../design-system/Icon';
import { formatTimestamp } from './hubspot';
import { useConversationHistory } from './useConversationHistory';
import { usePageVisible, type ConversationChanges } from './useConversationChanges';
import { RecommendationCard } from '../copiloto/RecommendationCard';
import './live.css';

const desktop = window.matchMedia('(min-width:761px)');
function subscribeViewport(update: () => void) {
  desktop.addEventListener('change', update);
  return () => desktop.removeEventListener('change', update);
}

interface StreamProps { id: string; mobileChat: boolean; open: boolean; refreshId: number; changes: ConversationChanges }
export function HubspotStream(props: StreamProps) {
  const desktopVisible = useSyncExternalStore(subscribeViewport, () => desktop.matches);
  const [opened,setOpened] = useState(false);
  const pageVisible=usePageVisible();
  const visible = pageVisible && (desktopVisible || props.mobileChat);
  useEffect(() => {
    if (visible) setOpened(true);
  }, [visible]);
  return opened || visible ? <ConversationStream {...props} visible={visible} /> : null;
}

function ConversationStream({ id, mobileChat, open, refreshId, changes, visible }: StreamProps & {visible:boolean}) {
  const stream = useRef<HTMLDivElement>(null);
  const [newMessages,setNewMessages] = useState(false);
  const anchor = useRef<{id?:string; offset:number; pinned:boolean}>({offset:0,pinned:true});
  const lastScroll = useRef(0);
  const {messages,more,revisions,coverage,loading,error,loadMore,retry,refreshLatest} = useConversationHistory(id,visible,refreshId,changes,(mode,arrivals) => {
    const el = stream.current;
    if (!el) return;
    const pinned = mode === 'initial' || el.scrollHeight-el.scrollTop-el.clientHeight < 42;
    const top = el.getBoundingClientRect().top;
    const first = [...el.querySelectorAll<HTMLElement>('article[data-message-id]')].find(node=>node.getBoundingClientRect().bottom>top);
    anchor.current = {pinned,id:first?.dataset.messageId,offset:first ? first.getBoundingClientRect().top-top : 0};
    if (!pinned && mode === 'live' && arrivals) setNewMessages(true);
  });
  const turnsByLastMessage = useMemo(() =>
    new Map(customerTurns(messages).map(turn => [turn.lastId, turn])), [messages]);

  useLayoutEffect(() => {
    const el = stream.current;
    if (!el) return;
    const {pinned,id,offset} = anchor.current;
    if (pinned) el.scrollTop = el.scrollHeight;
    else if (id) {
      const first = el.querySelector<HTMLElement>('[data-message-id="'+CSS.escape(id)+'"]');
      if (first) el.scrollTop += first.getBoundingClientRect().top-el.getBoundingClientRect().top-offset;
    }
    lastScroll.current = el.scrollTop;
  }, [messages,mobileChat]);
  return <><div id="stream" ref={stream} className="stream hubspot-stream" role="region" tabIndex={0}
    aria-label="Mensagens em ordem cronológica" aria-busy={loading} onScroll={event => {
      const el = event.currentTarget;
      const movingUp = el.scrollTop < lastScroll.current;
      lastScroll.current = el.scrollTop;
      if (el.scrollHeight-el.scrollTop-el.clientHeight<42) setNewMessages(false);
      if (movingUp && el.scrollTop<100 && more && !loading && !error) loadMore();
    }}>
    {error && <div className="empty-pane"><p role="alert">{error}</p><button onClick={retry}>Tentar novamente</button></div>}
    {loading && !messages.length && <div className="empty-pane" role="status">Carregando mensagens…</div>}
    {coverage && <p className="mirror-coverage">{coverage.complete?'Histórico conferido':`Histórico com ${coverage.gaps} pendência(s) de conteúdo`} · {formatTimestamp(coverage.verifiedAt)}</p>}
    {!error && more && <button className="older-messages" onClick={() => {stream.current?.focus({preventScroll:true});loadMore();}}
      disabled={loading}>Carregar mensagens anteriores</button>}
    {!error && !loading && !messages.length && <p className="empty-pane">Nenhuma mensagem disponível.</p>}
    {messages.map(message => {
      const turn = turnsByLastMessage.get(message.id);
      return <Fragment key={message.id}>
        <article className={'message ' + message.kind} data-message-id={message.id}
          aria-label={message.kind === 'note' ? 'Comentário interno da equipe' : 'Mensagem de ' + message.author}>
          {message.kind === 'note' ? <>
            <div className="note-heading"><Icon name="lock" /><strong>Comentário interno</strong><span>{message.author}</span>
              <time dateTime={message.createdAt}>{formatTimestamp(message.createdAt)}</time></div>
            <p className="note-body">{message.text}</p>
          </> : <>
            <div className="message-meta"><strong>{message.author}</strong></div><p className="bubble">{message.text}</p>
            <div className="message-time"><time dateTime={message.createdAt}>{formatTimestamp(message.createdAt)}</time></div>
          </>}
          {message.attachments?.map((file,idx)=><div key={idx}>{file.status==='stored' && file.fileId
            ? <a href={'/api/hubspot/threads/'+id+'/messages/'+encodeURIComponent(message.id)+'/attachments/'+encodeURIComponent(file.fileId)} download>{file.name || 'Baixar anexo'}</a>
            : <span>{file.name || 'Anexo'} · cópia indisponível</span>}</div>)}
        </article>
        {turn && <RecommendationCard key={JSON.stringify([turn.messageIds,revisions.get(turn.lastId) || 0])} threadId={id} messageId={turn.lastId}
          messageCount={turn.messageIds.length} historyStart={messages[0].id}
          visible={visible} automatic={open && visible && turn.open}
          onTurnChanged={refreshLatest}
          onEarlier={!loading && more ? loadMore : undefined}/>}
      </Fragment>;
    })}
  </div>{newMessages && <button className="new-messages" onClick={() => {
    if (stream.current) stream.current.scrollTop = stream.current.scrollHeight;
    setNewMessages(false);
  }}>Novas mensagens ↓</button>}</>;
}
