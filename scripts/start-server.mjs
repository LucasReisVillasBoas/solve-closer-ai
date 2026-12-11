import {fileURLToPath} from 'node:url';
import {createServerEnvironment} from '../server/environment.mjs';
import {createMesaServer} from '../server/http-server.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const environment=createServerEnvironment(process.env.NODE_ENV || 'production',root);
const env=environment();
const port=Number(process.env.PORT || 4175);
if(!Number.isInteger(port) || port<1 || port>65535)throw new Error('PORT inválida.');
const app=await createMesaServer({env,environment});
app.server.listen(port,env.SOLVE_RUNTIME==='production'?'0.0.0.0':'127.0.0.1',()=>console.log('Mesa Solve disponível na porta '+port+'.'));
let closing=false;
async function stop(){if(closing)return;closing=true;const deadline=setTimeout(()=>process.exit(1),20000);deadline.unref();await app.close();clearTimeout(deadline);}
process.on('SIGTERM',()=>void stop());
process.on('SIGINT',()=>void stop());
