import { useEffect, useRef, useState } from 'react';
import { compareMessages } from '../../../shared/customer-turns.mjs';
import { errorMessage, HubspotReadError, readHubspot, type HistoryPage, type HubspotMessage } from './hubspot';
import { pollIntervalMs, type ConversationChanges } from './useConversationChanges';
import {historyPage as pageSize} from './pagination';

type Update = 'initial' | 'earlier' | 'live';
type History = { messages: HubspotMessage[]; more: boolean; revisions: Map<string,number>; coverage?:HistoryPage['coverage'] };
const empty: History = {messages: [], more: false, revisions:new Map()};

function ordered(rows: HubspotMessage[]) {
  return [...new Map(rows.map(row => [row.id,row])).values()].sort(compareMessages);
}
function content(row:HubspotMessage) {
  return JSON.stringify([row.id,row.kind,row.createdAt,row.author,!!row.automated,row.text,
    row.attachments?.map(a=>[a.fileId,a.name,a.status]) || []]);
}

export function useConversationHistory(id: string, visible:boolean, refreshId: number, changes: ConversationChanges, onUpdate: (mode: Update, arrivals: boolean) => void) {
  const [data,setData] = useState(empty);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState('');
  const active = useRef<{loadMore:()=>void; retry:()=>void; refresh:(reset:boolean)=>void; revoke:()=>void; resume:()=>void; pause:()=>void; poll:()=>void} | null>(null);
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;

  useEffect(() => {
    let controller = new AbortController();
    let paused = true, revoked = false, removed = false, revision = 0;
    let shown: HubspotMessage[] = [];
    let spare: HubspotMessage[] = [];
    let after: string | null = null;
    let coverage:HistoryPage['coverage'];
    let revisions = new Map<string,number>();
    let loadingPage = false;
    let pendingRefresh: 'latest' | 'reset' | undefined;
    let retry = () => { void extend(true); };
    let lastMetadata = '';
    function publish(mode: Update, next: HubspotMessage[]) {
      if (paused || revoked) return;
      const metadata=JSON.stringify([!!after || !!spare.length,coverage]);
      if (mode==='live' && next.length===shown.length && next.every((m,i)=>content(m)===content(shown[i]))) {
        if (metadata!==lastMetadata) setData({messages:shown, more:!!after || !!spare.length, revisions,coverage});
        lastMetadata=metadata;
        return;
      }
      lastMetadata=metadata;
      const previous = shown.at(-1);
      const arrivals = !!previous && !!next.length && compareMessages(next[next.length - 1],previous) > 0;
      if (mode === 'live') {
        const latest = new Map(next.map(m=>[m.id,m]));
        const changed:HubspotMessage[] = [];
        for (const old of shown) {
          const current=latest.get(old.id);
          if (!current) changed.push(old);
          else if (content(old)!==content(current)) changed.push(old,current);
        }
        const known = new Set(shown.map(m => m.id));
        if (previous) changed.push(...next.filter(m=>!known.has(m.id) && compareMessages(m,previous)<=0));
        if (changed.length) {
          const earliest = changed.sort(compareMessages)[0];
          revision++;
          revisions = new Map(next.map(m=>[m.id,compareMessages(m,earliest)>=0 ? revision : revisions.get(m.id) || 0]));
        }
      }
      onUpdateRef.current(mode, arrivals);
      shown = next;
      setData({messages:shown, more:!!after || !!spare.length, revisions,coverage});
    }
    async function page(cursor: string | null, signal:AbortSignal) {
      const params = new URLSearchParams({limit:String(pageSize)});
      if (cursor) params.set('after',cursor);
      else params.set('fresh','1');
      return readHubspot<HistoryPage>('/'+encodeURIComponent(id)+'/messages?'+params,signal);
    }
    function failure(reason: unknown) {
      if (paused || revoked) return;
      if (reason instanceof HubspotReadError && [401,403,404,409].includes(reason.status)) {
        shown = []; spare = []; after = null;
        revoked = true;
        setData(empty);
      }
      setError(errorMessage(reason));
    }
    function done(signal:AbortSignal) {
      if (signal.aborted) return;
      loadingPage = false;
      setLoading(false);
      if (pendingRefresh) {
        const reset = pendingRefresh === 'reset';
        pendingRefresh = undefined;
        void updateLatest(reset);
      }
    }
    async function extend(initial: boolean) {
      if (loadingPage || paused || revoked) return;
      const {signal} = controller;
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
            const result = await page(first ? null : after,signal);
            if (signal.aborted) return;
            first = false;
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
        if (signal.aborted) return;
        retry = () => { if (!shown.length) void extend(true); else void updateLatest(true); };
        if (shown.length && reason instanceof HubspotReadError && reason.code === 'history_cursor') pendingRefresh = 'reset';
        else failure(reason);
      } finally {done(signal);}
    }
    async function updateLatest(reset: boolean) {
      if (paused || revoked) return;
      const {signal} = controller;
      if (loadingPage) {
        if (!pendingRefresh || reset) pendingRefresh = reset ? 'reset' : 'latest';
        return;
      }
      if (!shown.length) {void extend(true); return;}
      loadingPage = true;
      const firstVisible = shown[0];
      const previous = new Set(shown.map(row => row.id));
      let cursor: string | null = null;
      const rows: HubspotMessage[] = [];
      const visited = new Set<string>();
      try {
        do {
          const result = await page(cursor,signal);
          if (signal.aborted) return;
          coverage=result.coverage;
          rows.push(...result.messages);
          cursor = result.nextAfter;
          if (cursor && visited.has(cursor)) throw new Error('Não foi possível confirmar a continuidade do histórico.');
          if (cursor) visited.add(cursor);
          if (reset ? result.messages.some(m=>compareMessages(m,firstVisible)<=0) : result.messages.some(m=>previous.has(m.id))) break;
        } while (cursor);
        setError('');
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
          const older = cursor && fresh.length ? shown.filter(m=>compareMessages(m,fresh[0])<0) : [];
          if (!older.length) {after=cursor; spare=[];}
          const next = ordered([...older,...fresh]);
          publish('live',next);
        }
      } catch (reason) {
        if (signal.aborted) return;
        retry = () => {void updateLatest(true);};
        failure(reason);
      } finally {done(signal);}
    }
    active.current = {
      loadMore: () => {void extend(false);},
      retry: () => {if (!removed) {revoked=false; retry();}},
      refresh: reset => {if (reset && !removed) revoked=false; void updateLatest(reset);},
      poll: () => {if (!loadingPage) void updateLatest(false);},
      resume: () => {
        if (!paused || revoked) return;
        paused=false;
        controller=new AbortController();
        void updateLatest(false);
      },
      pause: () => {paused=true; controller.abort(); loadingPage=false; pendingRefresh=undefined;},
      revoke: () => {
        removed=revoked=true;
        controller.abort();
        setData(empty);
        setError('A conversa saiu da caixa de WhatsApp.');
        setLoading(false);
      }
    };
    return () => {controller.abort();active.current = null;};
  }, [id]);

  useEffect(() => {
    const reader=active.current;
    if (!visible || !reader) return;
    reader.resume();
    const timer=window.setInterval(reader.poll,pollIntervalMs);
    return () => { window.clearInterval(timer); reader.pause(); };
  },[id,visible]);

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

  const refreshLatest=useRef(()=>active.current?.refresh(false)).current;
  return {...data, loading, error, refreshLatest, loadMore:() => active.current?.loadMore(), retry:() => active.current?.retry()};
}
