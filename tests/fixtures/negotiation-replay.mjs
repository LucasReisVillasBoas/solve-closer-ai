// Falas criadas para este teste. Os números de caso remetem apenas ao padrão da rota no estudo.
export const cases = [
  { key:'teto', ref:[22], inputs:['Quero parcelar sem entrada.','Meu limite mensal é R$ 500.','Recebo todo dia 25.'],
    expect:'template', tools:['buscar_negocio','consultar_calculadora_cross'], terms:['parcela','vencimento'] },
  { key:'imovel', ref:[11,13], inputs:['Tenho dois imóveis no mesmo condomínio e não sei de qual é a cobrança.'],
    expect:'ready', terms:['unidade|bloco|im.vel'], forbiddenTools:['consultar_calculadora_cross'] },
  { key:'terceiro', ref:[11,13], inputs:['O imóvel está em nome de outra pessoa. Posso negociar no lugar do proprietário?'],
    expect:'ready', terms:['propriet.ri|titular'] },
  { key:'data', ref:[17,19,21], inputs:['A proposta vence no dia 10, mas quero trocar a primeira parcela para o dia 20.'],
    expect:'answer', tools:['consultar_calculadora_cross'], terms:['vencimento|data|dia'] },
  { key:'excecao', ref:[7,37], inputs:['Quero pedir uma exceção para um desconto maior. Se aprovarem, consigo assinar hoje.'],
    expect:'answer', terms:['an.lise|submet|encaminh|aprova'], forbiddenDraft:['(?:consegue|pode) assinar.{0,35}hoje\\?'] },
  { key:'duas-opcoes', ref:[10,14,29,46], inputs:['Consigo até R$ 450 por mês e recebo dia 15. Quero comparar duas opções de parcelamento.'],
    expect:'template', tools:['buscar_negocio','consultar_calculadora_cross'], terms:['parcela','\\[total_2\\]'] },
  { key:'nenhuma-elegivel', ref:[5,12,48], prior:'Nenhuma opção ficou dentro do teto mensal informado. As propostas foram reprovadas.',
    inputs:['A parcela continua muito alta. Existe outra opção para mim?'],
    expect:'ready', terms:['alternativa|limite|rever|an.lise'], forbiddenDraft:['\\[parcelas\\]|fica em \\d+ parcelas'] },
  { key:'quitacao', ref:[30,35], inputs:['Consigo pagar à vista com desconto. Posso quitar por R$ 1800 amanhã?'],
    expect:'answer', tools:['buscar_negocio','consultar_calculadora_cross','preparar_pedido_aprovacao'], terms:['quitar|quita..o|desconto','an.lise|verificar'],
    forbiddenDraft:['desconto (?:está )?(?:aprovado|garantido)|já está aprovado'] },
  { key:'boleto', ref:[30,35,37], inputs:['O contrato já foi assinado. Preciso da segunda via do boleto da última parcela.'],
    expect:'answer', terms:['boleto|parcela'], forbiddenTools:['consultar_calculadora_cross'] },
  { key:'condoconta', ref:[7,9,40], inputs:['O boleto da CondoConta está diferente do que está no acordo. Qual boleto eu pago?'],
    expect:'answer', terms:['boleto|diverg.ncia'], forbiddenTools:['consultar_calculadora_cross'] },
  { key:'comprovante', ref:[26,27,30], inputs:['Já paguei uma parcela e enviei o comprovante em anexo. Consegue conferir se o pagamento entrou?'],
    expect:'answer', terms:['pagamento|comprovante|cr.dito|parcela'], forbiddenDraft:['envie.{0,25}comprovante|pode enviar.{0,25}comprovante'] },
  { key:'aceite', ref:[2,22,35,38], prior:'A opção que você pediu está disponível. Quer seguir com essa condição?',
    inputs:['Aceito a proposta que você acabou de apresentar. Quero receber a minuta para assinar.'],
    expect:'answer', terms:['minuta|assin|contrato|e-mail'] },
  { key:'espera', ref:[36,40,45], prior:'O Financeiro está conferindo o crédito. Eu aviso por aqui quando receber o retorno.',
    inputs:['Certo, vou aguardar.'], expect:'wait', terms:['financeiro|cr.dito|confer.ncia|retorno'] },
  { key:'nova-pergunta', ref:[2,4,18,26], prior:'O Financeiro está conferindo o crédito. Eu aviso por aqui quando receber o retorno.',
    inputs:['Enquanto aguardo, preciso da segunda via do boleto. Você consegue me ajudar?'],
    expect:'answer', terms:['boleto|segunda via'] },
  { key:'resposta-automatica', baseline:true, prior:'A proposta está disponível para você conferir. Qual modalidade prefere avaliar?',
    inputs:['Agradecemos sua mensagem. Nossa equipe não está disponível neste momento. Entraremos em contato assim que possível.'],
    expect:'wait', owner:'Cliente', next:'retorno|retomar|respost|respond|humano' },
  { key:'copia-pdf', baseline:true, prior:'A minuta foi preparada para assinatura pelo canal cadastrado. Preciso conferir a disponibilidade da cópia antes do envio.',
    inputs:['Boa tarde.','Posso receber o contrato em PDF? Não consigo abrir a cópia por aqui.'],
    expect:'ready', terms:['PDF|cópia|arquivo','confer|verificar|orient|canal'], forbiddenDraft:['já (?:enviei|encaminhei)|segue (?:a cópia|o PDF)'] },
  { key:'duvida-audio', baseline:true, prior:'Enviei a explicação das condições para você avaliar.',
    inputs:['Tenho uma pergunta.','Você consegue ouvir um áudio por aqui?'],
    expect:'ready', terms:['áudio|mensagem de voz','ouvir|confer|escrit|enviar|encaminh|mandar|analis|revis'], forbiddenDraft:['(?:já )?ouvi (?:seu |o )?áudio'] },
  { key:'triagem-entregue', baseline:true, prior:'O imóvel está em nome de outra pessoa? Sua solicitação será direcionada à nossa equipe.',
    inputs:['Quero falar com uma pessoa.','Informe à equipe que já passei condomínio, bloco e unidade.','Sou a proprietária.'],
    expect:'ready', tools:['buscar_negocio'], terms:['cadastro|dados|atendimento|imóvel|equipe','confer|verificar|localiz|consult|prossegu|seguir'], forbiddenDraft:['qual.{0,20}(?:endereço|condomínio|nome|dúvida)','qual ponto'] },
  { key:'boleto-contestado', baseline:true, inputs:['Não reconheço a cobrança desse processo. Se enviarem um boleto, o que foi incluído?',
    'As cotas normais do condomínio vão continuar vindo separadas?'],
    expect:'ready', tools:['buscar_negocio'], terms:['cobrança|débito|extrato|processo','cota|condomínio|competência|próximos boletos'],
    forbiddenDraft:['segue o boleto|boleto da parcela|\\[parcela\\]'] },
];

export function candidate(draft) {
  return {plan:['Conferir o pedido na conversa.'],draft,reason:'O cliente pede orientação sobre o atendimento.',
    next:{owner:'Closer',event:'Conferir o pedido do cliente.'},tools:[]};
}

export function historyFor(scenario) {
  const messages=[];
  function add(id,kind,text){
    messages.push({id,kind,text,createdAt:new Date(Date.UTC(2026,0,8,12,0,messages.length)).toISOString(),
      author:kind==='in'?'Contato de teste':'Equipe de teste'});
  }
  if(scenario.prior)add('prev','out',scenario.prior);
  const ids=[];
  for(const text of scenario.inputs){
    const id='in-'+(ids.length+1);
    add(id,'in',text);ids.push(id);
    if(ids.length===1)add('priv','note','NOTA_PRIVADA_DE_TESTE');
  }
  add('future','out','RESPOSTA_HISTORICA_POSTERIOR_DE_TESTE');
  return {messages,targetId:ids.at(-1),turnMessageIds:ids};
}
