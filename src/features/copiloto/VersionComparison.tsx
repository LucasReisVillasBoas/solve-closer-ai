import { useEffect, useState } from 'react';
import { errorMessage, formatTimestamp } from '../conversas/hubspot';
import { FeedbackPanel } from './FeedbackPanel';
import { requestVersions, type Recommendation } from './api';

function VersionInfo({run,title}:{run:Recommendation;title:string}) {
  const mode = {ready:'Resposta pronta',template:'Modelo para completar',wait:'Aguardar retorno'};
  return <section className="cop-version" aria-label={title}>
    <h5>{title} · {run.version}</h5>
    <p className="cop-meta">{run.model} · Corte em {formatTimestamp(run.cutoff,true)}</p>
    <h6>Plano da closer</h6><ol>{run.plan.map((step,index)=><li key={index}>{step}</li>)}</ol>
    {run.tools.length>0 && <><h6>Consultas sugeridas</h6><ol>{run.tools.map(tool=><li key={tool.id}>{tool.name} · {tool.check}</li>)}</ol></>}
    <h6>{run.draftMode ? mode[run.draftMode] : 'Rascunho registrado'}</h6>
    <p>{run.draft ?? run.draftReason ?? 'Sem texto registrado para o cliente.'}</p>
    <h6>Próximo passo</h6><p>{run.next.owner} · {run.next.event}</p>
    <h6>Minhas avaliações</h6>
    {!Object.keys(run.feedback).length ? <p>Nenhuma avaliação registrada.</p> :
      <ul>{Object.entries(run.feedback).map(([key,vote])=>{
        const target = key===run.id?'Orientação':key==='model'?'Resposta do modelo':key==='next'?'Próximo passo':run.tools.find(t=>t.id===key)?.name ?? key;
        return <li key={key}>{target} · {({positive:'Positiva',neutral:'Neutra',negative:'Negativa'})[vote.reaction]}{vote.comment && <> · {vote.comment}</>}</li>;
      })}</ul>}
  </section>;
}

export function VersionComparison({run,endpoint}:{run?:Recommendation;endpoint:string}) {
  const [opened,setOpened] = useState(false);
  const [reload,setReload] = useState(0);
  const [versions,setVersions] = useState<Recommendation[]>([]);
  const [selection,setSelection] = useState('');
  const [error,setError] = useState('');
  const [loaded,setLoaded] = useState(false);
  useEffect(()=>{
    if (!opened) return;
    const controller = new AbortController();
    setError('');
    requestVersions(endpoint,controller.signal).then(list=>{
      if (!controller.signal.aborted) {
        setVersions(list.filter(v=>v.id!==run?.id));
        setLoaded(true);
      }
    }).catch(reason=>{
      if (!controller.signal.aborted) {setError(errorMessage(reason));setVersions([]);setLoaded(false);}
    });
    return ()=>controller.abort();
  },[opened,endpoint,run?.id,reload]);
  const previous = versions.find(v=>v.id===selection) ?? versions[0];
  return <details className="cop-feedback cop-comparison" onToggle={e=>setOpened(e.currentTarget.open)}>
    <summary>{run ? 'Comparar versões da orientação' : 'Consultar orientações salvas'}</summary>
    {error && <><p role="alert">{error}</p><button className="cop-button" onClick={()=>setReload(n=>n+1)}>Tentar consultar versões novamente</button></>}
    {!loaded && !error && <p role="status">Consultando versões salvas…</p>}
    {loaded && !previous && <p>{run ? 'Esta é a única versão registrada para o bloco.' : 'Nenhuma orientação salva para este bloco.'}</p>}
    {previous && <>
      <label className="cop-field">Versão anterior
        <select value={previous.id} onChange={e=>setSelection(e.target.value)}>
          {versions.map(v=><option key={v.id} value={v.id}>{v.version} · {v.model} · {formatTimestamp(v.cutoff,true)} · {v.id}</option>)}
        </select>
      </label>
      <div className="cop-versions"><VersionInfo run={previous} title="Versão histórica"/>{run && <VersionInfo run={run} title="Versão atual"/>}</div>
      <FeedbackPanel key={previous.id} title="Avaliar versão histórica" endpoint={endpoint} run={previous} onSaved={(target,vote)=>
        setVersions(list=>list.map(v=>v.id!==previous.id ? v : {...v,feedback:{...v.feedback,[target]:vote}}))}/>
    </>}
  </details>;
}

