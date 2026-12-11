import {parseArgs} from 'node:util';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createMirrorClient} from '../server/mirror-client.mjs';
import {createGovernance} from '../server/governance.mjs';
import {importLegacyRuns,readLegacyRuns} from '../server/copilot-import.mjs';

const help=`Migra recomendações e avaliações do SQLite para o espelho Solve.

node scripts/migrate-copilot-runs.mjs --sqlite <arquivo> --project <ref> --org <uuid> --connection <uuid> --inbox <id> --channel <id> --version <versão da conexão> --old-auth local|supabase --old-org <org antiga ou local> [--old-version <versão antiga>] [--apply]

Por padrão apenas lê o SQLite e o espelho. --apply grava por RPC no destino indicado.
Use o mesmo inbox e canal da origem. Para outra versão antiga, repita com --old-version.
A associação exige a chave original e as mensagens na thread autorizada. A fila delimita a cobertura.
A saída JSON traz as contagens e um resultado por run, sem o texto das conversas ou avaliações.
Configure SOLVE_MIRROR_ENABLED, SOLVE_SUPABASE_URL, SOLVE_SUPABASE_SERVICE_ROLE_KEY,
SOLVE_SUPABASE_ORG_ID e SOLVE_SUPABASE_CONNECTION_ID no servidor. Nunca passe credenciais na linha de comando.`;

export async function runMigrationCLI(args,{env=process.env,transport,print=console.log,governanceOptions}={}) {
  const strings=['sqlite','project','org','connection','inbox','channel','version','old-auth','old-org','old-version'];
  const {values}=parseArgs({args,options:{...Object.fromEntries(strings.map(k=>[k,{type:'string'}])),
    help:{type:'boolean'},apply:{type:'boolean'}}});
  if (values.help) {print(help);return 0;}
  if(strings.filter(k=>k!=='old-version').some(k=>!values[k]) || !['supabase','local'].includes(values['old-auth'])) throw new Error('arguments');
  const url=new URL(env.SOLVE_SUPABASE_URL);
  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if(values.org!==env.SOLVE_SUPABASE_ORG_ID || values.connection!==env.SOLVE_SUPABASE_CONNECTION_ID ||
    values.project!==(local?'local':url.hostname.split('.')[0]) ||
    (env.SOLVE_HUBSPOT_INBOX_ID && values.inbox!==env.SOLVE_HUBSPOT_INBOX_ID) ||
    (env.SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID && values.channel!==env.SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID)) throw new Error('destination');
  if(env.SOLVE_MIRROR_ENABLED!=='true')throw new Error('disabled');
  const scope={inboxId:values.inbox,channelAccountId:values.channel,version:values.version};
  const oldNamespace=values['old-auth']==='local'?['local',values['old-org']]:['supabase',url.origin,values['old-org']];
  const governance=createGovernance(env,{...governanceOptions,fetchImpl:transport});
  let result;
  try {
    const mirror=createMirrorClient(env,governance.fetch);
    result=await governance.runJob('copilot.import',()=>importLegacyRuns({rows:readLegacyRuns(resolve(values.sqlite)),mirror,env,scope,oldNamespace,
      oldScope:{...scope,version:values['old-version']??scope.version},apply:values.apply===true}),{origin:'cli'});
  } finally {await governance.close();}
  print(JSON.stringify({project:values.project,...result},null,2));
  return result.totals.failed || result.totals.unmapped?2:0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) runMigrationCLI(process.argv.slice(2)).then(code=>{process.exitCode=code;}).catch(error=>{
  const safe={
    'arguments':'Confira os parâmetros obrigatórios com --help.',
    'destination':'Organização, conexão, projeto, caixa ou canal divergem do ambiente.',
    'disabled':'O espelho precisa estar habilitado no ambiente do servidor.',
    'invalid_destination':'Confira escopo, autorização original e versão de destino.',
    'missing_authorized_queue':'A fila completa não está autorizada ou sincronizada para este destino.',
    'invalid_mirror_queue':'A fila do espelho não pôde ser validada.',
    'mirror_access_denied':'O espelho recusou o acesso. Interrompido; consulte a RPC antes de repetir.',
  };
  console.error(safe[error?.code]??safe[error?.message]??'Não foi possível concluir a migração. Confira o arquivo, o ambiente e a conexão autorizada.');
  process.exitCode=1;
});
