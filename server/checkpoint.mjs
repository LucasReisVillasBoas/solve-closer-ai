import { createHash } from 'node:crypto';
import { ConnectionError, discoverHubSpot } from './discovery.mjs';
import { createHubSpotMiddleware, localRequest } from './hubspot.mjs';
import { createLocalConnection } from './local-connection.mjs';
import { createSupabaseStore } from './supabase-store.mjs';
import { createHistoryWindow } from './copilot-history.mjs';
import { sameOriginRequest, inheritRequestAccess } from './request-access.mjs';

const settings = '/api/config/hubspot';
const queue = '/api/hubspot/threads';
const invalidBody = () => new ConnectionError(400, 'input', 'Confira os campos da configuração.');
// A space distinguishes this server-side reference from every accepted form token.
const environmentPrefix = 'env SOLVE_HUBSPOT_TOKEN sha256:';

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new ConnectionError(415, 'content_type', 'Envie a configuração como JSON.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 12_288) throw new ConnectionError(413, 'size', 'Configuração acima do tamanho permitido.');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw invalidBody(); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalidBody();
  if ('token' in data && (typeof data.token !== 'string' || !/^[!-~]{1,8192}$/.test(data.token))) throw invalidBody();
  return data;
}

export function createCheckpointMiddleware(env, fetchImpl, readEnvironmentToken = () => env.SOLVE_HUBSPOT_TOKEN, share, observeRequest, {mirror}={}) {
  const database = createSupabaseStore(env, fetchImpl);
  const store = database || createLocalConnection(env);
  const legacyToken = env.SOLVE_REVIEW_INMEM?.trim().replace(/^Bearer\s+/i, '');
  const inboxId = env.SOLVE_HUBSPOT_INBOX_ID?.trim(), channelAccountId = env.SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID?.trim();
  const hasBootstrapIds = !database && /^\d+$/.test(inboxId) && /^\d+$/.test(channelAccountId);
  function environmentBinding(token) {
    return environmentPrefix + createHash('sha256').update(token).digest('hex');
  }
  let mutation = Promise.resolve();
  let current;
  function resolveConnection(saved, token = readEnvironmentToken()?.trim()) {
    if (saved?.token.startsWith(environmentPrefix)) {
      // Rotation changes the binding, so an old channel or cached queue cannot cross credentials.
      if (!token || saved.token !== environmentBinding(token)) return null;
      return { ...saved, token, credentialSource: 'environment' };
    }
    if (saved === undefined && hasBootstrapIds && (token || legacyToken)) {
      const bootstrapToken = token || legacyToken;
      return { token: bootstrapToken, inboxId, channelAccountId, version: environmentBinding(bootstrapToken),
        source: 'environment', credentialSource: 'environment' };
    }
    return saved ?? null;
  }
  async function config() {
    return resolveConnection(await store.loadConfig());
  }
  function describe(saved) {
    const source = saved?.source ?? (database ? 'supabase' : store.source);
    return { configured: Boolean(saved), source: saved ? source : null, environmentTokenAvailable: Boolean(readEnvironmentToken()?.trim()),
      credentialSource: saved ? saved.credentialSource ?? 'stored' : null,
      inboxId: saved?.inboxId ?? null, channelAccountId: saved?.channelAccountId ?? null };
  }
  function serialize(work) {
    const running = mutation.then(work);
    mutation = running.catch(() => {});
    return running;
  }
  function persistQueue(session, work) {
    // Clearing a snapshot must commit after writes already dispatched for the same connection.
    const running = session.cacheMutation.then(work);
    session.cacheMutation = running.catch(() => {});
    return running;
  }
  async function probe(credential) {
    try { return await discoverHubSpot(credential, fetchImpl); }
    catch (error) {
      if (error instanceof ConnectionError) throw error;
      throw new ConnectionError(502, 'upstream', 'Não foi possível consultar o HubSpot. Tente novamente.');
    }
  }

  async function configure(req, path) {
    if (req.method === 'GET' && path === settings) return describe(await config());
    const test = req.method === 'POST' && path === settings + '/test';
    if (!test && !(path === settings && ['PUT', 'DELETE'].includes(req.method))) {
      throw new ConnectionError(405, 'method', 'Método indisponível para esta operação.');
    }
    if (!sameOriginRequest(req)) {
      throw new ConnectionError(403, 'origin', 'Use a tela de configuração da mesa local.');
    }
    if (req.method === 'DELETE') return serialize(async () => {
      await store.removeConfig();
      current = undefined;
      return describe(null);
    });
    const input = await readBody(req);
    observeRequest?.(input);
    async function apply() {
      const previous = await config();
      const environmentToken = readEnvironmentToken()?.trim();
      const credential = input.token ?? (environmentToken || previous?.token);
      if (!credential) throw invalidBody();
      const useEnvironment = !input.token && Boolean(environmentToken);
      const catalog = await probe(credential);
      if (useEnvironment && readEnvironmentToken()?.trim() !== environmentToken) {
        throw new ConnectionError(409, 'changed', 'O token do ambiente mudou. Teste a conexão novamente.');
      }
      if (test) return catalog;
      if (!catalog.accounts.some(a => a.id === input.channelAccountId && a.inboxId === input.inboxId)) {
        throw new ConnectionError(400, 'selection', 'Escolha uma conta de WhatsApp disponível na caixa selecionada.');
      }
      const saved = await store.saveConfig({ token: useEnvironment ? environmentBinding(credential) : credential,
        inboxId: input.inboxId, channelAccountId: input.channelAccountId });
      current = undefined;
      return describe(resolveConnection(saved));
    }
    return test ? apply() : serialize(apply);
  }

  function scopeOf(saved) {
    return {inboxId:saved.inboxId,channelAccountId:saved.channelAccountId,version:saved.version};
  }
  async function read(req, path, expected) {
    if (req.method !== 'GET') throw new ConnectionError(405, 'method', 'A integração com o HubSpot permite apenas leitura.');
    const saved = await config();
    if (!saved) throw new ConnectionError(503, 'configuration', 'Abra Configurações → HubSpot para conectar a caixa de WhatsApp.');
    if (expected && (current !== expected.session || saved.version !== expected.session.version || !expected.valid())) {
      throw new ConnectionError(409, 'changed', 'A conexão ou o histórico mudou. Atualize a conversa.');
    }
    if (current?.version !== saved.version) {
      current = { version: saved.version, accessEpoch: 0, membershipEpoch: 0, allowStoredQueue: true,
        cacheMutation: Promise.resolve(), history: createHistoryWindow(), pageLoads: new Map(), liveHeads:new Map(), reader: createHubSpotMiddleware({
        SOLVE_HUBSPOT_COLD_BATCH:env.SOLVE_HUBSPOT_COLD_BATCH,
        SOLVE_HUBSPOT_TOKEN: saved.token, SOLVE_HUBSPOT_INBOX_ID: saved.inboxId,
        SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID: saved.channelAccountId,
      }, fetchImpl, share,{mirror,scope:scopeOf(saved)}) };
    }
    const session = current;
    const accessEpoch = session.accessEpoch;
    const membershipEpoch = session.membershipEpoch;
    let data;
    const receiver = { statusCode: 200, setHeader() {}, removeHeader() {}, end(bytes) { data = JSON.parse(bytes); } };
    await session.reader(req, receiver, () => {});
    const scope = [saved.version, saved.inboxId, saved.channelAccountId];
    let code = receiver.statusCode;
    if (code === 401 || code === 403) {
      session.revoked = true;
      session.accessEpoch++;
      session.history.retain([]);
      session.snapshot = undefined;
      session.allowStoredQueue = false;
      if (database) await persistQueue(session, () => database.clearCache(...scope));
    } else if (code === 404 && data.removedThreadId) {
      const removedId = data.removedThreadId;
      delete data.removedThreadId;
      session.membershipEpoch++;
      session.history.forget(removedId);
      session.allowStoredQueue = false;
      if (session.snapshot) {
        const threads = session.snapshot.threads.filter(thread => thread.id !== removedId);
        session.snapshot = { ...session.snapshot, threads, unavailablePreviews: threads.filter(row => row.previewUnavailable).length };
      }
      if (database) await persistQueue(session, () => database.clearCache(...scope));
    } else if (path === queue && code === 200) {
      if (accessEpoch !== session.accessEpoch) throw new ConnectionError(403, 'access', 'A permissão de leitura mudou. Atualize a fila.');
      if (membershipEpoch !== session.membershipEpoch) throw new ConnectionError(409, 'changed', 'A caixa mudou. Atualize a fila.');
      session.revoked = false;
      const full=session.reader.fullQueue();
      session.history.retain(full.threads.map(row => row.id));
      session.allowStoredQueue = true;
      session.snapshot = full;
      if (!mirror && database && !new URL(req.url,'http://localhost').searchParams.has('cursor')) await persistQueue(session, () => database.saveCache(...scope, full));
    } else if (!mirror && path === queue && req.url===queue && [429, 502].includes(code) && !session.revoked) {
      const snapshot = session.snapshot ?? (database && session.allowStoredQueue ? await database.loadCache(...scope) : null);
      if (snapshot && accessEpoch === session.accessEpoch && membershipEpoch === session.membershipEpoch &&
        Date.now() - Date.parse(snapshot.updatedAt) <= 60_000) {
        if (!session.snapshot) {
          session.reader.restoreQueue(snapshot.threads);
          session.snapshot = snapshot;
        }
        data = { ...snapshot, stale: true };
        code = 200;
      }
    }
    if ((await config())?.version !== saved.version || current !== session) {
      throw new ConnectionError(409, 'changed', 'A conexão mudou. Atualize a fila.');
    }
    if (code === 200 && (session.revoked || accessEpoch !== session.accessEpoch)) {
      throw new ConnectionError(403, 'access', 'A permissão de leitura mudou. Atualize a fila.');
    }
    if (code === 200 && membershipEpoch !== session.membershipEpoch) {
      const historyId = path.match(/^\/api\/hubspot\/threads\/(\d+)\/messages$/)?.[1];
      if (!historyId || !session.reader.containsThread(historyId)) throw new ConnectionError(409, 'changed', 'A caixa mudou. Atualize a fila.');
    }
    const match = /^\/api\/hubspot\/threads\/(\d+)\/messages$/.exec(path);
    if (code === 200 && match) {
      if (expected && !expected.valid()) throw new ConnectionError(409, 'changed', 'Atualize a conversa para conferir a entrada.');
      session.history.remember(match[1], new URL(req.url, 'http://localhost').searchParams.get('after'), data);
      const params=new URL(req.url,'http://localhost').searchParams;
      if(params.get('fresh')==='1' && !params.has('after'))session.liveHeads.set(match[1],createHash('sha256').update(JSON.stringify(data.messages)).digest('hex'));
    }
    return { code, data };
  }

  const middleware = async (req, res, next) => {
    const path = req.url.split('?')[0];
    if (!path.startsWith('/api/hubspot/') && path !== settings && path !== settings + '/test') return next();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.removeHeader('Access-Control-Allow-Origin');
    try {
      if (!localRequest(req)) throw new ConnectionError(403, 'local_only', 'Acesso disponível apenas na mesa local.');
      const result = path.startsWith('/api/hubspot/') ? await read(req, path)
        : { code: 200, data: await configure(req, path) };
      res.statusCode = result.code;
      res.end(JSON.stringify(result.data));
    } catch (error) {
      const failure = error instanceof ConnectionError ? error :
        new ConnectionError(503, 'storage', 'Configuração indisponível. Confira o armazenamento da mesa.');
      res.statusCode = failure.status;
      res.end(JSON.stringify({ code: failure.code, error: failure.message }));
    }
  };
  middleware.activeScope=async req=>{
    if(!localRequest(req)) throw new ConnectionError(403,'local_only','Acesso restrito à mesa.');
    const saved=await config();
    if (!saved) throw new ConnectionError(503,'configuration','Abra Configurações → HubSpot para conectar a caixa de WhatsApp.');
    if(current?.version===saved.version && current.revoked) throw new ConnectionError(403,'access','A permissão de leitura mudou. Atualize a fila.');
    return scopeOf(saved);
  };
  middleware.activeConnection=async req=>{
    const scope=await middleware.activeScope(req),saved=await config();
    if(!saved || saved.version!==scope.version)throw new ConnectionError(409,'changed','A conexão mudou durante a leitura.');
    return saved;
  };
  middleware.recentRevision=threadId=>current?.liveHeads.get(threadId);
  middleware.resolveHistory = async (req, threadId, messageId) => {
    if (!localRequest(req)) throw new ConnectionError(403, 'local_only', 'Acesso restrito à mesa.');
    const session = current, saved = await config();
    if (!session || current !== session || !saved || saved.version !== session.version || session.revoked || !session.reader.containsThread(threadId)) {
      throw new ConnectionError(409, 'changed', 'Atualize a fila e reabra a conversa para conferir o acesso.');
    }
    const epoch = session.accessEpoch, membership = session.membershipEpoch;
    const cursor = session.history.cursorFor(threadId, messageId);
    if (cursor === null) throw new ConnectionError(409, 'changed', 'Recarregue o histórico desta entrada na mesa.');
    const binding = session.history.binding(threadId);
    const stillMember = () => current === session && !session.revoked && session.accessEpoch === epoch &&
      session.membershipEpoch === membership && session.reader.containsThread(threadId) && session.history.binding(threadId) === binding;
    const inspected = new Set();
    let context = session.history.turn(threadId, messageId);
    // Duas páginas adicionais por solicitação. Um bloco que ultrapassa a janela
    // continua marcado como incompleto e pode ser retomado após a paginação da mesa.
    while (context?.recoverCursor != null && !context.turnTooLarge && inspected.size < 2 && !inspected.has(context.recoverCursor)) {
      const recover = context.recoverCursor;
      inspected.add(recover);
      const path = queue + '/' + threadId + '/messages';
      const url = recover ? path + '?' + new URLSearchParams({after:recover}) : path;
      const samePage = () => stillMember() && session.history.turn(threadId, messageId)?.recoverCursor === recover;
      let pageLoad = session.pageLoads.get(url);
      if (!pageLoad) {
        pageLoad = { key:{} };
        const fetchPage = () => read(inheritRequestAccess(req,{ method:'GET', url, headers:req.headers, socket:req.socket }), path, { session, valid:samePage });
        pageLoad.start = share ? () => share(pageLoad.key,fetchPage) : () => (pageLoad.promise ??= fetchPage());
        session.pageLoads.set(url,pageLoad);
      }
      let result;
      try { result = await pageLoad.start(); }
      finally { if (session.pageLoads.get(url) === pageLoad) session.pageLoads.delete(url); }
      if (result.code !== 200) throw new ConnectionError(result.code, result.data.code, result.data.error);
      context = session.history.turn(threadId, messageId);
    }
    if (!context || !stillMember()) throw new ConnectionError(409, 'changed', 'A entrada mudou. Atualize o histórico da conversa.');
    if (context.turnTooLarge) throw new ConnectionError(422, 'turn_too_large', 'Este bloco supera o limite de 256 entradas do copiloto.');
    const composition = c => c && createHash('sha256').update(JSON.stringify([c.turnMessageIds,c.messages,c.open,c.turnIncomplete,c.partial])).digest('hex');
    const signature = composition(context);
    const valid = async () => {
      const sameConfig = (await config())?.version === saved.version;
      return sameConfig && stillMember() && composition(session.history.turn(threadId, messageId)) === signature;
    };
    const scope = createHash('sha256').update(JSON.stringify([saved.inboxId, saved.channelAccountId, saved.version])).digest('hex');
    const { recoverCursor, ...resolved } = context;
    return { ...resolved, scope, valid };
  };
  return middleware;
}
