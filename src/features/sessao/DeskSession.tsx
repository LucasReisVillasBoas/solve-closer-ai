import {useCallback,useEffect,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {GovernancePage} from '../governanca/GovernancePage';
import '../conversas/settings.css';

type Session={mode:'local'|'supabase';authenticated:boolean;access?:'desk'|'audit';expiresAt?:string};
const local:Session={mode:'local',authenticated:false};
const signedOut:Session={mode:'supabase',authenticated:false};
async function readSession(init?:RequestInit):Promise<Session> {
  const loggingIn=init?.method==='POST';
  const response=await fetch(loggingIn?'/api/session/login':'/api/session',{...init,credentials:'same-origin',cache:'no-store'});
  const json=response.headers.get('content-type')?.includes('application/json');
  if(!init && (response.status===404 || (response.ok && !json && response.headers.get('content-type')?.includes('text/html'))))return local;
  if(!json)throw Error('Não foi possível consultar a sessão da estação.');
  const data=await response.json();
  if(!response.ok)throw Error(({401:'Confira o e-mail e a senha.',403:'Esta conta não tem acesso à mesa.',
    429:'Aguarde antes de tentar novamente.'} as Record<number,string>)[response.status]||'O serviço de identidade está indisponível.');
  if(data?.mode==='local')return local;
  if(data?.mode!=='supabase' || typeof data.authenticated!=='boolean' ||
    (data.authenticated && (!['audit','desk'].includes(data.access) || !Number.isFinite(Date.parse(data.expiresAt)))))throw Error('Resposta de sessão inválida.');
  return data as Session;
}

export function DeskSession({children}:{children:ReactNode}) {
  const [session,setSession]=useState<Session|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [menu,setMenu]=useState<Element|null>(null);
  const request=useRef(0);
  const check=useCallback(async()=>{
    const version=++request.current;
    try {const next=await readSession();if(version===request.current){setSession(next);setError('');}}
    catch{if(version===request.current){setSession(null);setError('Não foi possível consultar a sessão.');}}
  },[]);
  useEffect(()=>{void check();return ()=>{request.current++;};},[check]);
  useEffect(()=>{
    if(!session?.authenticated)return;
    const timer=window.setTimeout(()=>{request.current++;setSession(signedOut);setError('Sua sessão expirou. Entre novamente.');},Math.max(0,Date.parse(session.expiresAt!)-Date.now()));
    const onFocus=()=>{void check();};
    window.addEventListener('focus',onFocus);
    return ()=>{window.clearTimeout(timer);window.removeEventListener('focus',onFocus);};
  },[session,check]);
  useEffect(()=>{
    setMenu(session?.access==='desk'?document.querySelector('#side-nav nav'):null);
  },[session?.access]);
  async function login(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(busy)return;
    const form=event.currentTarget,data=new FormData(form),version=++request.current;
    setBusy(true);setError('');
    try{
      const next=await readSession({method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({email:data.get('email'),password:data.get('password')})});
      if(version===request.current){form.reset();setSession(next);}
    }catch(e){if(version===request.current)setError(e instanceof Error?e.message:'Não foi possível entrar.');}
    finally{const password=form.elements.namedItem('password');if(password instanceof HTMLInputElement)password.value='';setBusy(false);}
  }
  async function logout(){
    const version=++request.current;setBusy(true);setError('');
    try{const next=await readSession({method:'DELETE'});if(version===request.current)setSession(next);}
    catch{if(version===request.current)setError('Não foi possível encerrar a sessão. Tente novamente.');}
    finally{setBusy(false);}
  }
  if(session?.mode==='local')return <>{children}</>;
  const leave=<><button type="button" className="settings-button" disabled={busy} onClick={()=>void logout()}>Sair da sessão</button>
    {error && <p role="alert">{error}</p>}</>;
  if(session?.authenticated && session.access==='audit')return <><aside className="side-nav"><div className="brand"><span>Auditoria Solve</span></div>{leave}</aside><GovernancePage hubspot={false}/></>;
  if(session?.authenticated)return <>{children}{menu?createPortal(leave,menu):leave}</>;
  return <><aside className="side-nav"><div className="brand"><span>Copilot Negociador</span></div></aside>
    <main className="settings-page"><header className="hero"><h1>Entrar na mesa Solve</h1></header>
      <div className="settings-body"><section className="settings-card">
        {session ? <form className="settings-form" onSubmit={login}>
          <label htmlFor="desk-email">E-mail</label>
          <input id="desk-email" type="email" name="email" autoComplete="username" required maxLength={320}/>
          <label htmlFor="desk-password">Senha</label>
          <input id="desk-password" type="password" name="password" autoComplete="current-password" required maxLength={2048}/>
          <button className="settings-button primary" type="submit" disabled={busy}>{busy?'Entrando…':'Entrar'}</button>
        </form>:!error && <p role="status">Verificando acesso…</p>}
        {error && <p role="alert">{error}</p>}
        {!session && error && <button className="settings-button" onClick={()=>void check()}>Tentar novamente</button>}
      </section></div></main></>;
}
