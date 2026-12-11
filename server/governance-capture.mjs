import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { endpoint, responseBody, rpcRequest, safeMethod, side, summarizable } from './governance-policy.mjs';
import {localRequest} from './hubspot.mjs';

const defaultBytes = 16 * 1024;
// Raw JSON is transient. Large or streaming payloads need not be materialized just for telemetry.
const inspectionBytes = 256 * 1024;
const jobOperations = new Set(['discovery', 'hubspot.discovery', 'hubspot.discover', 'discovery.cli', 'sync', 'job', 'test', 'copilot.live', 'copilot.import', 'mirror.realtime.connect', 'mirror.realtime.reconnect']);
const environmentName = /^[A-Za-z0-9_-]{1,48}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function healthStatus(data) {
  if (!data) return null;
  const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  return { pending: Number.isSafeInteger(data.pending) && data.pending >= 0 ? data.pending : null,
    oldestPendingAt: time(data.oldestPendingAt), lastConfirmedAt: time(data.lastConfirmedAt),
    degraded: data.degraded === true, capacityExceeded: data.capacityExceeded === true,
    expiredPending: Number.isSafeInteger(data.expiredPending) && data.expiredPending >= 0 ? data.expiredPending : null,
    lastExpiredAt: time(data.lastExpiredAt), lastWriteFailureAt: time(data.lastWriteFailureAt),
    storage: ['local','supabase'].includes(data.storage) ? data.storage : null };
}

function makeSampler() {
  let bytes = 0;
  const chunks = [];
  return {
    add(value, encoding) {
      if (typeof value !== 'string' && !ArrayBuffer.isView(value)) return;
      const size = typeof value === 'string' ? Buffer.byteLength(value, encoding) : value.byteLength;
      bytes += size;
      if (bytes <= inspectionBytes) {
        chunks.push(typeof value === 'string' ? Buffer.from(value, encoding) : Buffer.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)));
      } else chunks.length = 0;
    },
    result() {
      const buffer = bytes <= inspectionBytes ? Buffer.concat(chunks) : null;
      chunks.length = 0;
      return { bytes, buffer };
    },
    full() { return bytes > inspectionBytes; },
  };
}

function summarize(target, sample, meta, status, limit) {
  const {bytes, buffer} = sample;
  if (buffer || target.bytes == null) target.bytes = bytes;
  if (!bytes) return target;
  if (!summarizable(meta) || !['application/json','application/problem+json'].includes(target.headers['content-type'])) {
    return { ...target, bodyState: 'protected' };
  }
  if (!buffer) return { ...target, bodyState: 'truncated' };
  let body;
  try { body = responseBody(meta, JSON.parse(buffer.toString('utf8')), status); } catch { /* Malformed, untrusted JSON. */ }
  if (!body) return { ...target, bodyState: 'protected' };
  return allowedBody(target, body, limit);
}

function allowedBody(target, body, limit) {
  if (Buffer.byteLength(JSON.stringify(body)) > limit) return { ...target, bodyState:'truncated', body:null };
  return { ...target, bodyState:'available', body };
}

async function captureResponse(response, meta, limit) {
  const target = side(meta, response.headers || {});
  if (!response.body) return { ...target, bytes: target.bytes ?? 0 };
  if (!summarizable(meta) || !['application/json','application/problem+json'].includes(target.headers['content-type'])) {
    return { ...target, bodyState: 'protected' };
  }
  if (target.bytes > inspectionBytes || !limit) return { ...target, bodyState: 'truncated' };
  let reader, timer;
  try {
    reader = response.clone().body.getReader();
    const timedOut = new Promise(resolve => { timer = setTimeout(() => resolve(null), 1500); timer.unref?.(); });
    const sampler = makeSampler();
    for (;;) {
      const read = await Promise.race([reader.read(), timedOut]);
      if (!read) return { ...target, bodyState: 'truncated' };
      if (read.done) return summarize(target, sampler.result(), meta, response.status, limit);
      sampler.add(read.value);
      if (sampler.full()) return { ...target, bodyState: 'truncated' };
    }
  } catch {
    return { ...target, bodyState: 'protected' };
  } finally {
    clearTimeout(timer);
    // A tee cancellation can wait for the application to consume its branch.
    if (reader) void reader.cancel().catch(() => {});
  }
}

function untrustedBody(target, exists, bytes = target.bytes) {
  return { ...target, bytes, bodyState: exists ? 'protected' : 'empty' };
}

export function createGovernanceCapture({record, env = {}, fetchImpl = fetch, onRecordError, getHealth, canReadHealth} = {}) {
  if (typeof record !== 'function') throw new TypeError('Gravador de governança obrigatório.');
  const configured = Number(env.SOLVE_GOVERNANCE_MAX_BODY_BYTES ?? defaultBytes);
  const limit = Number.isInteger(configured) ? Math.min(defaultBytes, Math.max(0, configured)) : defaultBytes;
  const environment = env.SOLVE_GOVERNANCE_ENVIRONMENT || 'local';
  if (!environmentName.test(environment)) throw new Error('Nome de ambiente de governança inválido.');
  const contexts = new AsyncLocalStorage();
  const shares = new Map();
  const orgId = uuid.test(env.SOLVE_SUPABASE_ORG_ID || '') ? env.SOLVE_SUPABASE_ORG_ID : null;
  const configuredConnection = uuid.test(env.SOLVE_SUPABASE_CONNECTION_ID || '') ? env.SOLVE_SUPABASE_CONNECTION_ID : null;

  function begin(meta, method, direction, request, attempt = 1, origin) {
    const parent = contexts.getStore();
    const clock = performance.now();
    const related = parent?.related ?? new Set();
    const preselection = parent?.preselection || meta.operation === 'hubspot.test' || meta.operation.startsWith('discovery')
      || ['hubspot.discovery','hubspot.discover','inboxes.list','channels.list','accounts.list'].includes(meta.operation);
    const connectionId = preselection || meta.operation.startsWith('governance.') ? null : configuredConnection;
    const entry = { id: randomUUID(), traceId: parent?.traceId ?? randomUUID(), parentId: parent?.id ?? null,
      relatedTraceIds: [], startedAt: new Date().toISOString(), finishedAt: null, durationMs: null, method,
      route: meta.route, provider: meta.provider, operation: meta.operation, rootOperation: parent?.rootOperation ?? meta.operation,
      sharedWorkId: parent?.sharedWorkId ?? null, direction, status: null, attempt,
      outcome: 'pending', environment, orgId, connectionId, origin: origin || parent?.origin || 'job', request,
      response: { ...side(meta), bodyState: 'no_response' }, revision: 1 };
    return { entry, clock, related,
      context: { id: entry.id, traceId: entry.traceId, origin: entry.origin, related, preselection,
        rootOperation: entry.rootOperation, sharedWorkId: entry.sharedWorkId,
        memberships: parent?.memberships ?? new Set(), retries: parent?.retries ?? new Map() } };
  }

  async function finish(span, response, status, transportError = null) {
    const event = { ...span.entry, request: span.observedRequest ?? span.entry.request, revision: 2, response, status, transportError,
      outcome: transportError ? (transportError === 'closed' ? 'unknown' : 'error') : status >= 400 ? 'error' : 'success',
      finishedAt: new Date().toISOString(), durationMs: Math.max(0, Math.round(performance.now() - span.clock)),
      relatedTraceIds: [...span.related].filter(id => id !== span.entry.traceId) };
    if (span.entry.direction === 'in' && span.context.memberships.size) event.sharedWorkIds = [...span.context.memberships];
    try { await record(event); }
    catch {
      try {
        if (onRecordError) await onRecordError('finish');
        else console.error('Governança: falha ao finalizar evento.');
      } catch { /* O erro de saúde nunca altera o resultado da operação já despachada. */ }
    }
  }

  async function transport(input, init = {}, options = {}) {
    const nativeRequest = input instanceof Request ? input : null;
    const url = new URL(nativeRequest ? nativeRequest.url : input);
    const method = safeMethod(String(init.method || nativeRequest?.method || 'GET').toUpperCase());
    const meta = endpoint(url, 'out');
    const rpc = meta.operation === 'storage.rpc' ? rpcRequest(init.body) : null;
    if (rpc) meta.operation = 'storage.' + rpc.operation;
    const request = side(meta, new Headers(init.headers || nativeRequest?.headers), url);
    const exists = init.body != null || Boolean(nativeRequest?.body);
    const bytes = typeof init.body === 'string' ? Buffer.byteLength(init.body) : ArrayBuffer.isView(init.body) ? init.body.byteLength : request.bytes;
    const retries = contexts.getStore()?.retries;
    // Equality is needed only within the action. Never persist the URL, cursor, IDs or RPC arguments as a retry key.
    const identity = createHash('sha256').update(method + '\n' + url.href + '\n' + meta.operation).digest('hex');
    const attempt = Number.isSafeInteger(options.attempt) && options.attempt > 0 ? options.attempt : (retries?.get(identity) ?? 0) + 1;
    const protectedRequest = untrustedBody(request, exists, bytes ?? (exists ? null : 0));
    const span = begin(meta, method, 'out', rpc ? allowedBody(protectedRequest, rpc, limit) : protectedRequest, attempt);
    try { await record(span.entry); }
    catch { throw Object.assign(new Error('Registro de governança indisponível.'), {code:'audit_unavailable'}); }
    let response;
    try {
      response = await contexts.run(span.context, () => fetchImpl(input, init));
    } catch (error) {
      retries?.set(identity, attempt);
      const signal = init.signal ?? nativeRequest?.signal;
      const name = signal?.aborted ? signal.reason?.name || 'AbortError' : error?.name;
      const reason = name === 'TimeoutError' ? 'timeout' : name === 'AbortError' ? 'cancelled' : 'network';
      await finish(span, span.entry.response, null, reason);
      throw error;
    }
    if (response.status === 408 || response.status === 429 || response.status >= 500) retries?.set(identity, attempt);
    else retries?.delete(identity);
    const detail = await captureResponse(response, meta, limit);
    await finish(span, detail, response.status);
    return response;
  }

  async function middleware(req, res, next) {
    const path = String(req.url || '').split('?')[0];
    if (path !== '/api' && !path.startsWith('/api/') && path !== '/playbook-operacional.html') return next();
    let url;
    try { url = new URL('http://localhost' + req.url); } catch { url = new URL('http://localhost/api/:unknown'); }
    const meta = endpoint(url, 'in');
    const request = side(meta, req.headers, url);
    const bodyPresent = request.bytes > 0 || Boolean(req.headers['transfer-encoding']);
    const span = begin(meta, safeMethod(req.method), 'in', untrustedBody(request, bodyPresent, request.bytes ?? (bodyPresent ? null : 0)), 1, 'local');
    try { await record(span.entry); }
    catch {
      let health;
      if (req.method === 'GET' && ['governance.health','governance.summary'].includes(meta.operation)) {
        try {
          if (localRequest(req) && await canReadHealth?.(req) === true) health = healthStatus(await getHealth?.());
        } catch { /* Sem autorização confirmada, devolva apenas a indisponibilidade. */ }
      }
      res.writeHead(503, { 'Content-Type':'application/json', 'Cache-Control':'no-store' });
      res.end(JSON.stringify({ code:'audit_unavailable', error:'Registro de governança indisponível.', health }));
      return;
    }
    const sampler = makeSampler();
    let responseBytes = 0, ended = false;
    function observe(chunk, encoding) {
      if (typeof chunk !== 'string' && !ArrayBuffer.isView(chunk)) return;
      const mode = typeof encoding === 'string' ? encoding : undefined;
      const size = typeof chunk === 'string' ? Buffer.byteLength(chunk, mode) : chunk.byteLength;
      responseBytes += size;
      if (summarizable(meta) && limit) sampler.add(chunk, mode);
    }
    const write = res.write, end = res.end, writeHead = res.writeHead;
    let explicit;
    res.writeHead = function(status, ...args) {
      const values = args.find(value => value && typeof value === 'object');
      if (values) {
        const normalized = {};
        const entries = Array.isArray(values)
          ? Array.from({length: Math.floor(values.length/2)}, (_,i) => [values[2*i],values[2*i+1]]) : Object.entries(values);
        for (const [name,value] of entries) normalized[String(name).toLowerCase()] = value;
        // Node may send writeHead headers without caching them in getHeaders().
        explicit = side(meta, normalized);
      }
      return writeHead.call(this, status, ...args);
    };
    res.write = function(chunk, encoding, ...rest) { observe(chunk, encoding); return write.call(this, chunk, encoding, ...rest); };
    res.end = function(chunk, encoding, ...rest) { observe(chunk, encoding); return end.call(this, chunk, encoding, ...rest); };
    function complete(closed) {
      if (ended) return;
      ended = true;
      const status = closed && !res.headersSent ? null : res.statusCode;
      let response = side(meta, res.getHeaders());
      if (explicit) {
        response.headers = { ...response.headers, ...explicit.headers };
        response.bytes = explicit.bytes ?? response.bytes;
      }
      if (status === null) response.bodyState = 'no_response';
      else if (responseBytes && !summarizable(meta)) response = untrustedBody(response, true, responseBytes);
      else if (responseBytes && !limit) response = { ...response, bytes: responseBytes, bodyState:'truncated' };
      else response = summarize(response, sampler.result(), meta, status, limit);
      void finish(span, response, status, closed ? 'closed' : null);
    }
    res.once('finish', () => complete(false));
    res.once('close', () => complete(!res.writableFinished));
    if (res.destroyed) { complete(true); return; }
    if ((meta.operation === 'hubspot.test' && req.method === 'POST') || (meta.operation === 'hubspot.config' && req.method === 'PUT')) {
      span.context.observe = data => {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return;
        span.observedRequest = allowedBody(span.entry.request, { hasToken: typeof data.token === 'string' && data.token.length > 0,
          hasInboxSelection: typeof data.inboxId === 'string' && data.inboxId.length > 0,
          hasChannelSelection: typeof data.channelAccountId === 'string' && data.channelAccountId.length > 0 }, limit);
      };
    }
    return contexts.run(span.context, next);
  }

  function share(key, fn) {
    const consumer = contexts.getStore();
    if (!consumer) return fn();
    const running = shares.get(key);
    if (running) {
      running.related.add(consumer.traceId);
      consumer.memberships.add(running.id);
      return running.promise;
    }
    const id = randomUUID();
    consumer.memberships.add(id);
    const related = new Set([consumer.traceId]);
    const promise = Promise.resolve().then(() => contexts.run({ ...consumer, related, sharedWorkId:id }, fn)).finally(() => shares.delete(key));
    shares.set(key, { id, related, promise });
    return promise;
  }

  async function runJob(operation, fn, {origin = 'job'} = {}) {
    const safe = jobOperations.has(operation) ? operation : 'job';
    const meta = { provider:'api', host:'local', route:'/jobs/' + safe, operation:safe };
    const span = begin(meta, 'JOB', 'in', side(meta), 1, origin === 'cli' ? 'cli' : 'job');
    await record(span.entry);
    let result;
    try { result = await contexts.run(span.context, fn); }
    catch (error) { await finish(span, span.entry.response, null, 'job_error'); throw error; }
    await finish(span, side(meta), 200);
    return result;
  }

  function observeRequest(data) { contexts.getStore()?.observe?.(data); }
  return {middleware, fetch: transport, share, runJob, observeRequest};
}
