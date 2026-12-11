import type { CaseItem } from './data';

export interface HubspotThread {
  id: string;
  name: string;
  status: 'OPEN' | 'CLOSED' | 'UNKNOWN';
  latestMessageTimestamp: string;
  preview: string;
  previewUnavailable?: boolean;
}

export interface QueueResult {
  threads: HubspotThread[];
  updatedAt: string;
  nextCursor: string | null;
  total: number;
  openCount: number;
  closedCount: number;
  stale?: boolean;
  unavailablePreviews?: number;
}

export interface HubspotMessage {
  id: string;
  kind: 'in' | 'out' | 'note';
  author: string;
  automated?: boolean;
  attachments?: {fileId?:string;name?:string;status:string}[];
  text: string;
  createdAt: string;
}

export interface HistoryPage {
  messages: HubspotMessage[];
  nextAfter: string | null;
  source?: 'mirror' | 'hubspot';
  scheduled?: boolean;
  coverage?: {complete:boolean;gaps:number;verifiedAt:string};
}

export type InboxItem = CaseItem | HubspotThread;

export function stageLabel(item: InboxItem) {
  if ('status' in item) return { OPEN: 'Aberta', CLOSED: 'Encerrada', UNKNOWN: 'Situação indisponível' }[item.status];
  return item.waiting ? 'Aguardando' : 'Em negociação';
}

export function secondaryStage(item: InboxItem) {
  return 'status' in item ? item.status !== 'OPEN' : item.waiting;
}

export function formatTimestamp(value: string, includeSeconds = false) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Horário indisponível';
  return date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: includeSeconds ? 'medium' : 'short', timeZone: 'America/Sao_Paulo' });
}

export class HubspotReadError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function readHubspot<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch('/api/hubspot/threads' + path, { signal, cache: 'no-store', headers: { Accept: 'application/json' } });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('O servidor local da integração está indisponível.');
  }
  const result = await response.json();
  if (!response.ok) throw new HubspotReadError(response.status, result.error || 'Não foi possível consultar o HubSpot.',result.code);
  return result;
}

export function errorMessage(reason: unknown) {
  return reason instanceof Error && !(reason instanceof TypeError)
    ? reason.message : 'Falha de conexão com o servidor da mesa. Tente novamente.';
}
