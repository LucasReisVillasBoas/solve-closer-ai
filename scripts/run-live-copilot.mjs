import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createServerEnvironment } from '../server/environment.mjs';
import { createMirrorClient } from '../server/mirror-client.mjs';
import { createGovernance } from '../server/governance.mjs';
import { createCopilotMiddleware } from '../server/copilot-api.mjs';
import { processLiveTurn } from '../server/live-copilot-worker.mjs';
import { sharedCopilotStore } from '../server/shared-copilot-store.mjs';

const environment=createServerEnvironment('production',fileURLToPath(new URL('../',import.meta.url)));
const env=environment();
if (env.SOLVE_RUNTIME==='production' && (env.SOLVE_STORAGE!=='supabase' || env.SOLVE_SUPABASE_ENABLED!=='true' ||
    env.SOLVE_GOVERNANCE_SUPABASE_ENABLED!=='true')) {
  throw new Error('O serviço de produção exige persistência exclusiva no Supabase.');
}
if (env.SOLVE_MIRROR_ENABLED!=='true' || !env.SOLVE_G4OS_API_KEY?.trim() ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(env.SOLVE_MIRROR_VERSION) ||
    ![env.SOLVE_HUBSPOT_INBOX_ID,env.SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID].every(x=>/^\d+$/.test(x))) {
  throw new Error('Configure o espelho, a conexão da caixa e a chave do G4OS no serviço do copiloto.');
}
const governance=createGovernance(env,{directory:env.SOLVE_GOVERNANCE_DIRECTORY});
const mirror=createMirrorClient(env,governance.fetch);
if (!mirror) throw new Error('O serviço do copiloto exige o espelho do Supabase.');
const scope={version:env.SOLVE_MIRROR_VERSION,inboxId:env.SOLVE_HUBSPOT_INBOX_ID,channelAccountId:env.SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID};
const copilot=createCopilotMiddleware({environment,transport:governance.fetch,
  sharedStore:(binding,id,lease)=>sharedCopilotStore(mirror,binding,id,lease)});
const abort=new AbortController();
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>abort.abort());
const once=process.argv.includes('--once');
try {
  do {
    let outcome;
    try {
      outcome=await governance.runJob('copilot.live',()=>processLiveTurn({mirror,scope,forLiveTurn:copilot.forLiveTurn}));
    } catch {
      outcome='storage_unavailable';
    }
    if (outcome!=='idle') console.info('Copiloto:',outcome);
    if (once) { if (!['idle','complete','superseded'].includes(outcome)) process.exitCode=1; break; }
    if (!abort.signal.aborted && outcome!=='complete') await pause(outcome==='storage_unavailable'?5000:1000,undefined,{signal:abort.signal}).catch(()=>{});
  } while (!abort.signal.aborted);
} finally {
  await copilot.close();
  await governance.close();
}
