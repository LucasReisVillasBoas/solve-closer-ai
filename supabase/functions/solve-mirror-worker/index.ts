import { matches } from '../_shared/mirror-signature.mjs';
import { runtime } from '../_shared/mirror-runtime.mjs';

Deno.serve(async req=>{
  if(req.method!=='POST')return new Response(null,{status:405});
  const read=(key:string)=>Deno.env.get(key), key=read('SOLVE_MIRROR_WORKER_SECRET');
  if(!key||key.length<32||!matches(req.headers.get('authorization'),'Bearer '+key))return new Response(null,{status:401});
  try{return Response.json(await runtime(read,fetch).tick());}catch{return new Response(null,{status:503});}
});
