import { useEffect, useRef, useState } from 'react';
import { compareMessages } from '../../../shared/customer-turns.mjs';
import { errorMessage, HubspotReadError, readHubspot, type HistoryPage, type HubspotMessage } from './hubspot';
import type { ConversationChanges } from './useConversationChanges';
import {historyPage as pageSize} from './pagination';

type Update = 'initial' | 'earlier' | 'live';
type History = { messages: HubspotMessage[]; more: boolean; mirror: boolean; incomingId?: string; coverage?:HistoryPage['coverage'] };
const empty: History = {messages: [], more: false, mirror: false};

function ordered(rows: HubspotMessage[]) {
  return [...new Map(rows.map(row => [row.id,row])).values()].sort(compareMessages);
}

export function useConversationHistory(id: string, refreshId: number, changes: ConversationChanges, onUpdate: (mode: Update, arrivals: boolean) => void) {
  const [data,setData] = useState(empty);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState('');
  const active = useRef<{loadMore:()=>void; retry:()=>void; refresh:(reset:boolean)=>void; revoke:()=>void} | null>(null);
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    let shown: HubspotMessage[] = [];
    let spare: HubspotMessage[] = [];
    let after: string | null = null;
    let mirror = false;
    let coverage:HistoryPage['coverage'];
    let incomingId: string | undefined;
    let loadingPage = false;
    let pendingRefresh: 'latest' | 'reset' | undefined;
    let retry = () => { void extend(true); };
    function publish(mode: Update, next: HubspotMessage[]) {
      if (signal.aborted) return;
      const previous = shown.at(-1);
      const arrivals = !!previous && !!next.length && compareMessages(next[next.length - 1],previous) > 0;
      if (mode === 'live' && previous) {
        const known = new Set(shown.map(message => message.id));
        for (const message of next) {
          if (message.kind === 'in' && !known.has(message.id) && compareMessages(message,shown[0]) >= 0) incomingId = message.id;
        }
      }
      onUpdateRef.current(mode, arrivals);
      shown = next;
      setData({messages:shown, more:!!after || !!spare.length, mirror, incomingId,coverage});
    }
    async function page(cursor: string | null) {
      const params = new URLSearchParams({limit:String(pageSize)});
      if (cursor) params.set('after',cursor);
      return readHubspot<HistoryPage>('/'+encodeURIComponent(id)+'/messages?'+params,signal);
    }
    function failure(reason: unknown) {
      if (signal.aborted) return;
      if (reason instanceof HubspotReadError && [401,403,404,409,503].includes(reason.status)) {
        shown = []; spare = []; after = null;
        setData(empty);
      }
      setError(errorMessage(reason));
    }
    function done() {
      loadingPage = false;
      if (signal.aborted) return;
      setLoading(false);
      if (pendingRefresh) {
        const reset = pendingRefresh === 'reset';
        pendingRefresh = undefined;
        void updateLatest(reset);
      }
    }
    async function extend(initial: boolean) {
      if (loadingPage || signal.aborted) return;
      const goal = initial ? pageSize : shown.length + pageSize;
      loadingPage = true;
      setLoading(true);
      setError('');
      let mode: Update = initial && !shown.length ? 'initial' : 'earlier';
      let first = initial && !shown.length;
      const visited = new Set<string>();
      try {
        while (shown.length < goal) {
          if (!spare.length) {
            if (!first && !after) break;
            if (after && visited.has(after)) throw new Error('A página de mensagens se repetiu. Atualize a conversa.');
            if (after) visited.add(after);
            const result = await page(first ? null : after);
            if (signal.aborted) return;
            first = false;
            mirror = result.source === 'mirror' || result.scheduled === true;
            coverage=result.coverage;
            const known = new Set(shown.map(row => row.id));
            spare = ordered(result.messages).filter(row => !known.has(row.id));
            after = result.nextAfter;
          }
          const count = Math.min(spare.length,goal-shown.length);
          const take = spare.splice(spare.length-count,count);
          publish(mode,ordered([...shown,...take]));
          mode = 'earlier';
          if (!after && !spare.length) break;
        }
      } catch (reason) {
        retry = () => { if (!shown.length) void extend(true); else void updateLatest(true); };
        if (shown.length && reason instanceof HubspotReadError && reason.code === 'history_cursor') pendingRefresh = 'reset';
        else failure(reason);
      } finally {done();}
    }
    async function updateLatest(reset: boolean) {
      if (loadingPage) {
        if (!pendingRefresh || reset) pendingRefresh = reset ? 'reset' : 'latest';
        return;
      }
      if (!shown.length) {void extend(true); return;}
      loadingPage = true;
      setError('');
      const firstVisible = shown[0];
      const previous = new Set(shown.map(row => row.id));
      let cursor: string | null = null;
      const rows: HubspotMessage[] = [];
      const visited = new Set<string>();
      try {
        do {
          const result = await page(cursor);
          if (signal.aborted) return;
          mirror = result.source === 'mirror' || result.scheduled === true;
          coverage=result.coverage;
          rows.push(...result.messages);
          cursor = result.nextAfter;
          if (cursor && visited.has(cursor)) throw new Error('Não foi possível confirmar a continuidade do histórico.');
          if (cursor) visited.add(cursor);
          if (reset ? result.messages.some(m=>compareMessages(m,firstVisible)<=0) : result.messages.some(m=>previous.has(m.id))) break;
        } while (cursor);
        const fresh = ordered(rows);
        if (reset || !fresh.some(m=>previous.has(m.id))) {
          const before = fresh.filter(m=>compareMessages(m,firstVisible)<0);
          const retained = fresh.slice(before.length);
          // Uma revogação ou exclusão pode remover toda a janela anteriormente visível.
          const needed = Math.min(before.length,Math.max(0,pageSize-retained.length));
          const cut = before.length-needed;
          spare = before.slice(0,cut);
          after = cursor;
          publish('live',fresh.slice(cut));
        } else {
          publish('live',ordered([...shown,...fresh]));
        }
      } catch (reason) {
        retry = () => {void updateLatest(true);};
        failure(reason);
      } finally {done();}
    }
    active.current = {
      loadMore: () => {void extend(false);},
      retry: () => retry(),
      refresh: reset => {void updateLatest(reset);},
      revoke: () => {
        controller.abort();
        setData(empty);
        setError('A conversa saiu da caixa de WhatsApp.');
        setLoading(false);
      }
    };
    void extend(true);
    return () => {controller.abort();active.current = null;};
  }, [id]);

  const lastRefresh = useRef(refreshId);
  useEffect(() => {
    if (lastRefresh.current !== refreshId) active.current?.refresh(true);
    lastRefresh.current = refreshId;
  }, [refreshId]);
  const lastChange = useRef(changes.sequence);
  useEffect(() => {
    if (lastChange.current !== changes.sequence) {
      const kind = changes.kinds[id];
      if (kind === 'removed' || kind === 'privacy') active.current?.revoke();
      else if (changes.reset || changes.threadIds.includes(id)) active.current?.refresh(changes.reset || kind === 'history');
    }
    lastChange.current = changes.sequence;
  }, [id, changes]);

  return {...data, loading, error, loadMore:() => active.current?.loadMore(), retry:() => active.current?.retry()};
}
