import { receive } from '../_shared/mirror-signature.mjs';
import { runtime } from '../_shared/mirror-runtime.mjs';

Deno.serve(async request => {
  try {
    const read=(key:string)=>Deno.env.get(key), app=runtime(read,fetch);
    const cfg={...app.scope,signatureVersion:read('SOLVE_WEBHOOK_SIGNATURE_VERSION'),secret:read('SOLVE_HUBSPOT_CLIENT_SECRET'),
      publicUrl:read('SOLVE_WEBHOOK_PUBLIC_URL')};
    if(!cfg.publicUrl || !cfg.signatureVersion || !cfg.secret)return new Response(null,{status:503});
    return await receive(request,cfg,app.write);
  }catch{return new Response(null,{status:503});}
});
