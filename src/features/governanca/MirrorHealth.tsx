import {useEffect,useState} from 'react';
type MirrorStatus={scannedAt:string|null; verifiedThreads:number; pending:number; failed:number; gaps:number; duplicates:number; rateLimited7d:number;oldestPending:string|null;denied:boolean};

export function MirrorHealth() {
  const [health,setHealth]=useState<MirrorStatus|null>(null);
  const [warning,setWarning]=useState('');
  useEffect(()=>{
    const ctrl=new AbortController();
    async function read(){
      try {
        const res=await fetch('/api/governance/mirror',{signal:ctrl.signal,cache:'no-store'});
        if (!res.ok) throw new Error();
        const status=await res.json();
        if (!ctrl.signal.aborted) {setHealth(status.health);setWarning(status.enabled && !status.health?'Aguardando a primeira sincronização.':'');}
      } catch {if (!ctrl.signal.aborted) setWarning('Sincronização do espelho indisponível.');}
    }
    void read();
    const timer=window.setInterval(read,60000);
    return ()=>{ctrl.abort();window.clearInterval(timer);};
  },[]);
  if (!health && !warning) return null;
  const time=(at:string)=>new Date(at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'});
  return <section className="gov-health" aria-label="Sincronização da caixa Cross"><strong>Sincronização da caixa Cross</strong>
    {warning && <span role="status">{warning}</span>}
    {health && <>{health.denied && <strong>Acesso suspenso</strong>}<span>{health.verifiedThreads} conversas conferidas</span>
      <span>{health.gaps} lacunas</span><span>{health.pending} trabalhos pendentes</span><span>{health.failed} falhas</span>
      <span>{health.duplicates} entregas repetidas</span><span>{health.rateLimited7d} respostas 429 em 7 dias</span>
      {health.scannedAt && <span>Última varredura {time(health.scannedAt)}</span>}
      {health.oldestPending && <span>Pendência mais antiga {time(health.oldestPending)}</span>}</>}
  </section>;
}
