import {isCloserReply} from '../shared/customer-turns.mjs';

const plain=value=>String(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();

export function isBriefReturn(text) {
  const words=plain(text).replace(/[^a-z\s]/g,' ').replace(/\s+/g,' ').trim();
  return Boolean(words)&&/^(?:(?:oi+|ola|bom dia|boa tarde|boa noite|tudo bem|tudo certo|como vai|ok|certo|entendi|obrigad[oa]|perfeito|sim|combinado|aguardo|vou aguardar)(?:\s+|$))+$/.test(words);
}

function stageOf(value) {
  const text=plain(value);
  if(/(?:atendimento|caso).{0,25}(?:encerrad|concluid|finalizad|resolvid)|acordo.{0,20}quitad/.test(text))return 'concluido';
  if(/em analise|para analise|aguard.{0,45}(?:retorno|financeiro|juridico|comercial)|vou (?:conferir|verificar|consultar)|assim que.{0,40}retorn/.test(text))return 'pendencia';
  if(/(?:segue|enviei|encaminhei).{0,35}(?:minuta|contrato)|d4sign|assinatura digital/.test(text))return 'assinatura';
  if(/comprovante|conciliacao|financeiro/.test(text))return 'pagamento';
  if(/proposta|condic|parcela|parcelamento|a vista|orcamento/.test(text))return 'proposta';
  if(/boleto/.test(text))return 'boleto';
  if(/assinatura|minuta|contrato/.test(text))return 'assinatura';
  if(/cadastro|imovel|unidade|atendimento|pendencia|juridico|vencimento|acordo/.test(text))return 'atendimento';
  return null;
}

export function continuityState(prefix) {
  const human=prefix.mensagens.filter(message=>message.de==='equipe'&&!message.automatico);
  return [...human].reverse().map(message=>stageOf(message.texto)).find(Boolean) || null;
}

// Retém o último marco humano mesmo com muitas mensagens curtas posteriores.
// Isso seleciona contexto; não transforma uma fala em condição comercial vigente.
export function continuityAnchors(messages) {
  const human=messages.filter(isCloserReply);
  const latest=[...human].reverse().find(message=>stageOf(message.text));
  return latest?[latest]:[];
}
