import {createContext,useContext} from 'react';
export type DeskIdentity={admin:boolean;authenticated:boolean;busy:boolean;error:string;logout:()=>Promise<void>};
export const DeskIdentityContext=createContext<DeskIdentity>({admin:false,authenticated:false,busy:false,error:'',logout:async()=>{}});
export const useDeskIdentity=()=>useContext(DeskIdentityContext);
export function SessionMenu(){const identity=useDeskIdentity();if(!identity.authenticated)return null;return <div className="session-menu"><button type="button" disabled={identity.busy} onClick={()=>void identity.logout()}>Sair da sessão</button>{identity.error && <p role="alert">{identity.error}</p>}</div>;}
