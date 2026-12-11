import { useEffect, useRef, useState } from 'react';
import { errorMessage } from './hubspot';
import { HubspotTabs } from '../governanca/HubspotTabs';
import './settings.css';

interface Connection {
  configured: boolean;
  environmentTokenAvailable: boolean;
  credentialSource: 'environment' | 'stored' | null;
  source: string | null;
  inboxId: string | null;
  channelAccountId: string | null;
}

interface Discovery {
  inboxes: { id: string; name: string }[];
  accounts: { id: string; inboxId: string; name: string }[];
}

async function request<T>(method: string, path: string, signal: AbortSignal, body?: object): Promise<T> {
  const response = await fetch('/api/config/hubspot' + path, {
    method, signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    headers: body ? { Accept: 'application/json', 'Content-Type': 'application/json' } : { Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('O servidor de configuração local está indisponível.');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Não foi possível concluir a operação.');
  return result;
}

export function HubspotSettings() {
  const token = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [catalog, setCatalog] = useState<Discovery | null>(null);
  const [inboxId, setInboxId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [hasToken, setHasToken] = useState(false);
  const [busy, setBusy] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    setBusy('load');
    setError('');
    request<Connection>('GET', '', controller.signal)
      .then(status => { if (!controller.signal.aborted) setConnection(status); })
      .catch(reason => { if (!controller.signal.aborted) setError(errorMessage(reason)); })
      .finally(() => { if (!controller.signal.aborted) setBusy(''); });
    return () => active.current?.abort();
  }, [revision]);

  function resetDiscovery() {
    setCatalog(null);
    setInboxId('');
    setAccountId('');
    setConfirmRemove(false);
  }

  async function run(action: 'test' | 'save' | 'remove') {
    if (busy) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(action);
    setNotice('');
    setError('');
    const value = token.current?.value.trim();
    const credential = value ? { token: value } : {};
    try {
      if (action === 'test') {
        resetDiscovery();
        const next = await request<Discovery>('POST', '/test', controller.signal, credential);
        if (controller.signal.aborted) return;
        setCatalog(next);
        setNotice(next.accounts.length ? 'Conexão testada. Selecione a caixa e a conta de WhatsApp.' :
          'Conexão testada. Nenhuma conta de WhatsApp disponível para esta credencial.');
      } else {
        const next = action === 'remove'
          ? await request<Connection>('DELETE', '', controller.signal)
          : await request<Connection>('PUT', '', controller.signal, { ...credential, inboxId, channelAccountId: accountId });
        if (controller.signal.aborted) return;
        setConnection(next);
        if (token.current) token.current.value = '';
        setHasToken(false);
        resetDiscovery();
        setNotice(action === 'save' ? 'Configuração salva. A fila já pode ser consultada.' : next.configured
          ? 'Configuração removida. Há outra conexão disponível no servidor.' : 'HubSpot desconectado.');
      }
    } catch (reason) {
      if (!controller.signal.aborted) {
        const message = errorMessage(reason);
        setError(value && message.includes(value) ? 'O teste da credencial falhou. Verifique as permissões no HubSpot.' : message);
      }
    } finally {
      if (!controller.signal.aborted) setBusy('');
    }
  }

  const accounts = catalog?.accounts.filter(account => account.inboxId === inboxId) ?? [];
  return <main id="configuracoes" className="settings-page">
    <header className="hero"><div><div className="eyebrow"><span />Configurações</div><h1 tabIndex={-1}>HubSpot</h1></div></header>
    <HubspotTabs active="connection" />
    <div className="settings-body">
      <section className="settings-card" aria-label="Configuração do HubSpot">
        <header className="settings-head"><div><h2>Conexão da mesa</h2>
          <p>Escolha de qual caixa e conta de WhatsApp a mesa vai ler as conversas.</p></div>
          {connection && <span className={'settings-badge' + (connection.configured ? ' connected' : '')}>{connection.configured ? 'Configurada' : 'Desconectada'}</span>}
        </header>
        {busy === 'load' && <p role="status">Carregando configuração…</p>}
        {connection && <>
          {connection.configured && <dl className="settings-current">
            <div><dt>Caixa atual</dt><dd>{connection.inboxId || 'Indisponível'}</dd></div>
            <div><dt>Conta WhatsApp atual</dt><dd>{connection.channelAccountId || 'Indisponível'}</dd></div>
            {connection.credentialSource && <div><dt>Credencial em uso</dt>
              <dd>{connection.credentialSource === 'environment' ? 'Token de ambiente' : 'Token salvo na configuração'}</dd></div>}
            {connection.source === 'session' && <div><dt>Duração da conexão</dt><dd>Até reiniciar o servidor local</dd></div>}
          </dl>}
          <div className="settings-form">
            <label htmlFor="hub-token">{connection.configured ? 'Substituir token' : 'Token de acesso'}</label>
            <p id="token-hint">{connection.environmentTokenAvailable
              ? 'Token de ambiente disponível. Deixe o campo vazio para testar e salvar com ele, ou digite outro token.'
              : connection.configured ? 'Deixe em branco para usar a credencial atual.' : 'Insira o token do aplicativo privado da Solve.'}</p>
            <input ref={token} id="hub-token" type="password" spellCheck={false} autoComplete="off"
              aria-describedby="token-hint" disabled={!!busy} onChange={event => {
                setHasToken(Boolean(event.currentTarget.value.trim()));
                resetDiscovery(); setError(''); setNotice('');
              }} />
            <button className="settings-button" type="button" disabled={!!busy || (!hasToken && !connection.configured && !connection.environmentTokenAvailable)}
              onClick={() => void run('test')}>{busy === 'test' ? 'Testando…' : 'Testar conexão'}</button>
            {catalog && <div className="settings-selection">
              <label htmlFor="hub-inbox">Caixa de entrada</label>
              <select id="hub-inbox" value={inboxId} disabled={!!busy || !catalog.inboxes.length}
                onChange={event => { setInboxId(event.target.value); setAccountId(''); setError(''); }}>
                <option value="">Selecione uma caixa</option>
                {catalog.inboxes.map(inbox => <option key={inbox.id} value={inbox.id}>{inbox.name} · {inbox.id}</option>)}
              </select>
              <label htmlFor="hub-account">Conta de WhatsApp</label>
              <select id="hub-account" value={accountId} disabled={!!busy || !accounts.length}
                onChange={event => { setAccountId(event.target.value); setError(''); }}>
                <option value="">Selecione a conta</option>
                {accounts.map(account => <option key={account.id} value={account.id}>{account.name} · {account.id}</option>)}
              </select>
              {inboxId && !accounts.length && <p>Nenhuma conta de WhatsApp disponível nesta caixa.</p>}
              <button className="settings-button primary" type="button" onClick={() => void run('save')}
                disabled={!!busy || !accountId}>{busy === 'save' ? 'Salvando…' : 'Salvar configuração'}</button>
            </div>}
          </div>
        </>}
        {notice && <p className="settings-notice" role="status">{notice}</p>}
        {error && <div className="settings-error"><p role="alert">{error}</p>{!connection &&
          <button className="settings-button" disabled={!!busy} onClick={() => setRevision(n => n + 1)}>Tentar novamente</button>}</div>}
        {connection?.configured && <div className="settings-disconnect">
          {confirmRemove ? <><p>Desconectar esta mesa do HubSpot?</p><div>
            <button className="settings-button danger" disabled={!!busy} onClick={() => void run('remove')}>{busy === 'remove' ? 'Desconectando…' : 'Confirmar desconexão'}</button>
            <button className="settings-button" disabled={!!busy} onClick={() => setConfirmRemove(false)}>Cancelar</button></div></>
            : <button className="settings-button danger" disabled={!!busy} onClick={() => setConfirmRemove(true)}>Desconectar</button>}
        </div>}
      </section>
      <a className="settings-back" href="#mesa">Voltar às conversas</a>
    </div>
  </main>;
}
