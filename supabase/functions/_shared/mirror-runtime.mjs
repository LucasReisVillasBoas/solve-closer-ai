import {matches,sha} from './mirror-signature.mjs';
import {executeJob} from './mirror-worker.mjs';

export function runtime(read, fetchImpl) {
  const required=k=>{const v=read(k);if(!v)throw Error('configuration');return v;};
  const base=new URL(required('SUPABASE_URL'));
  if(base.protocol!=='https:' && !['localhost','127.0.0.1','kong'].includes(base.hostname))throw Error('configuration');
  const key=required('SUPABASE_SERVICE_ROLE_KEY');
  const headers={apikey:key,...(!key.startsWith('sb_secret_')?{Authorization:'Bearer '+key}:{})};
  const org=required('SOLVE_SUPABASE_ORG_ID'),connection=required('SOLVE_SUPABASE_CONNECTION_ID');
  const scope={inboxId:required('SOLVE_HUBSPOT_INBOX_ID'),channelAccountId:required('SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID'),
    version:required('SOLVE_MIRROR_VERSION'),portal:required('SOLVE_HUBSPOT_PORTAL_ID'),app:required('SOLVE_HUBSPOT_APP_ID')};
  async function rpc(name,args){
    const response=await fetchImpl(new URL('/rest/v1/rpc/'+name,base),{method:'POST',headers:{...headers,'Content-Type':'application/json'},
      body:JSON.stringify(args),redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw Error('database');return response.json();
  }
  const write=(action,input)=>rpc('solve_mesa_mirror_write_v1',{p_org:org,p_connection:connection,p_action:action,p_input:{...input,...scope}});
  const bucket='solve-mirror-private';
  async function storage(path,options={}){
    let r;
    try {r=await fetchImpl(new URL('/storage/v1/'+path,base),{...options,headers:{...headers,...options.headers},redirect:'error',signal:AbortSignal.timeout(45000)});}
    catch{throw Object.assign(Error('network'),{code:'network'});}
    return r;
  }
  async function storeStream(path,body){
    const r=await storage('object/'+bucket+'/'+path,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body,duplex:'half'});
    if(!r.ok)throw Object.assign(Error('storage'),{code:r.status===413?'oversize':'network',status:r.status});
    await r.body?.cancel();
  }
  async function copyStream(sourceKey,destinationKey){
    const r=await storage('object/copy',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({bucketId:bucket,sourceKey,destinationKey})});
    if(!r.ok){
      const err=await r.json().catch(()=>({}));
      if(r.status!==409&&String(err.statusCode)!=='409'&&err.error!=='Duplicate'&&err.code!=='ResourceAlreadyExists')throw Object.assign(Error('storage'),{code:'network'});
    } else await r.body?.cancel();
  }
  async function cleanup(){
    const paths=await rpc('solve_mesa_mirror_gc_v1',{});
    for(const path of paths){
      const r=await storage('object/'+bucket,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:[path]})});
      if(r.ok)await rpc('solve_mesa_mirror_gc_v1',{p_done:path});
      await r.body?.cancel();
    }
  }
  return {scope,write,async tick(){
    await cleanup();
    await write('init',{});
    async function credential(){
      const saved=await rpc('solve_mesa_store_v1',{p_op:'load',p_org:org,p_connection:connection});
      if(!saved||saved.version!==scope.version||saved.inboxId!==scope.inboxId||saved.channelAccountId!==scope.channelAccountId)throw Error('scope');
      const bound='env SOLVE_HUBSPOT_TOKEN sha256:';
      if(!saved.token.startsWith(bound))return saved.token;
      const local=read('SOLVE_HUBSPOT_TOKEN')||'';
      if(!local||!matches(saved.token,bound+sha(local)))throw Object.assign(Error('credential'),{code:'access'});
      return local;
    }
    const start=Date.now();let processed=0,token;
    while(processed<12&&Date.now()-start<22000){
      const job=await write('claim',{intervalSec:Number(read('SOLVE_MIRROR_SCAN_SECONDS')||900)});
      if(!job)break;
      try {token??=await credential();await executeJob(job,{...scope,token},{write,fetchImpl,storeStream,copyStream});}
      catch(e){await write('fail',{jobId:job.id,lease:job.lease,code:e.code||'network',
        wait:Math.min(86400,Math.max(e.wait||0,Math.min(1800,2**job.attempt)))});if(['rate','access'].includes(e.code))break;}
      processed++;
    }
    return {processed};
  }};
}
