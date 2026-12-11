import { mesaRpcEndpoint, mesaServiceHeaders } from './supabase-store.mjs';
import { ConnectionError } from './discovery.mjs';

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const unavailable = () => new ConnectionError(503, 'mirror_unavailable', 'O espelho está indisponível. Confira a sincronização da caixa.');

export function createMirrorClient(env, transport) {
  if (env.SOLVE_MIRROR_ENABLED !== 'true') return null;
  const endpoint = mesaRpcEndpoint(env.SOLVE_SUPABASE_URL, 'solve_mesa_mirror_v1');
  const ref = env.SOLVE_MIRROR_PROJECT_REF || 'intxefwzjkhysxoargll';
  if (!['127.0.0.1','[::1]','localhost'].includes(endpoint.hostname) && endpoint.hostname !== ref+'.supabase.co') throw unavailable();
  const org = env.SOLVE_SUPABASE_ORG_ID, connection = env.SOLVE_SUPABASE_CONNECTION_ID;
  if (!uuid.test(org) || !uuid.test(connection)) throw unavailable();
  const headers = mesaServiceHeaders(env.SOLVE_SUPABASE_SERVICE_ROLE_KEY?.trim());
  const runEndpoint = mesaRpcEndpoint(env.SOLVE_SUPABASE_URL, 'solve_mesa_run_v1');
  const reviewEndpoint = mesaRpcEndpoint(env.SOLVE_SUPABASE_URL, 'solve_mesa_run_review_v1');
  async function call(url, scope, action, input = {}) {
    if (!scope || !scope.version || !/^\d+$/.test(scope.inboxId) || !/^\d+$/.test(scope.channelAccountId)) throw unavailable();
    let response;
    try {
      response = await transport(url, {method:'POST', headers, redirect:'error', cache:'no-store', signal:AbortSignal.timeout(10000),
        body:JSON.stringify({p_org:org,p_connection:connection,p_action:action,p_input:{...input,
          version:scope.version,inboxId:scope.inboxId,channelAccountId:scope.channelAccountId}})});
      if (response.ok) return await response.json();
    } catch { throw unavailable(); }
    if (response.status === 401 || response.status === 403) throw new ConnectionError(403,'access','A conexão perdeu acesso ao espelho.');
    if (response.status === 409) throw new ConnectionError(409,'conflict','O registro foi alterado. Atualize a mesa.');
    throw unavailable();
  }
  return {
    queue:scope => call(endpoint,scope,'queue'),
    visible:(scope,ids)=>call(endpoint,scope,'visible_candidates',{ids}),
    history:(scope,threadId,after,limit=20) => call(endpoint,scope,'history',{threadId,after:after||null,limit}),
    changes:(scope,cursor) => call(endpoint,scope,'changes',{cursor:cursor||null}),
    pending:(scope,cursor) => call(endpoint,scope,'pending_turns',{cursor:cursor||null}),
    health:scope => call(endpoint,scope,'health'),
    ensureReference:(scope,thread)=>call(mesaRpcEndpoint(env.SOLVE_SUPABASE_URL,'solve_mesa_context_reference_v1'),scope,'reference',{thread}),
    attachment:(scope,threadId,messageId,fileId)=>call(endpoint,scope,'attachment',{threadId,messageId,fileId}),
    run:(scope,action,input) => call(runEndpoint,scope,action,input),
    review:(scope,action,input) => call(reviewEndpoint,scope,action,input),
  };
}
