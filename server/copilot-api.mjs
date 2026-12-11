import { createHash } from 'node:crypto';
import { hostname, userInfo } from 'node:os';
import { localRequest } from './hubspot.mjs';
import { sameOriginRequest, supabaseAuthDestination } from './request-access.mjs';
import { generateRecommendation as generate, modelSettings } from './copilot-model.mjs';
import { conversationPrefix } from './copilot-policy.mjs';
import { openCopilotStore } from './copilot-store.mjs';
import { compareMessages } from '../shared/customer-turns.mjs';

const route = /^\/api\/copilot\/threads\/(\d{1,32})\/messages\/([A-Za-z0-9_.:%-]{1,480})\/recommendation(?:\/(feedback|versions))?$/;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const error = (status, code, message) => Object.assign(new Error(message), { status, code });
const invalid = () => error(400, 'input', 'Confira os campos da solicitação.');
const changed = () => error(409, 'changed', 'A conexão ou a caixa mudou. Atualize a conversa.');

async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') throw error(415, 'content_type', 'Envie a operação como JSON.');
  const bytes = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > 16384) throw error(413, 'size', 'A solicitação excede o tamanho permitido.');
    bytes.push(buffer);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(bytes).toString('utf8')); } catch { throw invalid(); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  return body;
}

function normalizeFeedback(input) {
  const { runId, target, reaction, comment = '', operationId } = input;
  if (Object.keys(input).some(k => !['runId','target','reaction','comment','operationId'].includes(k))
    || ![runId, target, operationId].every(v => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(v))
    || !['positive','neutral','negative'].includes(reaction) || typeof comment !== 'string' || comment.length > 2000) throw invalid();
  if (reaction !== 'positive' && !comment.trim()) throw error(400, 'comment_required', 'Descreva o que precisa ser ajustado.');
  return { runId, target, reaction, comment: comment.trim(), operationId };
}

export async function authorizeDesk(req, env, transport) {
  const org = env.SOLVE_SUPABASE_ORG_ID || 'local';
  const mode = env.SOLVE_GOVERNANCE_AUTH || 'local';
  if (mode === 'local') return { org: ['local', org], actor: digest(['station', hostname(), userInfo().username]) };
  if (mode !== 'supabase') throw error(503, 'auth_configuration', 'Confira a configuração de identidade da mesa.');
  let url;
  try { url = supabaseAuthDestination(env); } catch { /* Invalid server-side configuration. */ }
  if (!url || org === 'local' || !env.SOLVE_SUPABASE_SERVICE_ROLE_KEY) {
    throw error(503, 'auth_configuration', 'Confira a configuração de identidade da mesa.');
  }
  const bearer = req.headers.authorization;
  if (typeof bearer !== 'string' || !/^Bearer [A-Za-z0-9._-]{1,8192}$/.test(bearer)) throw error(401, 'authentication', 'Sessão necessária.');
  let response, user;
  try {
    response = await transport(new URL('/auth/v1/user', url), { headers: { Authorization: bearer, apikey: env.SOLVE_SUPABASE_SERVICE_ROLE_KEY },
      redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (response.ok) user = await response.json();
  } catch { throw error(503, 'authentication_unavailable', 'Não foi possível validar a sessão.'); }
  if (!response.ok) throw error(response.status >= 500 || response.status === 429 ? 503 : 401, 'authentication', 'Não foi possível validar a sessão.');
  if (typeof user?.id !== 'string' || !user.id || user.app_metadata?.solve_org_id !== org) throw error(403, 'organization', 'Esta sessão não tem acesso à organização.');
  if (user.app_metadata.solve_disabled===true || user.app_metadata.solve_invite_pending===true) throw error(403,'disabled','Este acesso está bloqueado ou aguarda ativação.');
  if (env.SOLVE_MIRROR_ENABLED==='true') {
    const {solve_desk_role:role,solve_connections:connections}=user.app_metadata;
    if (!['closer','supervisor','admin'].includes(role) || !Array.isArray(connections) || !connections.includes(env.SOLVE_SUPABASE_CONNECTION_ID)) {
      throw error(403,'access','Esta sessão não tem acesso à caixa.');
    }
    if (req.url?.startsWith('/api/config/hubspot') && req.method!=='GET' && role!=='admin') throw error(403,'access','Configurar a integração exige acesso de administração.');
  }
  return { org: ['supabase', url.origin, org], actor: digest([url.origin, org, user.id]), admin:user.app_metadata.solve_desk_role==='admin' };
}

function checkedPrefix(history, messageId) {
  if (!history?.scope || typeof history.scope !== 'string' || typeof history.valid !== 'function' || !Array.isArray(history.messages)) throw changed();
  const messages = history.messages.map(({ id, kind, createdAt, text, author, automated, hasAttachment, attachments }) =>
    ({ id, kind, createdAt, text, ...(typeof author === 'string' && author ? { author } : {}), ...(automated===true ? {automated:true} : {}),
      ...(hasAttachment===true || (Array.isArray(attachments) && attachments.length) ? {hasAttachment:true} : {}) }));
  if (messages.some(m => typeof m.id !== 'string' || !['in','out','note'].includes(m.kind) || typeof m.text !== 'string' ||
      !Number.isFinite(Date.parse(m.createdAt))) || new Set(messages.map(m => m.id)).size !== messages.length) throw changed();
  const target = messages.find(m => m.id === messageId);
  if (!target || target.kind !== 'in') throw error(404, 'not_in_history', 'Esta entrada não está disponível na conversa.');
  messages.sort(compareMessages);
  return messages.slice(0,messages.indexOf(target)+1).filter(m=>m.kind!=='note');
}

export function createCopilotMiddleware({ resolveHistory, environment, transport, generateRecommendation = generate, store, sharedStore }) {
  if (typeof transport !== 'function') throw new TypeError('Configure o transporte auditado do copiloto.');
  const work = new Map();
  let local = store;
  async function handle(req, path) {
    if (!localRequest(req) || (req.method === 'POST' && !sameOriginRequest(req))) {
      throw error(403, 'origin', 'Use o copiloto pela mesa local.');
    }
    const match = route.exec(path);
    if (!match) throw error(404, 'route', 'Operação indisponível.');
    const [, threadId, encodedMessageId, action] = match;
    let messageId;
    try {messageId=decodeURIComponent(encodedMessageId);}catch{throw invalid();}
    if(!/^[A-Za-z0-9_.:-]{1,160}$/.test(messageId))throw invalid();
    if (!['GET','POST'].includes(req.method) || (action==='feedback' && req.method!=='POST') || (action==='versions' && req.method!=='GET')) {
      throw error(405, 'method', 'Método indisponível para esta operação.');
    }
    const env = environment();
    const { actor, org } = await authorizeDesk(req, env, transport);
    const input = req.method === 'POST' ? await readJson(req) : {};
    const vote = action==='feedback' ? normalizeFeedback(input) : null;
    if (!vote && Object.keys(input).length) throw invalid();
    const history = await resolveHistory(req, threadId, messageId);
    if(history?.pending)return {status:'context_loading',retryAfterMs:1500};
    return recommend({env,actor,org,threadId,messageId,history,vote,readOnly:req.method==='GET',versions:action==='versions'});
  }
  async function recommend({env,actor,org,threadId,messageId,history,vote=null,readOnly=false,versions=false}) {
    if (history?.superseded) throw error(409,'turn_superseded','Selecione a última mensagem do bloco para consultar a orientação conjunta.');
    if (history?.turnTooLarge) throw error(422,'turn_too_large','O pedido completo excede o limite de leitura do copiloto. A closer precisa revisar o bloco manualmente.');
    if (history?.turnIncomplete) throw error(409,'turn_incomplete','O bloco de mensagens está incompleto. Atualize o histórico antes de gerar a orientação.');
    const messages = checkedPrefix(history, messageId);
    if (!Array.isArray(history.turnMessageIds) || history.turnMessageIds.at(-1)!==messageId) {
      throw error(409,'turn_incomplete','Não foi possível confirmar todas as entradas do bloco. Atualize o histórico.');
    }
    const turnMessageIds = [...history.turnMessageIds];
    const partial = history.partial === true;
    const remote = Boolean(history.mirrorScope && sharedStore);
    if (env.SOLVE_STORAGE==='supabase' && !remote) {
      throw error(503,'storage_configuration','A persistência compartilhada da recomendação está indisponível.');
    }
    const namespace=remote ? ['mirror',env.SOLVE_SUPABASE_ORG_ID,env.SOLVE_SUPABASE_CONNECTION_ID] : org;
    const turn = digest([namespace, history.scope, threadId, turnMessageIds]);
    const cutoff = messages.at(-1).createdAt;
    async function validate() { if (!await history.valid()) throw changed(); }
    await validate();
    const database=remote ? sharedStore(history.mirrorScope,threadId,history.lease) : (local ??= openCopilotStore(env.SOLVE_COPILOT_DIRECTORY || undefined));
    if (versions) {
      const saved=await database.versions(turn,actor);
      await validate();
      return {versions:saved};
    }
    if (vote) {
      const run = await database.find(turn, vote.runId);
      if (!run || (vote.target !== run.id && vote.target !== 'model' && vote.target !== 'next' && !run.tools.some(t => t.id === vote.target))) {
        throw error(404, 'target', 'A versão ou o alvo não está disponível nesta entrada.');
      }
      return database.vote(run, actor, vote, turn);
    }
    const settings = modelSettings(env);
    const generation = digest([turn, settings.model, settings.version, conversationPrefix(messages, messageId, partial,[env.SOLVE_G4OS_API_KEY?.trim()].filter(Boolean),turnMessageIds)]);
    if (readOnly) {
      const run = await database.forGeneration(generation);
      return run ? database.withFeedback(run, actor) : null;
    }
    async function produce(attempt) {
      try {
        const generated = await generateRecommendation({ env, transport, messages, targetId: messageId, partial, turnMessageIds, beforeRepair:validate });
        await validate();
        // Only the validated recommendation is stored. The history, credentials and provider response are transient.
        const { model, version, plan, draft, reason, next, tools, usage, trace, draftSource, draftMode, draftFields, draftReason } = generated;
        return await database.complete(attempt.id, turn, generation, { id: attempt.id, model, version, cutoff, turnMessageIds, partial: partial || generated.partial === true, plan, draft, reason, next, tools,
          ...(draftMode ? {draftMode,draftFields:draftFields ?? []} : {}), ...(draftReason ? {draftReason} : {}),
          ...(usage ? { usage } : {}), ...(trace ? { trace } : {}), ...(draftSource ? {draftSource} : {}) });
      } catch (e) {
        await database.fail(attempt.id);
        throw e;
      }
    }
    async function reserve() {
      const attempt = await database.begin(turn, generation);
      if (attempt.run) return attempt.run;
      if (attempt.busy) throw error(409, 'in_progress', 'A recomendação está em geração. Consulte novamente em instantes.');
      return produce(attempt);
    }
    if (!work.has(generation)) work.set(generation,reserve().finally(()=>work.delete(generation)));
    const run = await work.get(generation);
    await validate();
    return database.withFeedback(run, actor);
  }
  async function middleware(req, res, next) {
    const path = req.url.split('?')[0];
    if (!path.startsWith('/api/copilot/')) return next();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.removeHeader('Access-Control-Allow-Origin');
    try {
      const result = await handle(req, path);
      res.statusCode = result?.status==='context_loading' ? 202 : result ? 200 : 204;
      if(res.statusCode===202)res.setHeader('Retry-After','2');
      res.end(result ? JSON.stringify(result) : undefined);
    } catch (e) {
      if(e?.code==='in_progress') {
        res.statusCode=202;res.setHeader('Retry-After','2');
        return res.end(JSON.stringify({status:'generating',retryAfterMs:1500}));
      }
      // Only domain errors from the authorization, history and model contracts are returned.
      const expected = Number.isInteger(e?.status) && e.status >= 400 && e.status < 600 && typeof e.code === 'string';
      res.statusCode = expected ? e.status : (Number.isInteger(e?.status) && e.status >= 400 && e.status < 600 ? e.status : 503);
      res.end(JSON.stringify(expected ? { code: e.code, error: e.message } : { code: 'unavailable', error: 'O copiloto está indisponível. Tente novamente.' }));
    }
  }
  middleware.forLiveTurn=(threadId,messageId,history)=>{
    if (!sharedStore || !history?.mirrorScope) throw changed();
    return recommend({env:environment(),actor:'worker',threadId,messageId,history});
  };
  middleware.close = async () => { await Promise.allSettled(work.values()); local?.close(); };
  return middleware;
}
