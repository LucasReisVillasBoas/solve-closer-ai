import { customerTurns, compareMessages, isCloserReply } from '../shared/customer-turns.mjs';

const maxTurnEntries = 256;
const maxBackground = 120;

// O provedor pagina da mensagem mais nova para a mais antiga. Apenas os
// cursores descobertos a partir da primeira página pertencem à cadeia da mesa.
export function createHistoryWindow(now = Date.now) {
  const threads = new Map();
  const ttl = 10 * 60_000;

  function unindex(thread, page) {
    for (const id of page.entries) {
      if (thread.restored.get(id)?.cursor === page.cursor) thread.restored.delete(id);
      const cursors = thread.index.get(id);
      cursors.delete(page.cursor);
      if (!cursors.size) thread.index.delete(id);
    }
  }
  function truncate(thread, count) {
    for (const page of thread.chain.splice(count)) {
      unindex(thread, page);
      thread.positions.delete(page.cursor);
      thread.content.delete(page.cursor);
    }
  }
  function live(id) {
    const thread = threads.get(id);
    if (!thread) return null;
    const expired = thread.chain.findIndex(p => now() - p.at >= ttl);
    if (expired >= 0) truncate(thread, expired);
    if (!thread.chain.length) { threads.delete(id); return null; }
    return thread;
  }
  function remember(id, after, data) {
    const at = now();
    for (const [key, value] of threads) if (at - value.at >= ttl) threads.delete(key);
    const thread = live(id) ?? { binding: Symbol(), chain: [], positions: new Map(), index: new Map(), content: new Map(), restored:new Map() };
    const cursor = after || '';
    const position = thread.positions.get(cursor) ?? thread.chain.length;
    if (cursor && (position === 0 || thread.chain[position - 1].next !== cursor)) return;
    const old = thread.chain[position];
    if (old) {
      if (old.next !== data.nextAfter) truncate(thread, position + 1);
      unindex(thread, old);
    }
    const publicMessages = data.messages.filter(m => m.kind === 'in' || m.kind === 'out');
    const page = { cursor, at, next: data.nextAfter, oldest: null, entries: [], boundaries: [], publicCount:publicMessages.length };
    for (const m of publicMessages) {
      if (!page.oldest || m.createdAt < page.oldest) page.oldest = m.createdAt;
      if (m.kind === 'in' || isCloserReply(m)) page.boundaries.push({id:m.id, createdAt:m.createdAt, kind:m.kind});
      if (m.kind !== 'in' || page.entries.includes(m.id)) continue;
      page.entries.push(m.id);
      if (!thread.index.has(m.id)) thread.index.set(m.id, new Set());
      thread.index.get(m.id).add(cursor);
    }
    thread.chain[position] = page;
    thread.positions.set(cursor, position);
    thread.content.delete(cursor);
    thread.content.set(cursor, publicMessages);
    if (thread.content.size > 32) {
      const oldest = [...thread.content.keys()].find(key => key !== '' && key !== cursor);
      thread.content.delete(oldest);
    }
    thread.at = at;
    threads.delete(id);
    threads.set(id, thread);
    if (threads.size > 100) threads.delete(threads.keys().next().value);
  }
  function cursorFor(id, target) {
    const thread = live(id);
    const cursors = thread?.index.get(target);
    if (!cursors) return null;
    // Páginas consecutivas podem repetir uma mensagem se a fila mudar durante a navegação.
    for (const cursor of cursors) if (thread.content.has(cursor)) return cursor;
    return cursors.values().next().value;
  }
  function contentPrefix(thread, entry, group, boundary, restore = false) {
    const rows = new Map();
    let partial = Boolean(thread.chain.at(-1).next);
    for (const page of thread.chain) {
      const content = thread.content.get(page.cursor);
      if (!content) {
        const covered = restore && page.entries.length === page.publicCount && page.entries.every(id => group.has(id) && thread.restored.has(id));
        if (!covered && page.oldest && page.oldest < entry.createdAt) partial = true;
        continue;
      }
      for (const m of content) {
        // Uma fala do próprio bloco com horário empatado tem ordem determinística na mesa.
        if ((m.createdAt < entry.createdAt || group.has(m.id)) && !rows.has(m.id)) rows.set(m.id, m);
      }
    }
    // Uma página recuperada pode expulsar outra do mesmo bloco. Retenha até 256
    // entradas já reunidas, com origem invalidada quando o respectivo cursor muda.
    if (restore) {
      for (const id of group) {
        const value = thread.restored.get(id);
        if (!rows.has(id) && value) rows.set(id,value.message);
        else if (rows.has(id)) {
          const cursor = [...thread.index.get(id)].find(key => thread.content.has(key));
          if (cursor !== undefined) {
            thread.restored.delete(id);
            thread.restored.set(id,{cursor,message:rows.get(id)});
          }
        }
      }
      while (thread.restored.size > maxTurnEntries) thread.restored.delete(thread.restored.keys().next().value);
    }
    let ordered = [...rows.values()].sort(compareMessages);
    if (boundary && !rows.has(boundary.id) && ordered.some(m => m.kind === 'in' && !group.has(m.id))) {
      // A closer encerrou o bloco anterior, mas a sua mensagem foi descartada
      // ou empata com o corte. Falas sem essa fronteira não compõem o pedido atual.
      ordered = ordered.filter(m => compareMessages(m,boundary) > 0);
      partial = true;
    }
    const members = ordered.filter(m => group.has(m.id));
    const background = ordered.filter(m => !group.has(m.id));
    const messages = [...background.slice(-maxBackground), ...members.slice(-maxTurnEntries)].sort(compareMessages);
    return {messages, partial:partial || background.length > maxBackground, members};
  }
  function prefix(id, target) {
    const cursor = cursorFor(id, target);
    if (cursor === null) return null;
    const thread = threads.get(id);
    const entry = thread.content.get(cursor)?.find(m => m.id === target && m.kind === 'in');
    if (!entry) return null;
    const {messages, partial} = contentPrefix(thread, entry, new Set([target]));
    return {messages, partial};
  }
  function turn(id, target) {
    const thread = live(id);
    if (!thread?.index.has(target)) return null;
    const points = new Map();
    for (const page of thread.chain) for (const point of page.boundaries) {
      if (!points.has(point.id)) points.set(point.id, point);
    }
    const ordered = [...points.values()].sort(compareMessages);
    const block = customerTurns(ordered).find(item => item.messageIds.includes(target));
    if (!block) return null;
    const tail = points.get(block.lastId);
    const ids = new Set(block.messageIds);
    const first = points.get(block.messageIds[0]);
    const boundary = ordered.findLast(p => p.kind === 'out' && compareMessages(p,first) < 0);
    const {messages, partial, members} = contentPrefix(thread, tail, ids, boundary, ids.size <= maxTurnEntries);
    const available = new Set(members.map(m => m.id));
    const missing = [...block.messageIds].reverse().find(id => !available.has(id));
    const next = thread.chain.at(-1).next;
    const missingBeginning = Boolean(next && !boundary);
    const turnTooLarge = ids.size > maxTurnEntries;
    const turnIncomplete = Boolean(missing || missingBeginning);
    // Os cursores disponíveis foram fornecidos pelo HubSpot na cadeia autorizada.
    const recoverCursor = missing ? cursorFor(id, missing) : (missingBeginning && !thread.positions.has(next) ? next : null);
    return {messages, partial:partial || turnIncomplete, turnMessageIds:block.messageIds, superseded:block.lastId !== target,
      turnIncomplete, turnTooLarge, open:block.open, recoverCursor};
  }
  function retain(ids) {
    const allowed = new Set(ids);
    for (const id of threads.keys()) if (!allowed.has(id)) threads.delete(id);
  }
  return { remember, prefix, turn, cursorFor, retain, binding: id => live(id)?.binding, forget: id => threads.delete(id) };
}
