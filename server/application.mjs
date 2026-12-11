import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCheckpointMiddleware } from './checkpoint.mjs';
import { createGovernance } from './governance.mjs';
import { authorizeDesk, createCopilotMiddleware } from './copilot-api.mjs';
import { createMirrorClient } from './mirror-client.mjs';
import { mirrorTurn } from './mirror-turn.mjs';
import { createLiveFeed } from './live-feed.mjs';
import { createAttachmentReader } from './mirror-attachment.mjs';
import { createMirrorStatus } from './mirror-status.mjs';
import { createMirrorWake } from './governance-realtime.mjs';
import { createDeskSession } from './desk-session.mjs';
import { sharedCopilotStore } from './shared-copilot-store.mjs';
import { localRequest } from './hubspot.mjs';
import {createPublicAccess} from './request-access.mjs';

const playbook='playbook-operacional.html';
const root=fileURLToPath(new URL('../',import.meta.url));
const demo=new URL('../demo/'+playbook,import.meta.url);
const playbookPolicy="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

export function installApplication(server, { environment, env=environment(), governance=createGovernance(env, {directory:env.SOLVE_GOVERNANCE_DIRECTORY}) }) {
  server.middlewares.use(governance.middleware);
  if (env.SOLVE_RUNTIME==='production') server.middlewares.use(createPublicAccess(env.SOLVE_PUBLIC_ORIGIN));
  const session=createDeskSession({env,transport:governance.fetch});
  server.middlewares.use(session);
  const mirror=createMirrorClient(env,governance.fetch);
  const checkpoint = createCheckpointMiddleware(env, governance.fetch, () => environment().SOLVE_HUBSPOT_TOKEN, governance.share, governance.observeRequest,{mirror});
  server.middlewares.use(createMirrorStatus({env,mirror,activeScope:checkpoint.activeScope,transport:governance.fetch}));
  server.middlewares.use(governance.api);
  const wake=createMirrorWake(env,governance);
  const live=createLiveFeed({mirror,activeScope:checkpoint.activeScope,wake,
    authorize:env.SOLVE_GOVERNANCE_AUTH==='supabase' ? req=>authorizeDesk(req,env,governance.fetch) : undefined});
  server.middlewares.use(async(req,res,next)=>{
    if (env.SOLVE_GOVERNANCE_AUTH!=='supabase' || !/^\/api\/(hubspot\/|config\/hubspot)/.test(req.url)) return next();
    try {
      if (!localRequest(req)) throw Object.assign(new Error(),{status:403});
      await authorizeDesk(req,env,governance.fetch);
    } catch (error) {
      res.writeHead(error.status||503,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Acesso à caixa indisponível para esta sessão.'}));
      return;
    }
    next();
  });
  async function resolveHistory(req,threadId,messageId) {
    if (!mirror) return checkpoint.resolveHistory(req,threadId,messageId);
    const currentScope=()=>checkpoint.activeScope(req);
    const scope=await currentScope();
    const context=await mirrorTurn(mirror,scope,threadId,messageId,{currentScope});
    if (!context) throw Object.assign(new Error('Sincronizando contexto desta conversa. Tente novamente em instantes.'),{status:409,code:'turn_incomplete'});
    return context;
  }
  const copilot = createCopilotMiddleware({ environment, transport:governance.fetch, resolveHistory,
    sharedStore:mirror ? (scope,id)=>sharedCopilotStore(mirror,scope,id) : undefined });
  server.middlewares.use(live);
  server.middlewares.use(createAttachmentReader({env,mirror,activeScope:checkpoint.activeScope,transport:governance.fetch}));
  server.middlewares.use(checkpoint);
  server.middlewares.use(copilot);
  server.middlewares.use('/api', (_req, res) => {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      .end(JSON.stringify({ error: 'Endpoint não encontrado.' }));
  });
  const privatePath = env.SOLVE_PLAYBOOK_PATH?.trim();
  server.middlewares.use('/' + playbook, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', playbookPolicy);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    if (privatePath && !localRequest(req)) {
      res.writeHead(403).end();
      return;
    }
    try {
      if (env.SOLVE_RUNTIME==='production' && privatePath) await authorizeDesk(req,env,governance.fetch);
      const bytes = await readFile(privatePath ? resolve(root, privatePath) : demo);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : bytes);
    } catch (error) {
      res.writeHead([401,403].includes(error?.status)?error.status:503, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Playbook indisponível.');
    }
  });
  let closing;
  function close() {
    closing ??= (async()=>{live.close();session.close();await copilot.close();await governance.close();})();
    return closing;
  }
  server.httpServer?.once('close',()=>{void close().catch(()=>{});});
  return {governance,stopLive:live.close,close};
}
