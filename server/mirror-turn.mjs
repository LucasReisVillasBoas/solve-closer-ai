import { createHash } from 'node:crypto';
import { compareMessages, customerTurns, isCloserReply } from '../shared/customer-turns.mjs';
import { ConnectionError } from './discovery.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const changed = () => new ConnectionError(409,'changed','Atualize a conversa para conferir a orientação.');

// Feed e mesa calculam a mesma chave a partir do histórico autorizado.
export async function mirrorTurn(mirror, scope, threadId, messageId, {currentScope, openOnly=false}={}) {
  const binding = digest([scope.inboxId,scope.channelAccountId,scope.version]);
  async function read() {
    const rows=new Map(), cursors=new Set();
    let after=null, revision;
    do {
      const page=await mirror.history(scope,threadId,after,20);
      if (!page) return null;
      if (page.coverage?.complete===false) return {turnIncomplete:true};
      if (revision !== undefined && page.revision !== revision) throw changed();
      revision=page.revision;
      for (const message of page.messages) rows.set(message.id,message);
      after=page.nextAfter;
      if (after && (!after.startsWith('mirror:') || cursors.has(after))) throw changed();
      if (after) cursors.add(after);
      const ordered=[...rows.values()].sort(compareMessages);
      const group=customerTurns(ordered).find(g=>g.messageIds.includes(messageId));
      if (!group) continue;
      const first=ordered.findIndex(m=>m.id===group.messageIds[0]);
      const before=ordered.slice(0,first).filter(m=>m.kind!=='note');
      const startKnown=!after || before.some(isCloserReply);
      if (group.lastId!==messageId || (openOnly && !group.open)) return {superseded:true};
      if (group.messageIds.length>256) return {turnTooLarge:true};
      if (after && (!startKnown || before.length<120)) continue;
      const last=ordered.findIndex(m=>m.id===messageId);
      const messages=[...before.slice(-120),...ordered.slice(first,last+1).filter(m=>m.kind!=='note')];
      return {scope:binding, messages, turnMessageIds:group.messageIds, partial:Boolean(after)||before.length>120,open:group.open};
    } while(after);
    return null;
  }
  const context=await read();
  if (!context) return null;
  const version=digest(context);
  return {...context,mirrorScope:scope,valid:async()=>{
    if (currentScope && (await currentScope())?.version!==scope.version) return false;
    return digest(await read())===version;
  }};
}
