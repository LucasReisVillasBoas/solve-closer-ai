import {createGovernanceAccess} from './governance-access.mjs';

export function createMirrorStatus({env,mirror,activeScope,transport}) {
  const authorize=createGovernanceAccess(env,transport);
  return async(req,res,next)=>{
    if (req.url!=='/api/governance/mirror') return next();
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json');
    if (req.method!=='GET') {res.statusCode=405;return res.end();}
    try {
      await authorize(req,'summary');
      const scope=mirror && await activeScope(req);
      const health=scope && await mirror.health(scope);
      res.end(JSON.stringify({enabled:Boolean(mirror),health}));
    } catch (error) {
      res.statusCode=error.status||503;
      res.end(JSON.stringify({error:'Não foi possível consultar a sincronização desta caixa.'}));
    }
  };
}
