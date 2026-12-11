import { useCallback, useEffect, useRef, useState } from 'react';
import { visibleCases, type Filter } from './fila';
import { errorMessage, HubspotReadError, readHubspot, type HubspotThread, type QueueResult } from './hubspot';
import { pollIntervalMs, type ConversationChanges } from './useConversationChanges';
import {queueBatch as batch,queuePage as increment} from './pagination';

const empty: QueueResult = {threads: [], updatedAt: '', nextCursor: null, total: 0, openCount: 0, closedCount: 0};
const maximum = 100;

function preservePreview(row: HubspotThread, old?: HubspotThread) {
  return !row.preview && !row.previewUnavailable && old && old.latestMessageTimestamp === row.latestMessageTimestamp
    ? {...row, name: old.name, preview: old.preview, previewUnavailable: old.previewUnavailable}
    : row;
}

export function useHubspotQueue(enabled: boolean, query: string, filter: Filter, changes: ConversationChanges) {
  const [queue, setQueue] = useState(empty);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  const [refreshId, setRefreshId] = useState(0);
  const [manualRevision, setManualRevision] = useState(0);
  const active = useRef<{more: () => void; enrich: (ids: string[]) => void} | null>(null);
  const live = useRef<(update: ConversationChanges) => void>(() => {});
  const lastFilter = useRef('');
  const visibleGoal = useRef(increment);
  const latest = useRef(queue);
  latest.current = queue;
  const refresh = useCallback(() => setRefreshId(n => n + 1), []);
  const more = useCallback(() => active.current?.more(), []);
  const enrich = useCallback((ids: string[]) => active.current?.enrich(ids), []);

  useEffect(() => {
    if (!enabled) return;
    let controller = new AbortController();
    const filterKey = JSON.stringify([query, filter]);
    const filterChanged = filterKey !== lastFilter.current;
    lastFilter.current = filterKey;
    if (filterChanged) {
      visibleGoal.current = increment;
      setQueue(empty);
    }
    let cursor: string | null = null;
    const rows = new Map<string, HubspotThread>();
    let overlay = false;
    const known = new Map((filterChanged ? [] : latest.current.threads).map(row => [row.id,row]));
    const visited = new Set<string>();
    let busy = false;
    let stopped = false;
    let pending:ConversationChanges | undefined;
    let snapshot: QueueResult = empty;
    const requestedPreviews = new Map<string,string>();
    function publish() {
      if (controller.signal.aborted || stopped) return;
      const threads = [...rows.values()];
      if (overlay) threads.sort((a,b) => Date.parse(b.latestMessageTimestamp)-Date.parse(a.latestMessageTimestamp) ||
        b.id.localeCompare(a.id,'en',{numeric:true}));
      setQueue({...snapshot, nextCursor: threads.length < maximum ? cursor : null, threads:threads.slice(0,maximum)});
    }
    function failure(reason: unknown) {
      if (controller.signal.aborted) return;
      if (reason instanceof HubspotReadError && (([401, 403, 404, 409].includes(reason.status) && reason.code!=='queue_cursor') || reason.code==='storage' || reason.code==='configuration')) {
        stopped = true;
        rows.clear();
        cursor = null;
        setQueue(empty);
      }
      setError(errorMessage(reason));
    }
    async function previews(entries: HubspotThread[]) {
      const {signal} = controller;
      if (document.hidden || signal.aborted) return;
      const pending = entries.filter(row => !row.preview && !row.previewUnavailable &&
        requestedPreviews.get(row.id) !== row.latestMessageTimestamp);
      if (!pending.length) return;
      pending.forEach(row=>requestedPreviews.set(row.id,row.latestMessageTimestamp));
      try {
        const params = new URLSearchParams({ids: pending.map(row => row.id).join(',')});
        const data = await readHubspot<{threads: HubspotThread[]}>('/previews?' + params, signal);
        for (const enriched of data.threads) {
          const row = rows.get(enriched.id);
          if (row && row.latestMessageTimestamp === enriched.latestMessageTimestamp) rows.set(row.id,enriched);
        }
        if (!busy || filterChanged || !known.size) publish();
      } catch (reason) {
        if (signal.aborted) return;
        if (reason instanceof HubspotReadError && [401, 403, 409].includes(reason.status)) { failure(reason); return; }
        for (const row of pending) {
          if (rows.get(row.id) === row) rows.set(row.id,{...row,previewUnavailable:true});
        }
        if (!busy || filterChanged || !known.size) publish();
      }
    }
    async function fill(goal: number, initial = false) {
      const {signal} = controller;
      if (busy || stopped || signal.aborted || document.hidden || (!initial && !cursor)) return;
      busy = true;
      setLoading(true);
      setError('');
      let renewed=false;
      try {
        for (;;) {
          const params = new URLSearchParams({limit:String(batch)});
          if (cursor) params.set('cursor',cursor);
          else params.set('fresh','1');
          if (query.trim()) params.set('q',query.trim());
          if (filter === 'open' || filter === 'closed') params.set('status',filter.toUpperCase());
          let result:QueueResult;
          try {
            result = await readHubspot<QueueResult>('?' + params,signal);
          } catch (reason) {
            if (signal.aborted) return;
            if (cursor && !renewed && reason instanceof HubspotReadError && reason.code==='queue_cursor') {
              // Mantém a página exibida e percorre um snapshot novo até a posição solicitada.
              cursor=null; visited.clear(); renewed=true;
              continue;
            }
            throw reason;
          }
          if (signal.aborted || stopped) return;
          cursor = result.nextCursor || null;
          if (cursor && visited.has(cursor)) throw new Error('A página da fila se repetiu. Atualize a fila.');
          if (cursor) visited.add(cursor);
          snapshot = result;
          const added = result.threads.map(row => preservePreview(row,rows.get(row.id) || known.get(row.id)));
          for (const row of added) rows.set(row.id,row);
          if (!initial || filterChanged || !known.size || !cursor || rows.size >= goal) publish();
          if (!cursor || rows.size >= goal || rows.size >= maximum) break;
        }
      } catch (reason) { if (!signal.aborted) failure(reason); }
      finally {
        if (!signal.aborted) {
          busy = false;
          setLoading(false);
          flushPending();
        }
      }
    }
    active.current = {more() {
      if (busy || stopped || !cursor) return;
      visibleGoal.current = Math.min(maximum, rows.size + increment);
      void fill(visibleGoal.current);
    }, enrich(ids) {
      if (stopped || snapshot.stale || controller.signal.aborted || document.hidden) return;
      const visible = ids.map(id=>rows.get(id)).filter((r): r is HubspotThread=>!!r);
      for (let i=0;i<visible.length;i+=batch) void previews(visible.slice(i,i+batch));
    }};
    async function updateLive(update?: ConversationChanges) {
      if (stopped || update?.sequence===0) return;
      const {signal}=controller;
      const removed = update?.threadIds.filter(id => ['removed','privacy'].includes(update.kinds[id])) || [];
      for (const id of removed) rows.delete(id);
      if (removed.length) {
        publish();
        stopped = true;
        controller.abort();
        refresh();
        return;
      }
      if (signal.aborted || document.hidden) return;
      if (busy) {
        if (update) pending=pending ? {sequence:update.sequence, reset:pending.reset || update.reset,
          threadIds:[...new Set([...pending.threadIds,...update.threadIds])], kinds:{...pending.kinds,...update.kinds}} : update;
        return;
      }
      if (update?.reset) {refresh(); return;}
      busy = true;
      try {
        const params = new URLSearchParams({limit:String(batch),fresh:'1'});
        if (query.trim()) params.set('q',query.trim());
        if (filter==='open' || filter==='closed') params.set('status',filter.toUpperCase());
        const head = await readHubspot<QueueResult>('?'+params,signal);
        if (signal.aborted || stopped) return;
        const headIds = new Set(head.threads.map(r=>r.id));
        const complete=!!snapshot.updatedAt && !cursor && head.threads.some(row=>rows.has(row.id));
        const older = update?.threadIds.filter(id=>rows.has(id) && !headIds.has(id)) || [];
        if (older.length > batch) {refresh(); return;}
        const touched = older.length ? await readHubspot<{threads:HubspotThread[]}>('/previews?'+new URLSearchParams({ids:older.join(',')}),signal) : {threads:[]};
        if (signal.aborted || stopped) return;
        for (const id of older) rows.delete(id);
        for (const row of touched.threads) {
          if (visibleCases([row],query,filter).length) rows.set(row.id,row);
        }
        const oldest = head.threads.at(-1);
        for (const [id,row] of rows) {
          if (!headIds.has(id) && (!head.nextCursor || (oldest && Date.parse(row.latestMessageTimestamp)>Date.parse(oldest.latestMessageTimestamp)))) rows.delete(id);
        }
        const changed = head.threads.map(row=>preservePreview(row,rows.get(row.id)));
        for (const row of changed) rows.set(row.id,row);
        snapshot = head;
        // A continuação parte sempre do snapshot recente. A deduplicação conserva o que a closer já carregou.
        cursor=complete ? null : head.nextCursor;
        visited.clear();
        if (cursor) visited.add(cursor);
        setError('');
        overlay = true;
        publish();
      } catch (reason) {if (!signal.aborted) failure(reason);}
      finally {
        if (!signal.aborted) {busy = false; flushPending();}
      }
    }
    function flushPending() {
      const update=pending;
      pending=undefined;
      if (update && !stopped) void updateLive(update);
    }
    live.current = update => {void updateLive(update);};
    const start = window.setTimeout(() => { void fill(visibleGoal.current,true); }, query.trim() && filterChanged ? 160 : 0);
    function poll() {
      if (!busy && !document.hidden && !stopped) {
        if (!rows.size && !snapshot.updatedAt) void fill(visibleGoal.current,true);
        else void updateLive();
      }
    }
    function visibility() {
      if (document.hidden) {
        controller.abort();
        busy=false; pending=undefined;
        requestedPreviews.clear();
      } else {
        controller=new AbortController();
        if (!snapshot.updatedAt) { void fill(visibleGoal.current,true); return; }
        setLoading(false);
        void updateLive().then(()=>{
          if (rows.size<visibleGoal.current && cursor) void fill(visibleGoal.current);
        });
      }
    }
    const interval=window.setInterval(poll,pollIntervalMs);
    document.addEventListener('visibilitychange',visibility);
    return () => {
      controller.abort();
      window.clearTimeout(start);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange',visibility);
      active.current = null;
      live.current = () => {};
    };
  }, [enabled, query, filter, refreshId, refresh]);

  useEffect(() => { live.current(changes); }, [changes]);

  const unavailablePreviews = Math.max(queue.unavailablePreviews ?? 0, queue.threads.filter(row=>row.previewUnavailable).length);
  return {...queue, loading, error, refresh: () => {setManualRevision(n => n + 1); refresh();}, more, enrich, manualRevision, unavailablePreviews};
}
