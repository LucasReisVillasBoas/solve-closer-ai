interface TurnMessage {
  id: string;
  createdAt: string;
  kind: 'in' | 'out' | 'note';
  author?: string;
  automated?: boolean;
  text?: string;
  actorId?: string;
}

interface CustomerTurn {
  messageIds: string[];
  lastId: string;
  open: boolean;
}

export function isCloserReply(message: TurnMessage): boolean;
export function isAutomatedOutgoing(message: TurnMessage): boolean;
export function compareMessages(a: TurnMessage, b: TurnMessage): number;
export function customerTurns(orderedMessages: readonly TurnMessage[]): CustomerTurn[];
