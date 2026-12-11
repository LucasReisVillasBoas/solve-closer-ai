import {useCallback,useEffect,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {GovernancePage} from '../governanca/GovernancePage';
import {DeskIdentityContext,SessionMenu} from './session-context';
import {AccessLayout,PasswordField} from './AccessLayout';
import {ActivateAccount} from './ActivateAccount';
import '../conversas/settings.css';
type Session={mode:'local'|'supabase';authenticated:boolean;access?:'desk'|'audit';expiresAt?:string;admin?:boolean};
const local:Session={mode:'local',authenticated:false},signedOut:Session={mode:'supabase',authenticated:false};
async function readSession(init?:RequestInit):Promise<Session>{
 const response=await fetch(init?.method==='POST'?'/api/session/login':'/api/session',{...init,credentials:'same-origin',cache:'no-store'}),json=response.headers.get('content-type')?.includes('application/json');
 if(!init&&(response.status===404||(response.ok&&!json&&response.headers.get('content-type')?.includes('text/html'))))return local;
 if(!json)throw Error('Não foi possível consultar a sessão da estação.');const data=await response.json();
 if(!response.ok)throw Error(({401:'Confira o e-mail e a senha.',403:'Esta conta não tem acesso à mesa.',429:'Aguarde antes de tentar novamente.'} as Record<number,string>)[response.status]||'O serviço de identidade está indisponível.');
 if(data?.mode==='local')return local;if(data?.mode!=='supabase'||typeof data.authenticated!=='boolean'||(data.authenticated&&(!['audit','desk'].includes(data.access)||!Number.isFinite(Date.parse(data.expiresAt)))))throw Error('Resposta de sessão inválida.');return data as Session;
}
function activation(){const hash=window.location.hash,params=new URLSearchParams(hash.split('?')[1]??'');return hash.startsWith('#ativar')?{token:params.get('token_hash')??'',type:params.get('type')==='recovery'?'recovery' as const:'invite' as const}:null;}
export function DeskSession({children}:{children:ReactNode}){
 const [session,setSession]=useState<Session|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[invite,setInvite]=useState(activation);const request=useRef(0);
 const check=useCallback(async()=>{const version=++request.current;try{const next=await readSession();if(version===request.current){setSession(next);setError('');}}catch{if(version===request.current){setSession(null);setError('Não foi possível consultar a sessão.');}}},[]);
 useEffect(()=>{void check();return()=>{request.current++;};},[check]);
 useEffect(()=>{const read=()=>{const value=activation();if(value){setInvite(value);history.replaceState(null,'',window.location.pathname+window.location.search+'#ativar');}};read();window.addEventListener('hashchange',read);return()=>window.removeEventListener('hashchange',read);},[]);
 useEffect(()=>{if(!session?.authenticated)return;const timer=window.setTimeout(()=>{request.current++;setSession(signedOut);setError('Sua sessão expirou. Entre novamente.');},Math.max(0,Date.parse(session.expiresAt!)-Date.now()));const onFocus=()=>{void check();};window.addEventListener('focus',onFocus);return()=>{window.clearTimeout(timer);window.removeEventListener('focus',onFocus);};},[session,check]);
 async function login(event:FormEvent<HTMLFormElement>){event.preventDefault();if(busy)return;const form=event.currentTarget,data=new FormData(form),version=++request.current;setBusy(true);setError('');try{const next=await readSession({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:data.get('email'),password:data.get('password')})});if(version===request.current){form.reset();setSession(next);}}catch(e){if(version===request.current)setError(e instanceof Error?e.message:'Não foi possível entrar.');}finally{const password=form.elements.namedItem('password');if(password instanceof HTMLInputElement)password.value='';setBusy(false);}}
 async function logout(){const version=++request.current;setBusy(true);setError('');try{const next=await readSession({method:'DELETE'});if(version===request.current)setSession(next);}catch{if(version===request.current)setError('Não foi possível encerrar a sessão. Tente novamente.');}finally{setBusy(false);}}
 if(invite)return <ActivateAccount token={invite.token} type={invite.type} onDone={()=>{setInvite(null);window.location.hash='#mesa';void check();}}/>;
 if(session?.mode==='local')return <>{children}</>;
 const identity={admin:session?.admin===true,authenticated:session?.authenticated===true,busy,error,logout};
 if(session?.authenticated&&session.access==='audit')return <DeskIdentityContext.Provider value={identity}><aside className="side-nav"><div className="brand"><span>Auditoria Solve</span></div><SessionMenu/></aside><GovernancePage hubspot={false}/></DeskIdentityContext.Provider>;
 if(session?.authenticated)return <DeskIdentityContext.Provider value={identity}>{children}</DeskIdentityContext.Provider>;
 return <AccessLayout title="Entre na sua mesa" subtitle="Acesse suas conversas e continue de onde parou.">{session?<form className="access-form" onSubmit={login} aria-busy={busy}><div className="access-field"><label htmlFor="desk-email">E-mail profissional</label><input id="desk-email" type="email" name="email" placeholder="voce@empresa.com.br" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={320}/></div><PasswordField id="desk-password" name="password" label="Senha"/>{error&&<p className="access-error" role="alert">{error}</p>}<button className="access-primary" type="submit" disabled={busy}>{busy?'Entrando…':'Entrar na plataforma'}<span aria-hidden="true">→</span></button><p className="access-help">Precisa de acesso? Solicite um convite ao administrador da sua equipe.</p></form>:<div className="access-loading">{error?<><p className="access-error" role="alert">{error}</p><button className="access-primary" onClick={()=>void check()}>Tentar novamente</button></>:<p role="status">Verificando acesso…</p>}</div>}</AccessLayout>;
}
