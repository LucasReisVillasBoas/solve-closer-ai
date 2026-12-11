// A normalização do HubSpot e a mesa usam a mesma fronteira de resposta pública.
import {isAutomatedOutgoing} from '../supabase/functions/_shared/message-identity.mjs';
export {isAutomatedOutgoing};
export function isCloserReply(message) {
  return message.kind === 'out' && !isAutomatedOutgoing(message);
}

export function compareMessages(a, b) {
  return Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id);
}

export function customerTurns(orderedMessages) {
  const turns = [];
  let current;
  for (const message of orderedMessages) {
    if (message.kind === 'in') {
      if (!current) {
        current = {messageIds: [], lastId: message.id, open: true};
        turns.push(current);
      }
      current.messageIds.push(message.id);
      current.lastId = message.id;
    } else if (current && isCloserReply(message)) {
      current.open = false;
      current = undefined;
    }
  }
  return turns;
}
