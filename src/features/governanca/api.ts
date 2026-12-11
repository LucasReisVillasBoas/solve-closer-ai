export const outcomes = { success: 'Sucesso', error: 'Falha', unknown: 'Indeterminado', pending: 'Pendente' } as const;
export interface AuditEvent {
  id: string; traceId: string; parentId: string | null; startedAt: string; finishedAt: string | null;
  durationMs: number | null; method: string; route: string; provider: string; operation: string;
  direction: 'in' | 'out'; status: number | null; attempt: number; outcome: keyof typeof outcomes;
  environment: string; origin: string;
  rootOperation?: string | null;
}
export interface Payload {
  bodyState: 'empty' | 'protected' | 'truncated' | 'expired' | 'no_response' | 'available';
  body: unknown; headers: unknown; query: unknown; bytes: number | null; host: string | null;
}
export interface Detail { event: AuditEvent; request: Payload | null; response: Payload | null }
export interface Page { events: AuditEvent[]; nextCursor: string | null; cutoff: string; canReadDetail?: boolean }
export interface Ranking { name: string; count: number }
export interface Health {
  pending: number | null; lastConfirmedAt: string | null; oldestPendingAt: string | null;
  degraded: boolean; storage?: 'local' | 'supabase' | null;
  capacityExceeded?: boolean; expiredPending?: number | null; lastExpiredAt?: string | null; lastWriteFailureAt?: string | null;
}
export interface Summary {
  incoming: number; outgoing: number; failures: number; rateLimited: number; unknown: number; p95: number | null;
  byEndpoint: Ranking[]; byOperation: Ranking[];
  health: Health;
}

export class GovernanceError extends Error {
  constructor(message: string, readonly status: number, readonly health: Health | null) { super(message); }
}

export async function read<T>(path: string, signal: AbortSignal, query?: URLSearchParams): Promise<T> {
  const response = await fetch('/api/governance/' + path + (query ? '?' + query : ''), {
    signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error', headers: { Accept: 'application/json' },
  });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('A API local de governança está indisponível.');
  const result = await response.json();
  if (!response.ok) throw new GovernanceError(typeof result.error === 'string' ? result.error : 'Falha ao ler o histórico de requisições.',
    response.status, result.health && typeof result.health.degraded === 'boolean' ? result.health : null);
  return result;
}

export function errorText(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : 'Falha ao conectar à API de governança.';
}

const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'America/Sao_Paulo' });
export function time(value: string | null) {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? dateTime.format(ms) : '—';
}
export function duration(ms: number | null) {
  return ms == null ? '—' : ms.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' ms';
}

const actions: Record<string, string> = {
  'copilot.recommendation': 'Consultar orientação da closer', 'copilot.feedback': 'Avaliar orientação',
  'g4os.completion': 'Gerar recomendação com G4OS',
  'hubspot.test': 'Testar conexão', 'hubspot.config': 'Configuração do HubSpot', 'threads.list': 'Atualizar fila',
  'messages.list': 'Consultar histórico', 'hubspot.discovery': 'Descobrir contas', 'playbook.read': 'Abrir playbook',
  'governance.summary': 'Consultar indicadores', 'governance.requests': 'Consultar requisições',
  'governance.requests.detail': 'Inspecionar requisição', 'governance.traces.detail': 'Consultar chamadas relacionadas',
  'governance.health': 'Consultar saúde da coleta',
};

export function rootLabel(event: AuditEvent) {
  const value = event.rootOperation ?? (event.direction === 'in' && !event.parentId ? event.operation : null);
  return value ? Object.hasOwn(actions, value) ? actions[value] : value : 'Origem não registrada';
}

export function resultLabel(e: AuditEvent) {
  const status = e.status == null ? '' : String(e.status) + ' · ';
  if (e.status == null && e.outcome === 'error') return 'Falha de transporte';
  return status + (outcomes[e.outcome] ?? e.outcome);
}
