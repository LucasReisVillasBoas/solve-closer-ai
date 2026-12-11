// Commercial sources in this stage are suggested checks. Public statements, including
// statements by the closer, never substitute for a calculator version or an approval.
import {continuityState,isBriefReturn} from './conversation-continuity.mjs';
const plain=s=>String(s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const checks={
  buscar_negocio:['Consultar negócio','Localize o processo no HubSpot pela triagem. Confira unidade, garantidora, etapa, responsável, último acordo e ticket. Confira o proprietário na matrícula do App Solve antes de negociar.'],
  consultar_calculadora_cross:['Simular na Calculadora Cross','Use o processo vinculado e as premissas mais recentes. Confira data-base e prazo da carteira desde a aquisição, entrada, total, parcelas, validade e alçada na mesma versão.'],
  revisar_anexo:['Revisar anexo','Abra o arquivo do caso e verifique legibilidade, parcela, data e valor. Um comprovante isolado não identifica o crédito.'],
  consultar_financeiro:['Consultar Financeiro','Concilie o comprovante com a parcela e o extrato do acordo. Distinga crédito parcial, integral e pendente.'],
  consultar_pendencia_juridica:['Consultar Jurídico','Confira o ticket, o processo, a matrícula e a pendência documental. Solicite a planilha ou a minuta ao Jurídico no ticket vinculado.'],
  preparar_pedido_aprovacao:['Preparar pedido de aprovação','Reúna a versão, a condição pedida e o compromisso de assinatura. Solicite decisão da gestão e confira seu alcance antes de apresentar o resultado.'],
  preparar_registro_aceite:['Preparar registro do aceite','Compare a escolha com a condição vigente, confirme os proprietários e reúna os dados faltantes para a minuta.'],
  conferir_assinatura:['Conferir assinatura','Confira no ticket e na D4Sign o documento, os destinatários e todas as assinaturas antes do encaminhamento ao Pós-venda.'],
  preparar_acompanhamento:['Preparar acompanhamento','Confira ticket, área responsável e evento de retomada antes de retornar ao cliente.'],
};
const deal='buscar_negocio',calc='consultar_calculadora_cross',approval='preparar_pedido_aprovacao',legal='consultar_pendencia_juridica';
const follow='preparar_acompanhamento',finance='consultar_financeiro',receipt='revisar_anexo',accept='preparar_registro_aceite',sign='conferir_assinatura';
const calculator='Versão vigente da Calculadora Cross para o mesmo negócio, modalidade e data-base';
const fld=(key,label,source,kind,max,min)=>({key,label,source,kind,...(Number.isFinite(max)?{max}:{}),...(Number.isFinite(min)?{min}:{})});
const fieldSet=(suffix='',cap)=>[
  fld('parcelas'+suffix,'Quantidade de parcelas'+(suffix?' da segunda opção':''),calculator,'count'),
  fld('valor_parcela'+suffix,'Valor mensal'+(suffix?' da segunda opção':''),calculator,'money',cap),
  fld('total'+suffix,'Total da opção'+(suffix?' comparada':''),calculator,'money'),
  fld('primeiro_vencimento'+suffix,'Primeiro vencimento'+(suffix?' da segunda opção':''),calculator,'date'),
];
const tools=(ids,custom={})=>ids.map(id=>({id,name:checks[id][0],check:custom[id]||checks[id][1]}));
const closer=(event)=>({owner:'Closer',event});
const client=(event)=>({owner:'Cliente',event});
const caseCard=(route,draft,gate,ids,plan,next,more={})=>({route,draft,gate,tools:tools(ids,more.checks),plan,next,
  fields:more.fields??[],match:more.match,force:more.force??true});
const num='(?:\\d{1,3}(?:\\.\\d{3})+|\\d+)(?:,\\d{1,2})?';
function monthlyCap(lines){
  let last;
  for(const line of lines){
    if(/(?:nao (?:sei|tenho)|ainda nao defini).{0,16}(?:teto|limite|orcamento)|(?:desconsidere|ignore|esqueca) (?:o |meu )?(?:teto|limite)|nao (?:posso|consigo) mais pagar|(?:teto|limite).{0,12}(?:mudou|nao vale)/.test(line))last=undefined;
    const patterns=[
      '(?:teto(?: mensal)?|limite(?: mensal)?|orcamento(?: mensal)?|parcela(?:s)? (?:de )?ate|(?:consigo|posso) (?:pagar )?ate|(?:no )?maximo)(?: (?:de|e|seria|ate|para mim))*\\s*[:=]?\\s*(?:r\\$\\s*)?('+num+')',
      '(?:r\\$\\s*)?('+num+')\\s*(?:por mes|mensais|ao mes)',
      ...(last&&/corrigindo|na verdade|agora (?:so )?(?:consigo|posso)/.test(line)?['(?:corrigindo|na verdade|agora (?:so )?(?:consigo|posso))(?:[, :]*(?:so|pagar|ate))*[, :]*(?:r\\$\\s*)?('+num+')']:[]),
    ];
    const matches=patterns.flatMap(p=>[...line.matchAll(new RegExp(p,'g'))]).sort((a,b)=>a.index-b.index);
    for(const m of matches){
      if(/^\s*(?:de |para a )?entrada/.test(line.slice(m.index+m[0].length)))continue;
      const value=Number(m[1].replaceAll('.','').replace(',','.'));
      if(value>0&&Number.isFinite(value))last=value;
    }
  }
  return last;
}

function disputesCharge(line) {
  const charge=/cobranc|cobrad[oa]|debito|divida/.test(line);
  return (charge||/parcelas?|cotas?/.test(line)) &&
    (/nao (?:reconheco|concordo|devo)|contest|indevid|(?:estou|estamos|acredito estar) em dia/.test(line) ||
      (charge&&/por\s?que|qual (?:a )?(?:origem|razao)|qual (?:o )?motivo|de onde (?:vem|veio)/.test(line)));
}

export function negotiation(prefix) {
  const customerEntries=prefix.mensagens.filter(m=>m.noBloco&&m.de==='cliente');
  const customerBlock=customerEntries.map(m=>plain(m.texto));
  const disputeAt=customerBlock.findLastIndex(disputesCharge);
  const later=disputeAt<0?[]:customerBlock.slice(disputeAt+1);
  // A greeting or request for a faster reply keeps the dispute open. A subsequent
  // concrete request must still reach the payment, offer, signature or other route.
  const nextRequest=later.findIndex(line=>/segunda via|\b(?:paguei|assinei|aceito|recuso|escolho)\b|mudei de ideia|mudando de assunto|outr[oa] (?:duvida|assunto|pedido)/.test(line) ||
    /(?:quero|preciso|gostaria|pode|envie|manda|mande|enviei|segue|posso|como|onde).{0,50}(?:boleto|comprovante|parcelar|parcelamento|proposta|desconto|excecao|assinar|assinatura|minuta)/.test(line));
  const active=nextRequest<0?customerBlock:later.slice(nextRequest);
  const lines=prefix.mensagens.filter(m=>m.de==='cliente').map(m=>plain(m.texto));
  const out=prefix.mensagens.filter(m=>m.de==='equipe'&&!m.automatico).map(m=>plain(m.texto));
  const lastOut=out.at(-1)||'', all=lines.join(' '), block=active.join(' ');
  const correction=block.split(/\b(?:na verdade|corrigindo|mudei de ideia|melhor dizendo)\b/).at(-1);
  const intent=correction!==block && /(?:quitar|parcelar|boleto|assinar|paguei)/.test(correction)?correction:block;
  const cap=monthlyCap(lines);
  let dateKnown=false;
  for(const l of lines) {
    if(/(?:recebo|salario|vencimento|primeira parcela).{0,28}(?:dia\s*)?\d|\bdia\s*\d/.test(l))dateKnown=true;
    if(/(?:ainda )?nao sei.{0,22}(?:dia|data|quando)|(?:meu salario|o dia|a data).{0,10}mudou(?!.*dia\s*\d)/.test(l))dateKnown=false;
  }
  const neg=/parcela|parcelar|negoci|acordo|condic|entrada|desconto|quitar|quitacao|assin|proposta|consigo (?:pagar |ate)|meu teto/.test(intent);
  const wait=/aguard|assim que|(?:te |eu )(?:aviso|retorno)|quando (?:receber|tiver) (?:o )?retorno|esta (?:conferindo|verificando)|em analise|encaminhei|vou (?:verificar|conferir|consultar)/.test(lastOut);
  const ack=/^(?:[\s,.!?]*(?:ok|certo|entendi|obrigad[oa]|perfeito|tudo bem|combinado|vou aguardar|aguardo|to aguardando|esta bem|sim)[\s,.!?]*)+$/;
  const file=prefix.mensagens.some(m=>m.noBloco&&m.hasAttachment);
  if(disputeAt>=0 && nextRequest<0 &&
    !/segunda via|comprovante|parcelar|pedir (?:uma )?excecao|quero negociar|quero (?:um |o )?parcelamento|cotas? (?:normais|futuras)|processo judicial/.test(customerBlock.slice(disputeAt).join(' '))) {
    const urgent=/urgen|pressa|preciso de (?:uma? )?(?:resposta|retorno) (?:agora|rapido)/.test(block);
    const relatedFile=customerEntries.slice(disputeAt).some(m=>m.hasAttachment);
    const draft=(urgent?'Entendo a urgência. ':'')+'Vou conferir a origem das cobranças e os meses a que elas se referem no extrato do imóvel. Depois te explico o que encontrei.';
    return caseCard('contestacao_cobranca',draft,
      'A pessoa questiona a origem da cobrança. A alegação de estar em dia precisa ser comparada com as competências e os registros. Evite assumir dívida, acordo ou crédito.',
      [deal,...(relatedFile?[receipt]:[])],['Localize o negócio e confira o vínculo com a unidade. Compare as competências e as parcelas cobradas com o extrato e, se houver acordo, com a planilha vigente.',
        ...(relatedFile?['Confira o conteúdo do arquivo recebido e a qual parcela ele se refere.']:[]),
        'Se houver divergência de crédito, solicite conciliação ao Financeiro. Explique quais lançamentos deram origem à cobrança após conferir as fontes.'],
      closer('Explicar quais competências compõem a cobrança ou retornar com a divergência apurada.'),
      {match:urgent?/^(?=.*urgen)(?=.*(?:confer|verific|consult))(?=.*cobranc)(?=.*(?:meses|periodos|competencias|extrato))[^?]+$/:/^(?=.*(?:confer|verific|consult))(?=.*cobranc)(?=.*(?:meses|periodos|competencias|extrato))[^?]+$/,
        checks:{[deal]:'Confira unidade e negócio no HubSpot, competências, parcelas e extrato. Verifique se existe acordo vinculado e, nesse caso, a quais parcelas se referem as cobranças.'}});
  }
  if(/(?:mensagem|resposta) automatica|nao (?:posso|podemos|consigo) (?:atender|responder)|nao (?:estou|estamos) disponive|(?:estou|estamos) (?:ausente|indisponivel|em atendimento)|agradec(?:o|emos) (?:a |o |sua |seu )?(?:mensagem|contato)/.test(intent) &&
    /(?:retorn|respon|contato).{0,55}(?:possivel|breve|em seguida|assim que)|assim que.{0,40}(?:retorn|respon)|fora do (?:horario|expediente)/.test(intent)&&!/[?]/.test(intent))
    return caseCard('retorno_cliente',null,'O contato informou indisponibilidade por resposta automática e indicou que retornará.',[],['Aguarde o retorno humano antes de iniciar uma proposta.'],client('Retomar quando o contato responder pessoalmente.'));
  if(/audio|mensagem de voz/.test(intent)&&/(?:ouve|ouvir|escutar|escuta|ouviu|posso (?:enviar|mandar)|consegue (?:abrir|receber))/.test(intent))
    return caseCard('audio',file?'Recebi o arquivo. Vou conferir se o áudio está acessível. Se preferir, também pode me escrever por aqui.':
      'Pode enviar o áudio por aqui. Vou verificar se consigo ouvi-lo; se preferir, pode me escrever também.',
      'Confira a disponibilidade e a legibilidade da mídia. Não afirme que já ouviu o áudio.',file?[receipt]:[],['Verifique se há uma mídia acessível antes de usar seu conteúdo.'],closer('Revisar a mídia ou a mensagem escrita.'),{match:/audio|ouvir|midia/});
  if(/pdf|copia|via do (?:documento|contrato)|arquivo do contrato/.test(intent)&&/contrato|minuta|assinatura|d4sign|documento/.test(intent+' '+out.slice(-4).join(' ')))
    return caseCard('copia_contrato','Vou conferir a versão do documento e o canal disponível para te orientar sobre a cópia.',
      'Confira a identidade e o vínculo, o arquivo da minuta ou contrato, a versão vigente, os destinatários e o canal autorizado antes de compartilhar.',[deal,sign,follow],
      ['Localize o documento no ticket e confirme em qual canal a cópia pode ser fornecida.'],closer('Orientar sobre acesso ao arquivo conferido.'),{match:/documento|copia|arquivo/});
  if(/atende.{0,18}human|atendente|falar com (?:uma |um )?(?:pessoa|consultor|consultora)|atendimento humano/.test(intent) ||
    (prefix.mensagens.some(m=>m.automatico)&&/proprietari|titular|imovel|condominio|unidade|endereco informado/.test(block)&&!neg)){
    return caseCard('triagem','Vou seguir com os dados que você já informou e conferir o cadastro do imóvel para dar continuidade ao atendimento.',
      'Aproveite o cadastro e as respostas da triagem. Confira o negócio e a matrícula antes de negociar.',[deal],['Recupere o cadastro da triagem e identifique a pendência a tratar com a closer.'],closer('Retomar o atendimento com o caso localizado.'),{match:/cadastro|atendimento|imovel/});
  }
  if(lastOut.includes('?') && /assin.{0,35}(?:hoje|mesmo dia)/.test(lastOut) && /aprov|analise|condicao|excecao/.test(lastOut) &&
    /^(?:sim|consigo|posso|confirmo)[.! ]*$/.test(block))
    return caseCard('submissao','Vou preparar o pedido para análise e te retorno quando houver uma decisão.',
      'A resposta confirma disponibilidade para assinatura, sem provar aprovação ou aceite da minuta.',[deal,approval],['Confira o pedido e encaminhe para a decisão comercial.'],{owner:'Comercial',event:'Avaliar a condição solicitada.'},{match:/analis|decisao/});
  if(wait && !lastOut.includes('?') && active.every(x=>ack.test(x)) && !block.includes('?') && !file){
    const owner=/financ|credito|concili/.test(lastOut)?'Financeiro':/jurid|minuta/.test(lastOut)?'Jurídico':/comercial|aprov|mayara|joao pedro/.test(lastOut)?'Comercial':'Closer';
    return caseCard('espera',null,'A equipe já comunicou a conferência e o bloco apenas acusa ciência.',[follow],
      ['Acompanhe a pendência sem repetir a mensagem de espera.'],{owner,event:'Retomar quando a área responsável devolver a conferência no ticket.'});
  }
  if(wait && /novidade|algum retorno|ja (?:responde|volt)|como esta o andamento/.test(intent)&&!neg&&!/boleto|comprovante/.test(intent))
    return caseCard('atualizacao','Vou conferir se já houve retorno no seu atendimento e te aviso por aqui.','Há uma nova pergunta sobre a pendência anterior.',[follow],['Confira se a área respondeu no ticket.'],closer('Retomar com a atualização da área responsável.'),{match:/retorno|andamento|atualiz/});
  if(!file && active.every(isBriefReturn)) {
    const stage=continuityState(prefix);
    if(stage==='proposta')return caseCard('retomar_proposta',
      'Olá! Conseguiu avaliar as condições que conversamos? Qual opção faz mais sentido para você, ou precisa de algum ajuste?',
      'O cliente retomou uma conversa com proposta anterior. Faça o acompanhamento sem reiniciar o atendimento. Valores e vencimentos anteriores exigem conferência antes de reapresentar condições.',
      [deal,follow],['Retome a proposta anterior e pergunte qual opção atende ao cliente ou o que precisa ajustar.',
        'Confira a última proposta e o andamento no HubSpot. Consulte a Calculadora Cross somente se precisar alterar ou reapresentar valores e vencimentos.'],
      client('Indicar a opção de interesse ou o ajuste necessário.'),{match:/avali|condic|proposta|opcao|opcoes|ajuste/,
        checks:{[deal]:'Confira o negócio já identificado, a última proposta pública, a versão e a pendência mais recente. Não repita triagem nem trate cifras históricas como vigentes.',
          [follow]:'Acompanhe a proposta e registre a próxima ação sugerida. Não marque aceite por uma saudação ou por interesse.'}});
    if(stage==='pendencia')return caseCard('retomar_pendencia','Olá! Vou conferir o andamento da análise do seu atendimento e te atualizar por aqui.',
      'Há uma conferência anterior pendente. Retome essa pendência em vez de perguntar novamente o motivo do contato.',[deal,follow],
      ['Confira a pendência e o retorno da área responsável antes de atualizar o cliente.'],closer('Retomar com a atualização conferida.'),{match:/andamento|analis|retorno|atualiz/});
    if(stage==='assinatura')return caseCard('retomar_assinatura','Olá! Vamos retomar a etapa de assinatura. Você precisa de ajuda para continuar?',
      'A conversa anterior trata da assinatura. Confira documento e destinatários; não presuma assinatura concluída.',[deal,sign],
      ['Retome a etapa do documento e confira se há uma dificuldade para continuar.'],client('Informar se precisa de ajuda com a assinatura.'),{match:/assinatura|documento/});
    if(stage==='pagamento')return caseCard('retomar_pagamento','Olá! Vou conferir o andamento da conferência do pagamento e te atualizar por aqui.',
      'Retome a conferência anterior sem afirmar crédito ou quitação a partir do histórico.',[deal,finance],
      ['Confira a pendência anterior com o Financeiro e o próximo retorno.'],closer('Atualizar o cliente após a conferência.'),{match:/pagamento|confer|financeiro/});
    if(stage==='boleto')return caseCard('retomar_boleto','Olá! Vamos retomar o atendimento sobre o boleto. Você precisa de ajuda com essa etapa?',
      'A conversa anterior trata do boleto. Confira a mesma parcela antes de orientar ou reenviar.',[deal,follow],
      ['Retome o pedido de boleto e identifique a dificuldade atual.'],client('Indicar a dificuldade com o boleto.'),{match:/boleto/});
    if(stage==='atendimento')return caseCard('retomar_atendimento','Olá! Vamos continuar seu atendimento. Qual ponto do que conversamos você precisa conferir?',
      'Há contexto anterior de atendimento. Retome o ponto pendente sem recomeçar a triagem.',[deal],
      ['Aproveite os dados e a pendência da conversa anterior.'],client('Esclarecer o ponto pendente.'),{match:/continu|convers|atendimento/});
    return caseCard('saudacao','Olá! Como posso ajudar você hoje?',stage==='concluido'?'O último retorno humano encerrou o assunto anterior. Identifique se há um novo pedido.':'A abertura não contém um pedido comercial.',[],['Acolha e ouça o pedido.'],client('Informar o motivo do contato.'),{match:/ajuda|duvida|ola|oi/});
  }
  const ambiguous=/dois imoveis|duas unidades|dois apartamentos|qual (?:das )?unidade|mais de um imovel/.test(block+' '+lastOut);
  const specific=/\b(?:bloco|unidade|apartamento|apto|casa)\s*[:#-]?\s*(?:\d+|[a-z]\b)/.test(block);
  if(ambiguous&&!specific) return caseCard('imovel','Qual é o bloco e a unidade do imóvel que você quer consultar?',
    'Localize um único imóvel antes da simulação.',[deal],['Use o endereço já informado para separar os imóveis. Peça apenas o dado que os distingue.'],client('Identificar o imóvel.'),{match:/bloco|unidade/});
  const speaker=lines.filter(line=>/sou (?:a |o )?(?:proprietari|titular|inquilin|filh|espos|sindic)|(?:imovel|apartamento|nome) (?:e |esta )?(?:da minha|do meu)|em nome (?:do meu|da minha|de outra)|para (?:meu pai|minha mae)|nao sou (?:o |a )?titular/.test(line)).at(-1)||'';
  const third=Boolean(speaker)&&!/^(?!.*nao sou).*(?:sou (?:a |o )?(?:proprietari|titular))/.test(speaker);
  const onlyDebt=/(?:saldo|debito|extrato|cobranca|competencias|valor atualizado)/.test(intent)
    && !/negoci|parcelar|novo parcelamento|propost|propor|desconto|quitar|assin|aceito|alterar|rever as condic/.test(intent);
  if(third&&onlyDebt) return caseCard('debito_terceiro','Vou conferir o imóvel e a planilha vigente antes de te orientar sobre o débito.',
    'Um interessado pode consultar o débito atualizado após a identificação de um único imóvel e da planilha vigente. A negociação e o contrato exigem o proprietário na matrícula.',[deal],
    ['Confira o vínculo com um único imóvel e restrinja a resposta ao débito identificado na planilha atual.'],closer('Orientar sobre o débito após conferir a fonte.'),{match:/imovel|planilha|debito/});
  if(third&&neg) return caseCard('terceiro','Para combinar as condições, preciso falar com o proprietário que consta na matrícula. Ele consegue participar da conversa?',
    'Confira a matrícula no App Solve. A negociação e o contrato cabem ao proprietário.',[deal],['Identifique o caso e solicite a participação do proprietário antes de propor condições.'],client('Viabilizar o contato com o titular.'),{match:/proprietari|titular/});
  if(/nao (?:localiz|encontr).*(?:caso|processo|negocio)|(?:sem|falta) (?:a )?planilha/.test(block+' '+lastOut))
    return caseCard('sem_planilha','Vou conferir o cadastro e a planilha do imóvel antes de te orientar sobre o débito.',
      'Se a busca não localizar um caso único ou faltar a planilha, abra um ticket para o Jurídico.',[deal,legal],['Tente os dados já fornecidos e indique no ticket o que faltou na busca.'],{owner:'Jurídico',event:'Retornar a localização ou a planilha do imóvel.'},{match:/planilha|cadastro/});
  if(/condo\s*conta/.test(intent)&&/boleto|diverg|site|nao (?:consigo|aparece)|diferent/.test(intent))
    return caseCard('condoconta','Vou conferir qual boleto corresponde ao seu acordo antes de te encaminhar a via.',
      'No ticket do caso, marque Pedro Hess e Mayara para conferir a divergência CondoConta. Use o fluxo do acordo existente.',[deal,follow],
      ['Confira a parcela e a divergência e encaminhe pelo ticket do acordo.'],closer('Retomar após conferência da via correta.'),{match:/boleto|via/});
  const paymentIntent=intent.replace(/(?:ainda )?nao (?:paguei|fiz o pagamento|transferi|foi pago)|sem comprovante/g,'');
  if(/paguei|ja (?:foi pago|pago|transferi)|pagamento (?:parcial|anterior)|amortiza|comprovante|credito parcial/.test(paymentIntent)){
    const offered=/posso (?:enviar|mandar)|quer (?:que|o)|vou (?:enviar|mandar)/.test(intent);
    const attached=file;
    const reported=!offered && /(?:segue|enviei|anexei|mandei|aqui esta) (?:o |meu )?(?:arquivo|comprovante)/.test(block);
    const amort=/amortiza|pagamentos anteriores/.test(intent);
    const credited=/financeiro.{0,60}(?:identific|concili|confirm).{0,45}(?:parcela|parcial)/.test(lastOut)&&!/nao |sem |pendente|aguard/.test(lastOut);
    const needsBill=/(?:preciso|quero|manda|mandar|enviar|envie).{0,30}boleto|segunda via/.test(intent);
    const row=fld('parcela','Parcela conciliada','Retorno do Financeiro no ticket, com vínculo à parcela do acordo','count');
    return caseCard(amort?'amortizacao':'pagamento',needsBill?'Vou conferir a aplicação do pagamento e qual boleto corresponde à parcela que você precisa.':
      credited?'O pagamento foi identificado na parcela [parcela]. Você quer conferir também o próximo vencimento?':
      attached?'Recebi o arquivo. Vou conferir o conteúdo e a qual parcela o pagamento se refere. Te retorno por aqui.':
      reported?'Vou verificar se o comprovante que você mencionou está disponível e conferir a parcela correspondente.':
      amort?'Vou conferir as datas e os valores dos pagamentos anteriores com o Financeiro antes de calcular a amortização.':'Pode enviar um comprovante legível para conferirmos o pagamento?',
      credited?'Só utilize com a parcela conciliada no retorno do Financeiro. Um crédito parcial não quita o acordo.':
        'Comprovante e declaração precisam de conciliação. A quitação exige crédito integral identificado pelo Financeiro. Amortizações com datas estão em validação com o Financeiro.',
      [deal,...(attached||reported?[receipt]:[]),finance,...(amort?[calc]:[]),...(needsBill?[follow]:[])],['Localize o acordo e distinga o relato do crédito conciliado.'],attached||reported||amort||credited||needsBill?{owner:'Financeiro',event:'Identificar parcela e saldo após conciliação.'}:client('Apresentar o comprovante para conferência.'),
      {fields:credited&&!needsBill?[row]:[],match:needsBill?/boleto/:attached?/conferir|verificar/:/comprovante|conferir/});
  }
  if(/boleto|segunda via/.test(intent)){
    if(/contest|judici|processo|cobrancas? futuras?|proximas cotas|quem (?:cobra|emite)|nao reconheco/.test(intent) && !/ultima (?:via|parcela) (?:do|de) (?:meu )?(?:acordo|parcelamento)/.test(intent))
      return caseCard('boleto_em_disputa','Vou conferir a origem da cobrança e quem emite os próximos boletos antes de te orientar.',
        'Localize o processo e o ticket. Confira competências em disputa e se as cotas futuras são emitidas pelo condomínio, pela garantidora ou pelo Pós-venda. Não presuma um acordo assinado.',
        [deal,legal],['Separe a cobrança em disputa das cotas futuras e confira quem é responsável pela emissão.'],closer('Orientar após identificar a cobrança e sua origem.'),{match:/origem|cobranca|emiss/});
    const fields=[fld('parcela','Número da parcela','Acordo e parcela no ticket de Pós-venda','count'),fld('vencimento','Vencimento do boleto','Arquivo conferido do boleto da mesma parcela','date')];
    return caseCard('boleto','Segue o boleto da parcela [parcela], com vencimento em [vencimento]. É essa a parcela que você precisava?',
      'Confira o acordo, a parcela e o contrato assinado no HubSpot. Pós-venda deve disponibilizar o boleto correto. Anexe o arquivo antes de copiar a resposta. O Pix da calculadora é para entrada ou quitação.',
      [deal,follow],['Localize o ticket da parcela e confira o arquivo disponível no Pós-venda.'],closer('Anexar a via correta e confirmar que atende ao pedido.'),{fields});
  }
  const sub=/pode (?:enviar|mandar|encaminhar|levar|submeter)|autorizo.{0,30}(?:analise|encaminhar|submeter)/.test(intent);
  if(sub && /analis|aprov|excecao|pedido|proposta|condicao/.test(intent+' '+lastOut))
    return caseCard('submissao','Vou encaminhar seu pedido para análise e te aviso quando houver retorno.',
      'Autorização para submeter não é aceite do acordo nem aprovação. Somente a gestão habilitada move a etapa de aprovação realizada.',[deal,approval],['Confira o pedido e a versão antes de submetê-los.'],{owner:'Comercial',event:'Registrar a decisão sobre esta condição.'},{match:/analis|encaminhar/});
  if(/d4sign|assinatura|assinei|assinamos|contrato (?:assinado|para assinar)|onde assino/.test(intent)){
    return caseCard('assinatura','Vou conferir o status da assinatura digital e te orientar pelo e-mail cadastrado.',
      'Confira destinatários e status na D4Sign. Encaminhe ao Pós-venda somente depois de todas as assinaturas.',[deal,sign,follow],['Confira o documento e diferencie envio, assinatura individual e assinatura de todos.'],closer('Orientar conforme a situação da D4Sign.'),{match:/assinatura|documento/});
  }
  if(/nao (?:aceito|quero (?:essa|esta) (?:proposta|opcao)|vou aceitar)|recuso|desisti/.test(intent))
    return caseCard('recusa','Que ponto da condição você gostaria de rever para avaliarmos uma alternativa?',
      'O cliente recusou a proposta. Preserve a versão anterior e identifique a objeção antes de simular novamente.',[deal],['Reconheça a recusa e identifique o que precisa mudar.'],client('Indicar o ajuste desejado.'),{match:/rever|alternativa|ajust/});
  if(/aceito|escolho|fico com (?:a |essa )?opcao|pode (?:preparar|fazer) (?:a minuta|o contrato)/.test(intent)){
    const chosen=/\b(?:primeira|segunda|ultima|opcao\s*[a-b1-2]|\d+\s*(?:vezes|parcelas|x)|a vista|sem entrada|com entrada)\b/.test(intent);
    const options=/duas (?:condicoes|opcoes|alternativas)|primeira.{0,100}segunda|opcao\s*(?:1|a).{0,150}opcao\s*(?:2|b)|\d+\s*(?:x|parcelas).{0,90}\bou\b.{0,90}\d+\s*(?:x|parcelas)/.test(lastOut);
    const expired=/expir|venceu|fora da validade|nao esta mais (?:valida|disponivel)/.test(lastOut+' '+intent);
    const offered=/(opcao|condicao|proposta|parcelamento).{0,75}(disponivel|vigente|aprovad|oferec|apresent|fica em|r\$|\d+\s*(?:x|parcelas))|(?:podemos oferecer|posso te oferecer|temos a seguinte condicao)/.test(lastOut);
    const declined=/recusad|negad|reprovad/.test(lastOut);
    const label=/\b(primeira|segunda|opcao\s*[ab12])\b/.exec(intent)?.[1];
    const explicitOption=label?new RegExp('\\b'+label+'\\b(?: (?:foi|esta|ficou|opcao)){0,2} (?:aprovad|disponivel|vigente)').test(lastOut):false;
    const specificChoice=/\b(?:opcao\s*[ab12]|\d+\s*(?:vezes|parcelas|x)|sem entrada|com entrada)\b/.exec(intent)?.[0];
    const mismatch=specificChoice && !lastOut.includes(specificChoice);
    if(!offered || mismatch || (options&&!chosen)||expired || (declined&&!explicitOption))return caseCard('escolher',expired||!offered||declined||mismatch?'Vou conferir qual opção está vigente antes de seguir com o seu pedido.':'Qual das condições apresentadas você quer escolher?',
      'Identifique a opção oferecida e confira a versão vigente. Uma escolha sem correspondência ou de uma opção recusada exige esclarecimento.',[deal,...(expired?[calc]:[])],
      ['Identifique a opção e confira a validade da versão antes de registrar o aceite.'],closer('Retomar ao identificar a opção vigente.'),{match:/condic|opcao/});
    const email=/tenho acesso (?:ao |a esse |a este )?e-?mail|meu e-?mail.{0,30}(?:certo|correto|acesso)|e-?mail.{0,24}consigo acessar/.test(all);
    return caseCard('aceite',email?'Vou conferir a condição escolhida e os dados da minuta antes de orientar sobre a assinatura digital.':'Você tem acesso ao e-mail cadastrado para receber a minuta de assinatura digital?',
      'Vincule o aceite inequívoco à opção, à versão aprovada e à validade. Com os dados dos proprietários, encaminhe a minuta pelo ticket ao Jurídico.',[deal,accept,legal],
      ['Confirme qual versão o cliente escolheu e confira os dados restantes do proprietário.'],closer('Encaminhar a minuta pelo ticket após validar a condição e os proprietários.'),{match:email?/minuta|assinatura/:/e-?mail/});
  }
  const declinesException=/nao (?:quero|posso|vou).{0,20}excecao|sem excecao|parcelamento padrao/.test(intent);
  if(!declinesException && /excecao|fora (?:da|do) (?:alcada|limite)|parcelas? (?:desiguais|diferentes)|primeiras? parcelas?.{0,45}(?:depois|restantes?|demais)|se aprova.{0,40}assin/.test(intent)){
    const pledged=/(?:consigo|posso|vou) assinar.{0,20}(?:hoje|mesmo dia)|assino (?:ainda )?hoje/.test(block);
    return caseCard('excecao',pledged?'Vou encaminhar essa condição para análise e te retorno quando houver uma decisão.':'Posso levar essa condição para análise. Se for aprovada, você consegue assinar o contrato ainda hoje?',
      'Confirme o compromisso de assinatura no mesmo dia e submeta exceção ou parcelas desiguais ao Comercial. A gestão decide e registra a aprovação.',[deal,calc,approval],
      ['Confira as condições da carteira e o compromisso antes de pedir exceção.'],pledged?{owner:'Comercial',event:'Decidir sobre as condições submetidas.'}:client('Informar se poderá assinar no dia de eventual aprovação.'),{match:/analis|se for aprovada/});
  }
  if(/desconto|quitar|quitacao|a vista/.test(intent)) {
    const units=s=>[...s.matchAll(/\b(?:imovel|unidade|apartamento|apto|casa|bloco)\s+(?:de numero |numero )?([a-z]\b|\d+[a-z]?)/g)].map(m=>m[1]);
    const sourceUnits=units(lastOut), requestedUnits=units(intent);
    const newSubject=/outr[oa] (?:unidade|imovel|apartamento|processo|negocio)|(?:mudar|trocar).{0,18}(?:unidade|imovel)/.test(intent) ||
      (requestedUnits.length>0 && !requestedUnits.every(u=>sourceUnits.includes(u)));
    const seenApproval=!newSubject && /(?:desconto|quitar|quitacao|a vista)/.test(lastOut)&&
      /\b(?:aprovad[oa]|autorizad[oa]|aprovou|autorizou)\b/.test(lastOut)&&
      !/nao |sem |em analise|para aprova|pendente|aguard|se for|caso seja|se aprova|negad|reprovad|reemiss|segunda via de boleto/.test(lastOut);
    const knownValue=/(?:r\$\s*\d|\d+\s*reais)/.test(intent);
    const knownDate=/\bdia\s+\d|\d{1,2}\/\d{1,2}|amanha|hoje/.test(intent);
    const fields=seenApproval?[fld('valor_aprovado','Valor aprovado','Aval vigente de Mayara ou João Pedro para quitação desta versão','money'),fld('data','Data aprovada','Mesmo aval comercial e mesma versão de quitação','date')]:
      knownValue&&knownDate?[fld('valor_pedido_pelo_cliente','Valor pedido','Declaração mais recente do cliente para quitação à vista','money'),fld('data_pedida','Data pedida','Data que o cliente solicitou no mesmo pedido','date')]:[];
    return caseCard('quitacao',seenApproval?'A condição para quitar em [data] fica em R$ [valor_aprovado]. Essa data funciona para você?':
      fields.length?'Se chegar a R$ [valor_pedido_pelo_cliente] para pagamento em [data_pedida], você prefere quitar à vista? Posso encaminhar esse pedido para análise.':
      'Posso verificar a possibilidade de desconto para quitação à vista e encaminhar o pedido para análise.',
      'Todo desconto à vista exige aval de Mayara ou João Pedro para o valor e data desta versão, mesmo com cálculo favorável. Somente a gestão move a etapa de aprovação realizada.',
      [deal,calc,approval],['Verifique a versão, o valor de quitação e o aval específico no HubSpot.'],{owner:'Comercial',event:'Confirmar decisão sobre a versão de quitação.'},{fields,match:/quitar|quitacao|desconto/});
  }
  const wantsPlan=neg || /por mes|mensais|vencimento|recebo dia/.test(intent) || (cap && /recebo|dia \d/.test(intent));
  if(wantsPlan){
    const rejected=/nao (?:cabe|consigo (?:pagar|aceitar))|muito (?:alta|cara)|acima do (?:meu )?(?:teto|limite)|reprovad|negad/.test(intent+' '+lastOut);
    const none=/nenhuma (?:opcao|condicao)|todas.{0,40}reprovad|nao (?:ha|tem|existe) (?:outra )?(?:opcao|condicao)/.test(intent+' '+lastOut);
    const compare=/compar|duas (?:opcoes|alternativas)|com e sem entrada/.test(intent);
    const dateChange=/mud(?:ar|ei)|alterar|trocar|outro vencimento|outra data/.test(intent)&&/data|vencimento|dia/.test(intent);
    const needsQuestion=!cap || !dateKnown;
    const withoutPlan=none || (needsQuestion&&!rejected&&!dateChange);
    const two=compare&&!rejected&&!none;
    const down=lines.flatMap(l=>[...l.matchAll(/sem entrada|(?:nao (?:posso|consigo) (?:dar|pagar)|nao tenho) (?:uma )?entrada|com entrada|(?:[\d,.]+\s*(?:reais )?de entrada)|entrada de\s*(?:r\$\s*)?[\d,.]+/g)].map(m=>m[0])).at(-1);
    const statedDown=down?.match(/[\d.,]+/)?.[0];
    const downAmount=statedDown===undefined?undefined:Number(statedDown.replaceAll('.','').replace(',','.'));
    const noDown=down && (/^(sem|nao)/.test(down)||downAmount===0);
    const positiveDown=down==='com entrada'||downAmount>0;
    const hasDown=!noDown||two;
    const mixed=two && /com e sem entrada|sem e com entrada|com entrada.{0,30}sem(?: entrada)?\b|sem entrada.{0,30}com(?: entrada)?\b/.test(intent);
    const zeroFirst=two&&(mixed||noDown),zeroSecond=two&&noDown&&!mixed;
    const minFirst=!zeroFirst&&positiveDown?0.01:undefined;
    const minSecond=!zeroSecond&&(mixed||positiveDown)?0.01:undefined;
    const fields=withoutPlan?[]:[...(hasDown?[fld('entrada',zeroFirst?'Entrada zero da primeira opção':minFirst?'Entrada positiva da primeira opção':'Entrada da primeira opção (inclusive zero)',calculator,'money',zeroFirst?0:undefined,minFirst)]:[]),...fieldSet('',cap),
      ...(two?[fld('entrada_2',zeroSecond?'Entrada zero da segunda opção':minSecond?'Entrada positiva da segunda opção':'Entrada da segunda opção (inclusive zero)',calculator,'money',zeroSecond?0:undefined,minSecond),...fieldSet('_2',cap)]:[])];
    const draft=none?'Você prefere rever a entrada ou pedir análise de outra condição?':
      withoutPlan?(!cap?'Qual valor mensal cabe no seu orçamento, considerando também a cota normal do condomínio?':'Em que dia você recebe? Assim consigo procurar um vencimento que fique depois dessa data.'):
      (zeroFirst?'Na opção sem entrada (R$ [entrada]), ':hasDown?'Com entrada de R$ [entrada], ':'Para a modalidade sem entrada, ')+'a opção fica em [parcelas] parcelas de R$ [valor_parcela], total de R$ [total], com a primeira em [primeiro_vencimento]. '+
        (two?(zeroSecond?'A outra, também sem entrada (R$ [entrada_2]), ':'A outra, com entrada de R$ [entrada_2], ')+'fica em [parcelas_2] parcelas de R$ [valor_parcela_2], total de R$ [total_2], com a primeira em [primeiro_vencimento_2]. ':'')+
        'A cota normal do condomínio continua à parte. '+(two?'Qual das duas funciona melhor para você?':'Essa condição funciona para você?');
    return caseCard(rejected?'parcela_alta':dateChange?'nova_data':'parcelamento',draft,
      fields.length?'Libere somente opção vigente da mesma versão, dentro do teto, alçada e prazo da carteira. O total inclui a entrada mais todas as parcelas. Recalcule após mudança de data. Exclua condições reprovadas. Confira a titularidade; “Proposta Enviada” somente após envio efetivo do débito e da proposta.':
      'Use o teto e a data já informados. Entrada é opcional. Registre eventual reprovação internamente.',
      withoutPlan?(none?[deal,calc]:[]):[deal,calc],withoutPlan?['Obtenha somente a premissa que falta ou combine uma alternativa viável.']:
        ['Localize o caso único e o titular.','Simule com as premissas mais recentes e confira cada valor no mesmo resultado.','Apresente a condição elegível e peça uma decisão.'],
      client(withoutPlan?'Esclarecer a próxima alternativa.':'Escolher uma condição elegível.'),{fields,match:!cap?/orcamento|mensal/:/dia|recebe|entrada/,
        checks:{[calc]:'Confira entrada opcional e teto mensal no histórico. Simule o primeiro vencimento por volta de quinze dias à frente, no dia 10, 20 ou 30 adequado após o recebimento. Valide carteira, data-base, total, parcelas e validade na mesma versão.'}});
  }
  if(file)return caseCard('arquivo','Recebi o arquivo. Vou conferir o conteúdo antes de te orientar.','O arquivo recebido ainda precisa ser aberto e vinculado ao pedido.',[receipt],['Confira o tipo, a legibilidade e o vínculo do arquivo antes de responder.'],closer('Identificar o conteúdo do arquivo e o próximo passo.'),{match:/arquivo|conteudo/});
  if(/debit|extrato|cobranca|competencia|meses|saldo/.test(intent))return caseCard('extrato','Vou conferir o extrato para te orientar sobre as cobranças que você mencionou.',
    'Confira o caso único e a planilha vigente antes de informar o débito. Um interessado pode consultar o débito identificado; negociar exige o proprietário na matrícula.',[deal],['Confira o extrato e as competências pedidas.'],closer('Explicar apenas as cobranças conferidas.'),{force:false,match:/extrato|meses|cobranca|competencia/});
  return caseCard('esclarecer','Qual ponto do seu atendimento você gostaria de conferir agora?',
    'Esclareça o pedido antes de sugerir uma consulta ou apresentar condições.',[],['Identifique a dúvida específica antes de avançar.'],client('Esclarecer o pedido.'),{force:false});
}
