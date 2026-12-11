import { useEffect, useState, useSyncExternalStore } from 'react';

export const pollIntervalMs = 5000;
function subscribeVisibility(notify: () => void) {
  document.addEventListener('visibilitychange',notify);
  return () => document.removeEventListener('visibilitychange',notify);
}
export function usePageVisible() {
  return useSyncExternalStore(subscribeVisibility, () => !document.hidden);
}

export interface ConversationChanges {
  sequence: number;
  reset: boolean;
  threadIds: string[];
  kinds: Record<string,string>;
}

export function useConversationChanges(enabled: boolean) {
  const [changes, setChanges] = useState<ConversationChanges>({sequence: 0, reset: false, threadIds: [], kinds:{}});

  useEffect(() => {
    if (!enabled) return;
    // A resposta HTTP 204 encerra a assinatura no modo de leitura direta.
    const feed = new EventSource('/api/hubspot/live');
    const kinds = new Map<string,string>();
    let reset = false;
    let timer: number | undefined;
    function publish() {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        const update = {reset, threadIds: [...kinds.keys()], kinds:Object.fromEntries(kinds)};
        kinds.clear();
        reset = false;
        timer = undefined;
        setChanges(previous => ({...update, sequence: previous.sequence + 1}));
      }, 120);
    }
    function changed(event: MessageEvent<string>) {
      try {
        const change = JSON.parse(event.data);
        if (typeof change.threadId === 'string') {
          const last = kinds.get(change.threadId);
          if (last !== 'privacy' && last !== 'removed' && (last !== 'history' || ['removed','privacy'].includes(change.kind))) {
            kinds.set(change.threadId, change.kind);
          }
        }
        else reset = true;
      } catch { reset = true; }
      publish();
    }
    function resetSnapshot() {
      reset = true;
      publish();
    }
    feed.addEventListener('change', changed);
    feed.addEventListener('reset', resetSnapshot);
    return () => {
      feed.close();
      window.clearTimeout(timer);
    };
  }, [enabled]);
  return changes;
}
