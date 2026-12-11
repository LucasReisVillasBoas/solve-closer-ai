import {createServer} from 'node:http';
import {readFile,realpath} from 'node:fs/promises';
import {resolve,sep,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {installApplication} from './application.mjs';
import {createSupabaseStore,mesaServiceHeaders} from './supabase-store.mjs';
import {createMirrorClient} from './mirror-client.mjs';

const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const root=fileURLToPath(new URL('../',import.meta.url));
const contentTypes={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
  '.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf','.woff2':'font/woff2','.txt':'text/plain; charset=utf-8','.ico':'image/x-icon'};
const policy="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

export function validateProductionSettings(env) {
  if (env.SOLVE_RUNTIME!=='production') return;
  for (const key of ['SOLVE_SUPABASE_ENABLED','SOLVE_GOVERNANCE_SUPABASE_ENABLED','SOLVE_MIRROR_ENABLED']) {
    if(env[key]!=='true')throw new Error(key+' deve estar habilitado em produção.');
  }
  if (env.SOLVE_STORAGE!=='supabase' || env.SOLVE_GOVERNANCE_AUTH!=='supabase') throw new Error('Produção exige persistência e autenticação Supabase.');
  const origin=new URL(env.SOLVE_PUBLIC_ORIGIN);
  if(origin.protocol!=='https:' || origin.origin!==env.SOLVE_PUBLIC_ORIGIN || origin.username || origin.password)throw new Error('Configure a origem HTTPS pública da mesa.');
  const database=new URL(env.SOLVE_SUPABASE_URL);
  const ref=env.SOLVE_GOVERNANCE_PROJECT_REF;
  if(!/^[a-z0-9]{20}$/.test(ref||'') || database.origin!=='https://'+ref+'.supabase.co' || database.pathname!=='/' || database.search || database.hash ||
     database.username || database.password || env.SOLVE_MIRROR_PROJECT_REF!==ref)throw new Error('Os serviços devem usar o mesmo projeto Supabase.');
  for(const key of ['SOLVE_SUPABASE_ORG_ID','SOLVE_SUPABASE_CONNECTION_ID','SOLVE_MIRROR_VERSION']) {
    if(!uuid.test(env[key]||''))throw new Error('Confira '+key+'.');
  }
  for(const key of ['SOLVE_HUBSPOT_INBOX_ID','SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID'])if(!/^\d{1,32}$/.test(env[key]||''))throw new Error('Confira '+key+'.');
  for(const key of ['SOLVE_HUBSPOT_TOKEN','SOLVE_G4OS_API_KEY'])if(!/^[!-~]{1,8192}$/.test(env[key]||''))throw new Error('Configure '+key+' no servidor.');
  mesaServiceHeaders(env.SOLVE_SUPABASE_SERVICE_ROLE_KEY);
  if(!/^[a-f\d]{40}$/.test(env.SOLVE_RELEASE_SHA||''))throw new Error('Configure SOLVE_RELEASE_SHA com a revisão publicada.');
}

function middlewareStack() {
  const entries=[];
  return {
    use(path,handler) {
      if(typeof path==='function'){handler=path;path='/';}
      entries.push({path,handler});
    },
    async handle(req,res) {
      let index=0;
      async function next() {
        if(res.writableEnded)return;
        const item=entries[index++];
        if(!item){res.writeHead(404).end();return;}
        const pathname=req.url.split('?')[0];
        if(item.path!=='/' && pathname!==item.path && !pathname.startsWith(item.path+'/'))return next();
        // Connect-style callbacks do not return next(); retain its promise so a
        // downstream rejection is handled by the HTTP server's error boundary.
        let following;
        await item.handler(req,res,()=>{following=next();return following;});
        if(following)await following;
      }
      await next();
    },
  };
}

export async function createMesaServer({env,environment=()=>env,directory=resolve(root,'dist'),governance,readiness}={}) {
  validateProductionSettings(env);
  const build=await realpath(directory);
  await readFile(resolve(build,'index.html'));
  const middlewares=middlewareStack();
  const server=createServer((req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('Content-Security-Policy',policy);
    res.setHeader('X-Solve-Mesa',env.SOLVE_RELEASE_SHA || 'local');
    middlewares.handle(req,res).catch(()=>{
      if(res.headersSent){res.destroy();return;}
      res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Serviço temporariamente indisponível.'}));
    });
  });
  server.requestTimeout=60000;
  server.headersTimeout=15000;
  let readinessPromise,lastReadiness=0;
  const checkReady=readiness || (async()=>{
    if(env.SOLVE_RUNTIME!=='production')return true;
    const store=createSupabaseStore(env,governance.fetch);
    const mirror=createMirrorClient(env,governance.fetch);
    const connection=await store.loadConfig();
    if(!connection || connection.version!==env.SOLVE_MIRROR_VERSION || connection.inboxId!==env.SOLVE_HUBSPOT_INBOX_ID ||
      connection.channelAccountId!==env.SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID)throw new Error('Conexão indisponível.');
    const health=await mirror.health(connection);
    if(!health || typeof health!=='object')throw new Error('Espelho indisponível.');
    return true;
  });
  middlewares.use(async(req,res,next)=>{
    if(req.url.split('?')[0]!=='/healthz')return next();
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405).end();return;}
    try {
      if(!readinessPromise || Date.now()-lastReadiness>=10000){lastReadiness=Date.now();readinessPromise=checkReady();}
      if(!await readinessPromise)throw new Error('Indisponível');
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(req.method==='HEAD'?undefined:JSON.stringify({status:'ready',sha:env.SOLVE_RELEASE_SHA || 'local',storage:env.SOLVE_STORAGE || 'local'}));
    }catch{readinessPromise=null;res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({status:'not_ready',sha:env.SOLVE_RELEASE_SHA || 'local'}));}
  });
  const application=installApplication({httpServer:server,middlewares},{env,environment,...(governance?{governance}:{})});
  governance=application.governance;
  middlewares.use(async(req,res)=>{
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405).end();return;}
    let path;
    try {path=decodeURIComponent(req.url.split('?')[0]);}catch{res.writeHead(400).end();return;}
    if(path.includes('\\') || path.includes('\0') || path.split('/').some(segment=>segment.startsWith('.') || segment==='node_modules')){res.writeHead(404).end();return;}
    // This application uses hash routing, so only the root can return index.html.
    const relative=path==='/'?'index.html':path.slice(1);
    const target=resolve(build,relative);
    if(!target.startsWith(build+sep)){res.writeHead(404).end();return;}
    try {
      const canonical=await realpath(target);
      if(!canonical.startsWith(build+sep)){res.writeHead(404).end();return;}
      const bytes=await readFile(canonical),type=contentTypes[extname(canonical)];
      if(!type){res.writeHead(404).end();return;}
      res.writeHead(200,{'Content-Type':type,'Cache-Control':path.startsWith('/assets/')?'public, max-age=31536000, immutable':'no-cache'});
      res.end(req.method==='HEAD'?undefined:bytes);
    }catch{res.writeHead(404).end();}
  });
  return {server,async close(){application.stopLive();server.closeIdleConnections();await new Promise(resolve=>server.close(resolve));await application.close();}};
}
