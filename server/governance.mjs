import { createGovernanceAccess } from './governance-access.mjs';
import { createGovernanceCapture } from './governance-capture.mjs';
import { openJournal } from './governance-journal.mjs';
import { requestParams } from './governance-query.mjs';
import { createGovernanceRemote } from './governance-remote.mjs';
import { openSupabaseJournal } from './governance-supabase-journal.mjs';

const prefix = '/api/governance/';

function route(path) {
  if (path === 'summary' || path === 'health') return { kind: path };
  if (path === 'requests') return { kind: 'list' };
  const match = /^(requests|traces)\/([^/]+)$/.exec(path);
  return match && { kind: match[1] === 'traces' ? 'trace' : 'detail', id: match[2] };
}

export function createGovernance(env, options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  // Only the recorder's own transport bypasses instrumentation. Reads use the normal client.
  const remote = options.remote === undefined
    ? createGovernanceRemote(env, fetchImpl, (...args) => capture.fetch(...args)) : options.remote;
  const journal = env.SOLVE_STORAGE==='supabase'
    ? openSupabaseJournal(env,remote,options) : openJournal(env, remote, options);
  const capture = createGovernanceCapture({ env, fetchImpl, record: journal.record, getHealth: journal.health,
    onRecordError: () => journal.markWriteFailure(),
    canReadHealth: () => (env.SOLVE_GOVERNANCE_AUTH || 'local') === 'local'
      && ['admin', 'summary'].includes(env.SOLVE_GOVERNANCE_ROLE || 'admin') });
  const authorize = createGovernanceAccess(env, capture.fetch);
  async function api(req, res, next) {
    const path = req.url.split('?')[0];
    if (!path.startsWith(prefix)) return next();
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.removeHeader('Access-Control-Allow-Origin');
    try {
      const target = route(path.slice(prefix.length));
      const { role } = await authorize(req, target?.kind);
      if (!target || req.method !== 'GET') {
        res.statusCode = target ? 405 : 404;
        return res.end(JSON.stringify({ error: 'Consulta de governança indisponível.' }));
      }
      const params = requestParams(new URL(req.url, 'http://localhost'), target.id);
      const data = target.kind === 'health' ? journal.health() : await journal.query(target.kind, params);
      if (!data) {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: 'Registro indisponível.' }));
      }
      if (target.kind === 'summary') data.health = journal.health();
      res.end(JSON.stringify({ ...data, canReadDetail: role === 'admin' }));
    } catch (error) {
      res.statusCode = [400,401,403,503].includes(error.status) ? error.status : 503;
      res.end(JSON.stringify({ error: error.status ? error.message : 'Não foi possível consultar a governança.' }));
    }
  }
  return { ...capture, api, flush: journal.flush, health: journal.health, close: journal.close };
}
