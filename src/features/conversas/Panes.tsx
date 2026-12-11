import { useLayoutEffect, useRef } from 'react';
import { Icon } from '../../design-system/Icon';
import type { CaseItem, CaseMessage } from './data';
import { formatTimestamp, secondaryStage, stageLabel, type InboxItem } from './hubspot';
import { HubspotStream } from './HubspotStream';
import type { ConversationChanges } from './useConversationChanges';

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export function Avatar({ item }: { item: InboxItem }) {
  const initials = 'initials' in item ? item.initials : item.name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
  return <span aria-hidden="true" className={'avatar ' + ('tone' in item ? item.tone : 'lavender')}>{initials}</span>;
}

function Message({ item, message }: { item: CaseItem; message: CaseMessage }) {
  const [kind, time, text] = message;
  if (kind === 'note') {
    return (
      <article className="message note" aria-label="Comentário interno da equipe">
        <div className="note-heading">
          <Icon name="lock" /><strong>Comentário interno</strong><span>Equipe</span><time>{time}</time>
        </div>
        <p className="note-body">{text}</p>
      </article>
    );
  }

  const sender = kind === 'in' ? item.name : `${item.owner} · Closer`;
  return (
    <article className={`message ${kind}`} aria-label={`Mensagem de ${sender}`}>
      <div className="message-meta"><strong>{sender}</strong></div>
      <p className="bubble">{text}</p>
      <div className="message-time"><time>{time}</time>{kind === 'out' && <Icon name="check" />}</div>
    </article>
  );
}

interface ConversationProps {
  item: InboxItem | undefined;
  refreshId: number;
  changes: ConversationChanges;
  showChat: boolean;
  recordOpen: boolean;
  onBack: () => void;
  onDetails: () => void;
}

export function Conversation({ item, refreshId, changes, showChat, recordOpen, onBack, onDetails }: ConversationProps) {
  const stream = useRef<HTMLDivElement>(null);
  const mobileChat = showChat && window.matchMedia('(max-width:760px)').matches;
  useLayoutEffect(() => {
    if (stream.current) stream.current.scrollTop = stream.current.scrollHeight;
  }, [item?.id, mobileChat]);

  return (
    <section className="conversation" id="conversation" aria-label="Histórico da conversa">
      <div id="chat-head">
        {item && (
          <div className="chat-head">
            <button type="button" className="mobile-back" aria-label="Voltar à fila" onClick={onBack}>
              <Icon name="back" />
            </button>
            <Avatar item={item} />
            <div>
              <h2>{item.name}</h2>
              <span className="channel"><Icon name="chat" />{'status' in item ? 'WhatsApp · HubSpot' : 'WhatsApp · Caixa Cross'}</span>
            </div>
            <span className={secondaryStage(item) ? 'stage waiting' : 'stage'}>
              {stageLabel(item)}
            </span>
            <button type="button" className="panel-button" aria-label="Abrir ficha do caso"
              title="Abrir ficha do caso" aria-controls="record" aria-expanded={recordOpen} onClick={onDetails}>
              <Icon name="panel" /><span>Ficha</span>
            </button>
          </div>
        )}
      </div>
      {item && 'status' in item ? <HubspotStream key={item.id} id={item.id} refreshId={refreshId} changes={changes} mobileChat={mobileChat} open={item.status === 'OPEN'} /> :
      <div ref={stream} id="stream" className="stream" tabIndex={0} role="region" aria-label="Mensagens em ordem cronológica">
        {item ? (
          <>
            <div className="date-line">Segunda-feira, 7 de dezembro</div>
            {item.messages.map(message => <Message key={message[1]} message={message} item={item} />)}
          </>
        ) : <div className="empty-pane"><h2>Nenhuma conversa selecionada</h2></div>}
      </div>}
      <footer className="thread-footer">
        <Icon name="chat" />Espelho do WhatsApp<span><Icon name="lock" />Somente leitura</span>
      </footer>
    </section>
  );
}

interface RecordPaneProps {
  item: InboxItem | undefined;
  open: boolean;
  onClose: () => void;
}

function CaseDetails({ item }: { item: InboxItem }) {
  const facts = 'status' in item ? [
    ['Conversa no HubSpot', item.id], ['Contato', item.name],
    ['Situação', stageLabel(item)], ['Última mensagem', formatTimestamp(item.latestMessageTimestamp)],
  ] : [
    ['Imóvel', item.property],
    ['Unidade', item.unit],
    ['Processo', item.process],
    ['Closer responsável', item.owner],
  ];
  return (
    <div className="record-content">
      {'messages' in item && <><div className="next">
        <h3><Icon name="target" />Próximo passo</h3><p>{item.next}</p>
      </div>
      <div className="balance">
        <div className="balance-label">Saldo simulado</div>
        <div className="amount">{item.amount === null ? 'A conferir' : currency.format(item.amount)}</div>
        <small>{item.due ? `Referência · ${item.due}` : 'Sem simulação vigente'}</small>
      </div></>}
      <h3 className="minor-heading">Identificação</h3>
      <dl className="facts">
        {facts.map(([label, value]) => (
          <div className="fact" key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      <a className="record-link" href="./playbook-operacional.html">
        <Icon name="book" />Consultar playbook<Icon name="arrow" />
      </a>
    </div>
  );
}

export function RecordPane({ item, open, onClose }: RecordPaneProps) {
  return (
    <>
      <button type="button" className="record-scrim" aria-label="Fechar ficha do caso" tabIndex={-1} onClick={onClose} />
      <aside id="record" className="record" aria-label="Ficha do caso"
        role={open ? 'dialog' : undefined} aria-modal={open || undefined}>
        {item && (
          <>
            <div className="record-head">
              <h2 className="record-kicker"><Icon name="folder" />Ficha do caso</h2>
              <button type="button" className="record-close" aria-label="Fechar ficha" onClick={onClose}>
                <Icon name="close" />
              </button>
            </div>
            <CaseDetails key={item.id} item={item} />
          </>
        )}
      </aside>
    </>
  );
}
