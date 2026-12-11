import { performance } from 'node:perf_hooks';
import { CopilotError, conversationPrefix, instructions, reviewWithheldDraft, validateRecommendation } from './copilot-policy.mjs';
import { negotiation } from './copilot-negotiation.mjs';

// G4 OS Desktop → chaves de API → exemplos de uso: POST /v1/chat/completions,
// Bearer da chave do workspace e choices[0].message.content. GET /v1/models lista os aliases autorizados.
const endpoint = new URL('https://llmgateway.g4oscloud.com/v1/chat/completions');
const defaultModel = 'claude-haiku-4-5-20251001';
const policyVersion = 'consultivo-v5-continuidade-2026-12-11';
const remoteFailure = () => new CopilotError(502,'model_unavailable','O G4OS não conseguiu concluir a recomendação.');
const invalidReply = () => new CopilotError(502,'model_output','O G4OS devolveu uma resposta que a mesa não conseguiu validar.');

export function modelSettings(env) {
  const model = env.SOLVE_G4OS_MODEL?.trim() || defaultModel;
  if (model.length>160 || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) {
    throw new CopilotError(503,'model_configuration','Confira o identificador em SOLVE_G4OS_MODEL.');
  }
  return {model,version:policyVersion};
}

function upstreamError(status) {
  if (status===429) return new CopilotError(429,'model_rate_limit','O G4OS atingiu o limite de uso. Aguarde antes de tentar novamente.');
  if (status===401) return new CopilotError(503,'model_access','Confira a credencial SOLVE_G4OS_API_KEY no servidor da mesa.');
  if ([400,403,404,422].includes(status)) return new CopilotError(503,'model_configuration','Confira o acesso da credencial e configure um modelo autorizado em SOLVE_G4OS_MODEL.');
  if (status===402) return new CopilotError(503,'model_credits','Confira o saldo de créditos do G4OS.');
  return remoteFailure();
}

async function limitedJSON(response) {
  const limit=65536;
  if (!response.body) throw invalidReply();
  if (Number(response.headers.get('content-length'))>limit) { await response.body.cancel(); throw invalidReply(); }
  const reader=response.body.getReader();
  const chunks=[];
  let size=0;
  try {
    for (;;) {
      const {value,done}=await reader.read();
      if (done) break;
      size+=value.length;
      if (size>limit) { await reader.cancel(); throw invalidReply(); }
      chunks.push(value);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw invalidReply(); }
  } finally { reader.releaseLock(); }
}

async function requestCandidate({transport,key,model,system,prefix,signal}) {
  let completion;
  try {
    const response=await transport(endpoint,{method:'POST',redirect:'error',cache:'no-store',signal,
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json',Accept:'application/json'},
      body:JSON.stringify({model,stream:false,max_tokens:1400,messages:[
        {role:'system',content:system},{role:'user',content:JSON.stringify(prefix)}
      ]})});
    if (!response.ok) { await response.body?.cancel().catch(()=>{}); throw upstreamError(response.status); }
    completion=await limitedJSON(response);
  } catch (error) {
    if (error instanceof CopilotError) throw error;
    if (signal.aborted || ['TimeoutError','AbortError'].includes(error?.name)) {
      throw new CopilotError(504,'model_timeout','O G4OS demorou a responder. Tente novamente.');
    }
    throw remoteFailure();
  }
  const inputTokens=completion?.usage?.prompt_tokens;
  const outputTokens=completion?.usage?.completion_tokens;
  const usage=Number.isSafeInteger(inputTokens) && inputTokens>=0 && Number.isSafeInteger(outputTokens) && outputTokens>=0
    ? {inputTokens,outputTokens} : undefined;
  const choice=completion?.choices?.[0];
  const unusable = {candidate:null,usage};
  if (choice?.finish_reason!=='stop' || typeof choice.message?.content!=='string'
    || choice.message.tool_calls?.length || choice.message.function_call || choice.message.refusal) return unusable;
  const content=choice.message.content.trim();
  if (content.includes(key)) return unusable;
  // O gateway também entrega o objeto em um bloco JSON Markdown completo.
  const fence=/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(content);
  let candidate;
  try { candidate=JSON.parse(fence ? fence[1] : content); } catch { return unusable; }
  if (!candidate || typeof candidate!=='object' || Array.isArray(candidate) || JSON.stringify(candidate).includes(key)) return unusable;
  return {candidate,usage};
}

const repairInstruction = [
  'A orientação anterior foi rejeitada na validação. Gere outra com base apenas nas falas autorizadas.',
  'Escolha uma próxima ação concreta. Para plan, checks e next.event use frases simples de conferência, como “Consultar o negócio da unidade.”',
  'Em reason descreva brevemente o pedido do cliente. Evite listar condições ou reproduzir números e datas. Nenhum campo pode declarar um fato que dependa de consulta.',
  'Devolva só um objeto JSON completo, curto, com as chaves plan, tools, reason, next e draft. Use até três passos curtos no plano e uma frase em cada conferência. Use null para uma espera já comunicada.',
].join('\n');

export async function generateRecommendation({env,transport,messages,targetId,partial=false,turnMessageIds,beforeRepair}) {
  const trace=[];
  function observed(id,name,status,start,input,output) {
    trace.push({id,name,status,durationMs:performance.now()-start,input,output});
  }
  const policyStart=performance.now();
  const settings=modelSettings(env);
  const key=env.SOLVE_G4OS_API_KEY?.trim();
  if (!key || key.length>8192 || !/^[!-~]+$/.test(key)) throw new CopilotError(503,'model_configuration','Configure SOLVE_G4OS_API_KEY no servidor da mesa.');
  if (typeof transport!=='function') throw new CopilotError(503,'model_transport','Transporte de governança do G4OS indisponível.');
  const prefix=conversationPrefix(messages,targetId,partial,[key],turnMessageIds);
  const card=negotiation(prefix);
  const system=instructions(card);
  observed('policy','Preparar o contexto autorizado','concluída',policyStart,
    {versao:settings.version},{falas:prefix.mensagens.length,falasNoBloco:prefix.quantidadeNoBloco,contextoParcial:prefix.historicoParcial,notasIncluidas:false});
  const signal=AbortSignal.timeout(45000);
  async function ask(id,name,instruction) {
    const start=performance.now();
    let reply;
    try { reply=await requestCandidate({transport,key,model:settings.model,system:instruction,prefix,signal}); }
    catch (error) {
      if (!(error instanceof CopilotError) || error.code!=='model_output') throw error;
      reply={candidate:null};
    }
    observed(id,name,reply.candidate?'concluída':'saída descartada',start,{modelo:settings.model,falas:prefix.mensagens.length},
      {usoInformado:Boolean(reply.usage),...reply.usage});
    return reply;
  }
  let {candidate,usage}=await ask('model','Consultar o G4OS',system);
  const firstCandidate=candidate;
  let validationStart=performance.now();
  let result;
  try {
    result=validateRecommendation(candidate,prefix,card);
  } catch (error) {
    if (!(error instanceof CopilotError) || error.code!=='model_output') throw error;
    observed('validation-first','Validar a primeira orientação','reformulação necessária',validationStart,
      {versao:settings.version},{orientacaoAceita:false});
    await beforeRepair?.();
    const repair=await ask('model-repair','Reformular orientação com o G4OS',system+'\n'+repairInstruction);
    candidate=repair.candidate;
    // Só publicar um total quando as duas chamadas informarem o consumo.
    usage=usage && repair.usage ? {inputTokens:usage.inputTokens+repair.usage.inputTokens,
      outputTokens:usage.outputTokens+repair.usage.outputTokens} : undefined;
    validationStart=performance.now();
    try {result=validateRecommendation(candidate,prefix,card);}
    catch(second){
      if(!(second instanceof CopilotError) || second.code!=='model_output')throw second;
      if(card.route!=='esclarecer' && card.draft!==null) {
        for(const reply of [candidate,firstCandidate]){
          if(!Array.isArray(reply?.plan) || !reply.plan.length || !Array.isArray(reply.tools) ||
            typeof reply.reason!=='string' || typeof reply.next?.event!=='string' ||
            typeof reply.draft!=='string' || !reply.draft.trim() || reply.draft.length>(card.fields.length?900:600))continue;
          const publicOnly=validateRecommendation({plan:['Verificar o pedido.'],draft:reply.draft,reason:'O pedido exige conferência.',
            tools:[],next:{owner:'Closer',event:'Verificar a situação.'}},prefix,card);
          if(publicOnly.draft){
            result={...publicOnly,plan:card.plan,tools:card.tools,next:card.next,
              reason:card.gate+' As verificações internas seguem o playbook. O rascunho do G4OS foi validado separadamente.'+
                (prefix.historicoParcial?' O histórico disponível para este turno é parcial.':'')};
            observed('validation','Validar rascunho separadamente','rascunho aprovado',validationStart,{versao:settings.version},{orientacaoAceita:false,origemRascunho:'model'});
            observed('fallback','Recuperar verificações do playbook','orientação interna local',performance.now(),{orientacaoRetida:true},{origemRascunho:'model'});
            return {...settings,...result,trace,...(usage?{usage}:{})};
          }
        }
      }
      observed('validation','Validar a reformulação','orientação retida',validationStart,{versao:settings.version},{orientacaoAceita:false});
      const fallbackStart=performance.now();
      result=reviewWithheldDraft({},candidate,prefix,card);
      observed('fallback','Preparar alternativa do playbook','alternativa local',fallbackStart,{orientacaoRetida:true},{origemRascunho:result.draftSource});
      return {...settings,...result,trace,...(usage?{usage}:{})};
    }
  }
  const withheld=result.draft===null && result.draftMode!=='wait';
  observed('validation','Validar orientação e rascunho',withheld?'rascunho retido':'aprovada',validationStart,
    {versao:settings.version},{ferramentasSugeridas:result.tools.length,origemRascunho:result.draftSource});
  if (withheld) {
    const fallbackStart=performance.now();
    result=reviewWithheldDraft(result,candidate,prefix,card);
    observed('fallback','Preparar alternativa do playbook',result.draftMode==='template'?'modelo para conferência':'pergunta ou orientação local',fallbackStart,
      {rascunhoRetido:true},{origemRascunho:result.draftSource});
  }
  return {...settings,...result,trace,...(usage?{usage}:{})};
}
