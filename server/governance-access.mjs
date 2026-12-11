import { localRequest } from './hubspot.mjs';
import { supabaseAuthDestination } from './request-access.mjs';

const roles = new Set(['admin', 'summary']);
const deny = (status, message) => Object.assign(new Error(message), { status });

// The local desk trusts its OS user. Shared identity is verified by Supabase Auth;
// app_metadata is issued by an administrator and cannot be supplied via a request filter.
export function createGovernanceAccess(env, transport) {
  const mode = env.SOLVE_GOVERNANCE_AUTH || 'local';
  const localRole = env.SOLVE_GOVERNANCE_ROLE || 'admin';
  const org = env.SOLVE_SUPABASE_ORG_ID || 'local';
  if (!['local','supabase'].includes(mode) || !['none', ...roles].includes(localRole)) throw new Error('Perfil de governança inválido.');
  let authUrl;
  if (mode === 'supabase') {
    const url = supabaseAuthDestination(env);
    if (!env.SOLVE_SUPABASE_SERVICE_ROLE_KEY || org === 'local') {
      throw new Error('Configure o projeto e a organização do Supabase Auth.');
    }
    authUrl = new URL('/auth/v1/user', url);
  }
  return async function authorize(req, kind) {
    if (!localRequest(req)) throw deny(403, 'Acesso restrito à mesa.');
    let role = localRole;
    if (mode === 'supabase') {
      const bearer = req.headers.authorization;
      if (typeof bearer !== 'string' || !/^Bearer [A-Za-z0-9._-]{1,8192}$/.test(bearer)) throw deny(401, 'Sessão necessária.');
      const response = await transport(authUrl, { headers: { Authorization: bearer, apikey: env.SOLVE_SUPABASE_SERVICE_ROLE_KEY },
        redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw deny(response.status >= 500 ? 503 : 401, 'Não foi possível validar a sessão.');
      const user = await response.json();
      if (!user.id || user.app_metadata?.solve_org_id !== org) throw deny(403, 'Empresa sem acesso à governança.');
      if (user.app_metadata.solve_disabled===true || user.app_metadata.solve_invite_pending===true) throw deny(403,'Este acesso está bloqueado ou aguarda ativação.');
      role = user.app_metadata.solve_governance_role;
    }
    if (!roles.has(role) || (['detail','trace'].includes(kind) && role !== 'admin')) throw deny(403, 'Seu perfil não permite esta consulta.');
    return { org, role };
  };
}
