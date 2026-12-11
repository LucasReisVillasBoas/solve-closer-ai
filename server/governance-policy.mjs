const incoming = new Map([
  ['/api/session','desk.session'], ['/api/session/login','desk.login'], ['/api/session/activate','auth.activate'],
  ['/api/admin/people','auth.people'],
  ['/api/hubspot/live','mirror.live'], ['/api/hubspot/live/meta','mirror.config'], ['/api/governance/mirror','mirror.health'],
  ['/api/hubspot/threads/previews','threads.previews'],
  ['/api/config/hubspot', 'hubspot.config'], ['/api/config/hubspot/test', 'hubspot.test'],
  ['/api/hubspot/threads', 'threads.list'], ['/api/governance/summary', 'governance.summary'],
  ['/api/governance/requests', 'governance.requests'], ['/api/governance/health', 'governance.health'],
  ['/playbook-operacional.html', 'playbook.read'],
]);
const hubspot = new Map([
  ['inboxes', 'inboxes.list'], ['channels', 'channels.list'], ['channel-accounts', 'accounts.list'],
  ['threads', 'threads.list'],
]);
const storeOps = new Set(['probe', 'load', 'save', 'remove', 'cache_read', 'cache_write', 'cache_clear']);
const errors = new Set(['access', 'configuration', 'local_only', 'input', 'cursor', 'size', 'origin', 'storage',
  'rate_limit', 'upstream', 'upstream_request', 'selection', 'method', 'not_found', 'not_in_queue', 'changed',
  'MISSING_SCOPES', 'INVALID_AUTHENTICATION', 'RATE_LIMITS', 'VALIDATION_ERROR', 'OBJECT_NOT_FOUND']);
const mediaTypes = new Set(['application/json', 'application/problem+json', 'application/octet-stream',
  'application/pdf', 'application/x-www-form-urlencoded', 'multipart/form-data', 'text/html', 'text/plain']);
const sorts = new Set(['id', 'latestMessageTimestamp', '-latestMessageTimestamp', '-createdAt', 'createdAt']);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function endpoint(url, direction) {
  const path = url.pathname;
  if (direction === 'in') {
    let route = path;
    let operation = incoming.get(route);
    if (!operation && /^\/api\/admin\/people\/[0-9a-f-]{36}(?:\/invite)?$/i.test(path)) {
      route='/api/admin/people/:id'+(path.endsWith('/invite')?'/invite':''); operation=path.endsWith('/invite')?'auth.invite':'auth.people.update';
    }
    if (!operation && /^\/api\/hubspot\/threads\/[^/]+\/messages$/.test(path)) {
      route = '/api/hubspot/threads/:id/messages'; operation = 'messages.list';
    } else if (!operation && /^\/api\/hubspot\/threads\/[^/]+\/messages\/[^/]+\/attachments\/[^/]+$/.test(path)) {
      route='/api/hubspot/threads/:id/messages/:id/attachments/:id'; operation='mirror.attachment';
    } else if (!operation && /^\/api\/governance\/(requests|traces)\/[^/]+$/.test(path)) {
      const kind = path.split('/')[3];
      route = '/api/governance/' + kind + '/:id'; operation = 'governance.' + kind + '.detail';
    } else if (!operation && /^\/api\/copilot\/threads\/[^/]+\/messages\/[^/]+\/recommendation(\/(?:versions|feedback))?$/.test(path)) {
      const action=path.split('/').at(-1);
      route = '/api/copilot/threads/:id/messages/:id/recommendation' + (action==='recommendation' ? '' : '/'+action);
      operation = 'copilot.'+action;
    }
    return { provider: 'api', host: 'local', route: operation ? route : '/api/:unknown', operation: operation || 'api.unknown' };
  }
  if (url.origin === 'https://llmgateway.g4oscloud.com' && path === '/v1/chat/completions') {
    return { provider:'g4os', host:url.hostname, route:path, operation:'g4os.completion' };
  }
  if (url.hostname === 'api.hubapi.com') {
    const prefix = '/conversations/v3/conversations/';
    const suffix = path.startsWith(prefix) ? path.slice(prefix.length) : '';
    let route = suffix;
    let operation = hubspot.get(route);
    if (/^threads\/[^/]+\/messages$/.test(suffix)) { route = 'threads/:id/messages'; operation = 'messages.list'; }
    else if (/^threads\/[^/]+\/messages\/[^/]+\/original-content$/.test(suffix)) {route='threads/:id/messages/:id/original-content';operation='messages.original';}
    else if (/^threads\/[^/]+$/.test(suffix)) { route = 'threads/:id'; operation = 'thread.get'; }
    else if (/^actors\/[^/]+$/.test(suffix)) { route = 'actors/:id'; operation = 'actor.get'; }
    return { provider: 'hubspot', host: 'api.hubapi.com', route: operation ? prefix + route : '/:unknown', operation: operation || 'hubspot.unknown' };
  }
  if (/^[a-z0-9]+\.supabase\.co$/.test(url.hostname) || ['localhost','127.0.0.1','[::1]'].includes(url.hostname)) {
    if (path === '/auth/v1/user') return { provider: 'supabase', host: 'supabase', route: path, operation: 'auth.user' };
    if (path === '/auth/v1/verify') return {provider:'supabase',host:'supabase',route:path,operation:'auth.verify'};
    if (path === '/auth/v1/admin/generate_link') return {provider:'supabase',host:'supabase',route:path,operation:'auth.invite'};
    if (/^\/auth\/v1\/admin\/users(?:\/[0-9a-f-]{36})?$/i.test(path)) return {provider:'supabase',host:'supabase',route:'/auth/v1/admin/users'+(path==='/auth/v1/admin/users'?'':'/:id'),operation:'auth.people'};
    if (path === '/auth/v1/token' || path === '/auth/v1/logout') return {provider:'supabase',host:'supabase',route:path,operation:path.endsWith('/token')?'auth.password':'auth.logout'};
    if (path === '/rest/v1/rpc/solve_mesa_store_v1') return { provider: 'supabase', host: 'supabase', route: path, operation: 'storage.rpc' };
    if (path === '/rest/v1/rpc/solve_mesa_mirror_v1') return { provider:'supabase',host:'supabase',route:path,operation:'mirror.read' };
    if (path === '/rest/v1/rpc/solve_mesa_context_reference_v1') return {provider:'supabase',host:'supabase',route:path,operation:'mirror.context'};
    if (['/rest/v1/rpc/solve_mesa_run_v1','/rest/v1/rpc/solve_mesa_run_review_v1'].includes(path)) return { provider:'supabase',host:'supabase',route:path,operation:'copilot.storage' };
    if (path.startsWith('/storage/v1/object/sign/solve-mirror-private/')) return {provider:'supabase',host:'supabase',route:'/storage/v1/object/sign/:bucket/:id',operation:'mirror.sign'};
    if (path === '/rest/v1/rpc/solve_governance_query_v1') return { provider: 'supabase', host: 'supabase', route: path, operation: 'governance.query' };
    if (path.startsWith('/rest/v1/rpc/')) return { provider: 'supabase', host: 'supabase', route:'/rest/v1/rpc/:unknown', operation:'rpc.unknown' };
  }
  return { provider: 'other', host: 'external', route: '/:unknown', operation: 'http.unknown' };
}

function natural(value, maximum = Number.MAX_SAFE_INTEGER) {
  if (value == null || !/^\d{1,16}$/.test(String(value))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number <= maximum ? number : null;
}

export function safeMethod(method) {
  return ['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'].includes(method) ? method : 'OTHER';
}

export function side(meta, headers = {}, url) {
  const get = name => headers.get ? headers.get(name) : headers[name];
  const selected = {};
  const type = String(get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (mediaTypes.has(type)) selected['content-type'] = type;
  if (meta.provider === 'hubspot') {
    for (const name of ['retry-after', 'x-hubspot-ratelimit-max', 'x-hubspot-ratelimit-remaining',
      'x-hubspot-ratelimit-interval-milliseconds', 'x-hubspot-ratelimit-daily', 'x-hubspot-ratelimit-daily-remaining']) {
      const value = natural(get(name), 1_000_000_000);
      if (value !== null) selected[name] = value;
    }
    const correlation = get('x-hubspot-correlation-id');
    if (uuid.test(correlation || '')) selected['x-hubspot-correlation-id'] = correlation;
  }
  const query = {};
  if (url && meta.provider === 'hubspot' && !meta.operation.endsWith('.unknown')) {
    const params = url.searchParams;
    const limit = natural(params.get('limit'), 1000);
    if (limit !== null) query.limit = limit;
    if (sorts.has(params.get('sort'))) query.sort = params.get('sort');
    if (['true', 'false'].includes(params.get('archived'))) query.archived = params.get('archived') === 'true';
    if (params.has('inboxId')) query.hasInboxFilter = true;
    if (params.has('latestMessageTimestampAfter')) query.hasTimeFilter = true;
  }
  if (url && ['threads.list', 'messages.list','inboxes.list','channels.list','accounts.list'].includes(meta.operation)
      && url.searchParams.has('after')) query.hasCursor = true;
  if (url && meta.provider === 'api' && meta.operation.startsWith('governance.')) {
    const params = url.searchParams;
    for (const [key, choices] of Object.entries({direction:['in','out'], provider:['api','hubspot','supabase','g4os','other'],
      result:['pending','success','error','unknown','429','rateLimited']})) {
      if (choices.includes(params.get(key))) query[key] = params.get(key);
    }
    const limit = natural(params.get('limit'), 200);
    const status = natural(params.get('status'), 599);
    if (limit !== null) query.limit = limit;
    if (status !== null && status >= 100) query.status = status;
    if (params.has('cursor')) query.hasCursor = true;
  }
  return { bodyState: 'empty', body: null, headers: selected, query, bytes: natural(get('content-length')), host: meta.host };
}

export function summarizable(meta) {
  if (meta.operation.startsWith('desk.') || meta.operation.startsWith('auth.')) return false;
  if (meta.operation.startsWith('mirror.') || meta.operation==='threads.previews') return false;
  if (meta.provider === 'g4os' || meta.operation.startsWith('copilot.')) return false;
  if (meta.provider === 'supabase') return ['storage.save','storage.remove','storage.cache_read',
    'storage.cache_write','storage.cache_clear','storage.probe'].includes(meta.operation);
  return meta.provider !== 'other' && !meta.operation.startsWith('governance.')
    && !['playbook.read','api.unknown','hubspot.unknown','actor.get'].includes(meta.operation);
}

export function rpcRequest(raw) {
  if (typeof raw !== 'string' || raw.length > 1024 * 1024) return null;
  try {
    const data = JSON.parse(raw);
    if (storeOps.has(data?.p_op)) {
      const body = { operation: data.p_op };
      if (data.p_op === 'cache_write' && Array.isArray(data.p_payload?.threads)) body.threads = data.p_payload.threads.length;
      return body;
    }
  } catch { /* Unrecognized payloads retain only their route. */ }
  return null;
}

// Only values manufactured here can enter either the writer or its local replay queue.
export function responseBody(meta, data, status) {
  if (status >= 400) {
    const code = [data?.code, data?.category].find(value => errors.has(value));
    const safe = {};
    if (code) safe.code = code;
    if (meta.provider === 'hubspot' && uuid.test(data?.correlationId || '')) safe.correlationId = data.correlationId;
    return Object.keys(safe).length ? safe : null;
  }
  if (meta.provider === 'hubspot' && Array.isArray(data?.results)) {
    const summary = { count: data.results.length, hasNextPage: Boolean(data.paging?.next) };
    if (meta.operation === 'channels.list') {
      summary.whatsappChannels = data.results.filter(row => typeof row?.name === 'string' && /^whats\s*app$/i.test(row.name)).length;
    }
    if (meta.operation === 'messages.list') {
      summary.incoming = data.results.filter(row => row?.type === 'MESSAGE' && row.direction === 'INCOMING').length;
      summary.outgoing = data.results.filter(row => row?.type === 'MESSAGE' && row.direction === 'OUTGOING').length;
      summary.notes = data.results.filter(row => row?.type === 'COMMENT').length;
    }
    return summary;
  }
  if (meta.operation === 'thread.get' && ['OPEN','CLOSED'].includes(data?.status)) return { status: data.status };
  if (meta.provider === 'supabase') {
    if (meta.operation === 'storage.cache_read' && Array.isArray(data?.threads)) return { threads: data.threads.length };
    if (meta.operation === 'storage.cache_read' && data === null) return { found:false };
    if (meta.operation === 'storage.probe' && data === 'solve-mesa/v1') return { verified:true };
    if (meta.operation === 'storage.save' && typeof data === 'string' && uuid.test(data)) return { saved:true };
    if (typeof data === 'boolean' && ['storage.remove','storage.cache_write','storage.cache_clear'].includes(meta.operation)) return { completed:data };
  }
  if (meta.provider === 'api') {
    if (meta.operation === 'hubspot.config' && typeof data?.configured === 'boolean') return { configured: data.configured };
    if (meta.operation === 'hubspot.test' && Array.isArray(data?.inboxes) && Array.isArray(data?.accounts)) {
      return { inboxes: data.inboxes.length, accounts: data.accounts.length };
    }
    if (meta.operation === 'threads.list' && Array.isArray(data?.threads)) return { count: data.threads.length, stale: data.stale === true };
    if (meta.operation === 'messages.list' && Array.isArray(data?.messages)) return { count: data.messages.length, hasNextPage: Boolean(data.nextAfter) };
  }
  return null;
}
