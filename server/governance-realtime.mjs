import { mesaRpcEndpoint, mesaServiceHeaders } from './supabase-store.mjs';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const unavailable=()=>new Error('Aviso privado do espelho indisponível.');
// Node 22's built-in socket accepts headers during upgrade. Never place the service key in the URL.
const openSocket=(url,headers)=>new WebSocket(url,{headers});
const timer=(fn,ms)=>{const t=setTimeout(fn,ms);t.unref?.();return t;};

export function createMirrorWake(env,governance,{dial=openSocket,retryMs=1000,heartbeatMs=20000,joinMs=10000}={}) {
  if(env.SOLVE_MIRROR_ENABLED!=='true' || env.SOLVE_MIRROR_REALTIME_ENABLED==='false') return null;
  const org=env.SOLVE_SUPABASE_ORG_ID,connection=env.SOLVE_SUPABASE_CONNECTION_ID;
  const endpoint=mesaRpcEndpoint(env.SOLVE_SUPABASE_URL);
  if(!uuid.test(org) || !uuid.test(connection) || typeof governance?.runJob!=='function') throw unavailable();
  if(!['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname) &&
    endpoint.hostname!==(env.SOLVE_MIRROR_PROJECT_REF||'intxefwzjkhysxoargll')+'.supabase.co') throw unavailable();
  endpoint.protocol=endpoint.protocol==='https:'?'wss:':'ws:';
  endpoint.pathname='/realtime/v1/websocket';
  endpoint.search='vsn=1.0.0';
  const key=env.SOLVE_SUPABASE_SERVICE_ROLE_KEY?.trim();
  const headers=mesaServiceHeaders(key);
  // The gateway translates opaque API keys. The Realtime server also accepts X-API-Key
  // for legacy signed credentials when the gateway forwards the upgrade directly.
  if(headers.Authorization) headers['x-api-key']=key;
  const groups=new Map();
  function createGroup(topic) {
    const listeners=new Set();
    let socket,joined=false,closed=false,attempt=0,backoff=0,retry,watchdog,pulse,heartbeat;
    let counter=0,cancelJoin;
    const notify=()=>{for(const fn of listeners)fn();};
    const send=(ws,channel,event,payload,ref)=>ws.send(JSON.stringify({topic:channel,event,payload,ref}));
    function clean() {
      clearTimeout(watchdog);clearTimeout(pulse);
      heartbeat=null;
      const old=socket;socket=null;
      try {old?.close();} catch {}
      cancelJoin?.();cancelJoin=null;
    }
    function lost(ws) {
      if(ws!==socket || closed)return;
      const wasJoined=joined;joined=false;
      clean();
      if(wasJoined)notify();
      if(!closed && !retry) retry=timer(()=>{retry=null;connect();},Math.min(30000,retryMs*2**Math.min(backoff++,5)));
    }
    function beat(ws) {
      if(ws!==socket || !joined)return;
      if(heartbeat) return lost(ws);
      heartbeat=String(++counter);
      try {send(ws,'phoenix','heartbeat',{},heartbeat);} catch {return lost(ws);}
      pulse=timer(()=>beat(ws),heartbeatMs);
    }
    function connect() {
      if(closed)return;
      const operation=attempt++?'mirror.realtime.reconnect':'mirror.realtime.connect';
      Promise.resolve().then(()=>governance.runJob(operation,()=>new Promise((resolve,reject)=>{
        if(closed){resolve();return;}
        let ws;
        try {ws=socket=dial(endpoint,headers);} catch {reject(unavailable());return;}
        const ref=String(++counter);
        cancelJoin=()=>reject(unavailable());
        watchdog=timer(()=>lost(ws),joinMs);
        ws.addEventListener('open',()=>{
          if(ws!==socket)return;
          try {send(ws,topic,'phx_join',{config:{private:true,broadcast:{self:false,ack:false},presence:{enabled:false},postgres_changes:[]}},ref);}
          catch {lost(ws);}
        });
        ws.addEventListener('message',({data})=>{
          if(ws!==socket || typeof data!=='string' || data.length>8192)return;
          let m;try{m=JSON.parse(data);}catch{return;}
          if(m?.topic==='phoenix' && m.event==='phx_reply' && m.ref===heartbeat && m.payload?.status==='ok'){heartbeat=null;return;}
          if(m?.topic!==topic)return;
          if(m.event==='phx_reply' && m.ref===ref && !joined) {
            if(m.payload?.status!=='ok')return lost(ws);
            joined=true;backoff=0;clearTimeout(watchdog);cancelJoin=null;resolve();notify();
            pulse=timer(()=>beat(ws),heartbeatMs);
          } else if(['phx_error','phx_close'].includes(m.event) || (m.event==='system' && m.payload?.status==='error')) lost(ws);
          else if(joined && m.event==='broadcast' && m.payload?.event==='wake') notify();
        });
        ws.addEventListener('error',()=>lost(ws));ws.addEventListener('close',()=>lost(ws));
      }))).catch(()=>{if(!closed && !retry && !joined)lost(socket);});
    }
    return {listeners,healthy:()=>joined,connect,close(){closed=true;joined=false;clearTimeout(retry);clean();listeners.clear();}};
  }
  return {
    subscribe(scope,listener) {
      if(!uuid.test(scope?.version) || !/^\d+$/.test(scope.inboxId) || !/^\d+$/.test(scope.channelAccountId)) return null;
      const topic=['realtime:solve-mirror:v1',org.toLowerCase(),connection.toLowerCase(),scope.version.toLowerCase(),scope.inboxId,scope.channelAccountId].join(':');
      let group=groups.get(topic);
      if(!group){group=createGroup(topic);groups.set(topic,group);group.connect();}
      group.listeners.add(listener);
      return {healthy:group.healthy,close(){group.listeners.delete(listener);if(!group.listeners.size){group.close();if(groups.get(topic)===group)groups.delete(topic);}}};
    },
    close(){for(const g of groups.values())g.close();groups.clear();}
  };
}
