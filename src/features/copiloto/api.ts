export type Reaction = 'positive' | 'neutral' | 'negative';
export interface Feedback { reaction: Reaction; comment: string }
export type DraftMode = 'ready' | 'template' | 'wait';
export interface DraftField {
  key: string; label: string; source: string; kind: 'money' | 'count' | 'date' | 'text'; min?: number; max?: number;
}
export interface TraceEvent {
  id: string; name: string; status: string; durationMs: number;
  input: Record<string, unknown>; output: Record<string, unknown>;
}
export interface Recommendation {
  id: string;
  version: string | number;
  model: string;
  cutoff: string;
  turnMessageIds: string[];
  plan: string[];
  draft: string | null;
  draftMode?: DraftMode;
  draftFields?: DraftField[];
  draftReason?: string;
  reason: string;
  next: { owner: string; event: string };
  tools: { id: string; name: string; check: string }[];
  feedback: Record<string, Feedback>;
  partial?: boolean;
  trace?: TraceEvent[];
}
export interface Vote extends Feedback { runId: string; target: string; operationId: string }

export class RecommendationError extends Error {
  constructor(message: string, readonly code: string) { super(message); }
}

export type PendingStatus = 'context_loading' | 'generating';

function waitForRetry(delay: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, delay);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', cancel, {once:true});
  });
}

async function readResponse(url: string, signal: AbortSignal, body?: Record<string, never> | Vote) {
  const response = await fetch(url, {
    signal, cache: 'no-store', method: body ? 'POST' : 'GET', credentials: 'same-origin',
    headers: body ? {Accept: 'application/json', 'Content-Type': 'application/json'} : {Accept: 'application/json'},
    body: body ? JSON.stringify(body) : undefined
  });
  if (response.status === 204 && !body) return {status:204, data:null};
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('O serviço do copiloto está indisponível. Confira se a mesa está atualizada.');
  }
  const data = await response.json();
  if (!response.ok) {
    const message = typeof data?.error === 'string' ? data.error : 'Falha ao consultar o copiloto.';
    const configuration = /not.configured|missing.key|model.config|g4os.config/i.test(String(data?.code));
    throw new RecommendationError(configuration ? message + ' Confira a configuração do G4OS no .env.local do servidor da mesa.' : message, data?.code);
  }
  if (data == null) throw new Error('O serviço retornou uma resposta vazia. Tente novamente.');
  return {status:response.status, data};
}

async function readJson(url: string, signal: AbortSignal, body?: Record<string, never> | Vote, onPending?: (status: PendingStatus) => void) {
  let deadline: AbortSignal | undefined;
  let active = signal;
  const timeout = () => new RecommendationError('A preparação demorou mais que o esperado. Tente novamente em instantes.', 'context_timeout');
  try {
    for (let attempt = 0; attempt < 64; attempt++) {
      const {status, data} = await readResponse(url, active, body);
      active.throwIfAborted();
      if (status !== 202) return data;
      if (data?.status !== 'context_loading' && data?.status !== 'generating') {
        throw new RecommendationError('O serviço retornou um estado de preparação desconhecido. Atualize a mesa e tente novamente.', 'invalid_status');
      }
      if (!deadline) {
        deadline = AbortSignal.timeout(120_000);
        active = AbortSignal.any([signal, deadline]);
      }
      onPending?.(data.status);
      const delay = Number.isFinite(data.retryAfterMs) ? Math.max(500, Math.min(10_000, data.retryAfterMs)) : 1500;
      await waitForRetry(delay, active);
    }
    throw timeout();
  } catch (err) {
    if (!signal.aborted && deadline?.aborted) throw timeout();
    throw err;
  }
}

function recommendation(data: Recommendation): Recommendation {
  if (typeof data?.id !== 'string' || !Array.isArray(data.plan) || !Array.isArray(data.tools) || !data.next
      || typeof data.model !== 'string' || typeof data.reason !== 'string' || typeof data.next.event !== 'string'
      || !data.plan.every((p: unknown) => typeof p === 'string')
      || !data.tools.every((x: Recommendation['tools'][number]) => x && typeof x.id === 'string' && typeof x.name === 'string' && typeof x.check === 'string')
      || (data.draft !== null && typeof data.draft !== 'string')
      || (data.draftReason != null && typeof data.draftReason !== 'string')) {
    throw new Error('O servidor retornou uma orientação incompleta. Atualize a mesa e tente novamente.');
  }
  const fields = data.draftFields ?? [];
  const keys = new Set(Array.isArray(fields) ? fields.map(f=>f?.key) : []);
  const markers = new Set(Array.from((data.draft || '').matchAll(/\[([a-z][a-z0-9_]*)\]/g), match=>match[1]));
  if (data.draftMode != null && (!['ready','template','wait'].includes(data.draftMode) ||
      !Array.isArray(fields) || fields.some(f=>!f || !/^[a-z][a-z0-9_]*$/.test(f.key) || !f.label?.trim() ||
        !f.source?.trim() || !['money','count','date','text'].includes(f.kind) || (f.max != null && (!Number.isFinite(f.max) || f.max < 0)) ||
        (f.min != null && (!Number.isFinite(f.min) || f.min < 0 || (f.max != null && f.min>f.max)))) ||
      (data.draftMode === 'wait' ? data.draft !== null : !data.draft?.trim()) ||
      (data.draftMode === 'template' ? !fields.length || keys.size !== fields.length || keys.size !== markers.size ||
        fields.some(f=>!markers.has(f.key)) : fields.length || markers.size) ||
      /[\[\]]/.test((data.draft || '').replace(/\[[a-z][a-z0-9_]*\]/g,'')))) {
    throw new Error('O formato do rascunho não permite uma conferência segura. Tente gerar a orientação novamente.');
  }
  return {...data, feedback: data.feedback || {}};
}

export async function requestRecommendation(url: string, signal: AbortSignal, body?: Record<string, never> | Vote, onPending?: (status: PendingStatus) => void): Promise<Recommendation | null> {
  const data = await readJson(url, signal, body, onPending);
  return data == null ? null : recommendation(data);
}

export async function requestVersions(url: string, signal: AbortSignal): Promise<Recommendation[]> {
  const data = await readJson(url + '/versions', signal);
  if (!Array.isArray(data?.versions)) throw new Error('Não foi possível ler as versões desta orientação.');
  return data.versions.map(recommendation);
}
