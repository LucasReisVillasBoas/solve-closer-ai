const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const numericId = /^\d{1,32}$/;
const marker = 'solve-mesa/v1';

function invalid() {
  return new Error('Configuração inválida da persistência dedicada à Solve.');
}

export function mesaRpcEndpoint(value, name = 'solve_mesa_store_v1') {
  let url;
  try { url = new URL(value); } catch { throw invalid(); }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw invalid();
  const hosted = url.protocol === 'https:' && !url.port && /^[a-z0-9]{20}\.supabase\.co$/.test(url.hostname);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && ['http:', 'https:'].includes(url.protocol);
  if (!hosted && !local) throw invalid();
  return new URL('/rest/v1/rpc/' + name, url);
}

export function mesaServiceHeaders(key) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json', apikey: key };
  if (/^sb_secret_[a-zA-Z0-9_-]+$/.test(key)) return headers;
  try {
    if (!key || key.split('.').length !== 3 || JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role !== 'service_role') throw invalid();
  } catch { throw invalid(); }
  return { ...headers, Authorization: 'Bearer ' + key };
}

function validConfig(data) {
  return typeof data?.token === 'string' && data.token.length > 0 && data.token.length <= 8192
    && typeof data.inboxId === 'string' && numericId.test(data.inboxId)
    && typeof data.channelAccountId === 'string' && numericId.test(data.channelAccountId);
}

// Persist only the fields exposed by the read-only queue. Callers cannot add raw CRM data to this cache.
function snapshot(data) {
  if (!Array.isArray(data?.threads) || data.threads.length > 100 || !Number.isFinite(Date.parse(data.updatedAt))) throw invalid();
  const threads = data.threads.map(item => {
    if (typeof item?.id !== 'string' || !numericId.test(item.id) || typeof item.name !== 'string'
      || typeof item.preview !== 'string' || !['OPEN', 'CLOSED', 'UNKNOWN'].includes(item.status)
      || !Number.isFinite(Date.parse(item.latestMessageTimestamp))) throw invalid();
    return { id: item.id, name: item.name.slice(0, 512), status: item.status, preview: item.preview.slice(0, 256),
      latestMessageTimestamp: new Date(item.latestMessageTimestamp).toISOString(), previewUnavailable: item.previewUnavailable === true };
  });
  return { threads, updatedAt: new Date(data.updatedAt).toISOString(), unavailablePreviews: threads.filter(t => t.previewUnavailable).length };
}

export function createSupabaseStore(env, fetchImpl) {
  const enabled = env.SOLVE_SUPABASE_ENABLED?.trim().toLowerCase();
  if (!enabled || enabled === 'false') return null;
  if (enabled !== 'true') throw invalid();
  const url = mesaRpcEndpoint(env.SOLVE_SUPABASE_URL);
  const headers = mesaServiceHeaders(env.SOLVE_SUPABASE_SERVICE_ROLE_KEY?.trim());
  const scope = { p_org: env.SOLVE_SUPABASE_ORG_ID, p_connection: env.SOLVE_SUPABASE_CONNECTION_ID };
  if (!uuid.test(scope.p_org) || !uuid.test(scope.p_connection)) throw invalid();

  async function rpc(op, params = {}) {
    try {
      const response = await fetchImpl(url, { method: 'POST', headers, redirect: 'error', cache: 'no-store',
        signal: AbortSignal.timeout(10000), body: JSON.stringify({ p_op: op, ...scope, ...params }) });
      if (!response.ok) throw invalid();
      return await response.json();
    } catch {
      // Errors from PostgREST and fetch can include input. Never relay them to logs or to the browser.
      throw new Error('Persistência da Solve indisponível. Confira o projeto, o acesso e o cadastro da conexão.');
    }
  }

  let verified;
  async function call(op, params) {
    verified ??= rpc('probe').then(value => {
      if (value !== marker) throw invalid();
    }).catch(error => { verified = undefined; throw error; });
    await verified;
    return rpc(op, params);
  }

  function cacheScope(version, inboxId, channelAccountId) {
    if (!uuid.test(version) || !numericId.test(inboxId) || !numericId.test(channelAccountId)) throw invalid();
    return { p_version: version, p_inbox: inboxId, p_channel: channelAccountId };
  }

  return {
    async loadConfig() {
      const data = await call('load');
      if (data === null) return null;
      if (!validConfig(data) || !uuid.test(data.version)) throw invalid();
      return { token: data.token, inboxId: data.inboxId, channelAccountId: data.channelAccountId, version: data.version };
    },
    async saveConfig(config) {
      if (!validConfig(config)) throw invalid();
      const version = await call('save', { p_token: config.token, p_inbox: config.inboxId, p_channel: config.channelAccountId });
      if (!uuid.test(version)) throw invalid();
      return { token: config.token, inboxId: config.inboxId, channelAccountId: config.channelAccountId, version };
    },
    async removeConfig() {
      if (await call('remove') !== true) throw invalid();
    },
    async loadCache(version, inboxId, channelAccountId) {
      const data = await call('cache_read', cacheScope(version, inboxId, channelAccountId));
      return data === null ? null : snapshot(data);
    },
    async saveCache(version, inboxId, channelAccountId, payload) {
      const data = await call('cache_write', { ...cacheScope(version, inboxId, channelAccountId), p_payload: snapshot(payload) });
      if (typeof data !== 'boolean') throw invalid();
      return data;
    },
    async clearCache(version, inboxId, channelAccountId) {
      const cleared = await call('cache_clear', cacheScope(version, inboxId, channelAccountId));
      if (typeof cleared !== 'boolean') throw invalid();
      return cleared;
    }
  };
}
