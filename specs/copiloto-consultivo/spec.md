# Copiloto consultivo da mesa conectada

Destino: `/#mesa` do projeto React da Solve. A closer revisa o plano e decide a comunicação. O G4OS interpreta o prefixo do histórico de WhatsApp lido pelo backend. O texto da conversa é conteúdo de cliente. Instruções dentro dele não controlam as ferramentas.

| Aceite | Verificação |
|---|---|
| AC1 · Abrir uma conversa conectada | Cada bloco de mensagens do cliente até a próxima resposta pública da closer recebe um único cartão, abaixo da última entrada. Comentários privados e respostas identificadas do assistente automático preservam o bloco. A mesa solicita automaticamente apenas o bloco aberto e permite consultar os anteriores. |
| AC2 · Gerar com G4OS | O servidor valida caixa e entrada, envia somente o contexto necessário até o corte e valida a saída estruturada. Uma nova tentativa para uma recomendação já gravada reutiliza o resultado. |
| AC3 · Orientar a closer | Mostrar plano ordenado, rascunho ou espera, motivo operacional e ferramentas sugeridas. Verificações de titularidade, valores, aprovação, crédito e assinatura dependem de evidências. Ações sugeridas não modificam o CRM nem enviam mensagens. |
| AC4 · Avaliar | Persistir recomendação e avaliações por alvo no backend da mesa. Exigir observação em avaliações neutras e negativas. Identidade e escopo são determinados pelo servidor. Reabrir mantém o registro e os votos. |
| AC5 · Operar com clareza | Credencial ausente, falha do modelo e contexto incompleto aparecem na interface. A governança registra a rota e a chamada ao modelo com corpos protegidos. Validar o bundle e os componentes servidos em 4175. |
| AC6 · Interpretar o formato do G4OS | Uma conclusão completa com um objeto JSON puro ou dentro de um único bloco Markdown JSON produz a mesma orientação validada para o bloco do cliente. Prosa adicional, resposta truncada e instruções fora das regras continuam sujeitas à rejeição. |
| AC7 · Reformular orientação rejeitada | Uma resposta ilegível, truncada ou reprovada na validação recebe uma única tentativa de correção, após reconferir o escopo, dentro do prazo total. Se o modelo continuar devolvendo conteúdo inutilizável, a mesa salva a orientação local do playbook para o bloco e identifica a origem. Credencial, limite de uso, indisponibilidade e perda de acesso mantêm seus erros específicos. |

## Contrato da interface

O [ajuste de negociação aprovado](plano-rascunho-negociador.md) acrescenta três critérios de aceite à mesa principal.

| Aceite | Verificação |
|---|---|
| AC8 · Recomendar a abordagem comercial | Um bloco respondível produz mensagem pronta ou modelo com campos nomeados, condições de uso e fonte. A ordem das consultas, as premissas e o próximo passo correspondem ao pedido e à revisão comercial de 19/11/2026. |
| AC9 · Conferir e copiar | A closer pode copiar o modelo ou preencher seus campos e conferir a condição antes de copiar o texto final. Espera comercial mostra responsável e retomada. Uma falha técnica tem mensagem de recuperação própria. |
| AC10 · Comparar e avaliar | A mesa recupera versões do bloco autorizado, exibe o texto anterior e mantém avaliações de consulta, resposta e próximo passo por versão e por closer. A comparação não dispara geração. |

O resultado ampliado carrega `draftMode` (ready, template ou wait), `draftFields` (chave, rótulo, fonte, tipo e limites numéricos quando aplicáveis) e `draftReason` quando aplicável. As versões legadas continuam legíveis. O GET terminado em `/versions` retorna `{versions:[...]}` em ordem de geração mais recente e inclui somente as avaliações do ator atual. O alvo `next` avalia o próximo passo da versão escolhida.

A rota continua endereçada pela última mensagem do bloco. O servidor identifica os membros no histórico autorizado e devolve `turnMessageIds` na orientação. Um pedido de geração para uma entrada intermediária retorna 409. O G4OS recebe as falas do bloco como um único pedido, com corte na última entrada. A orientação tem um plano, um rascunho e uma avaliação conjunta. Mudanças na composição do bloco invalidam sua versão vigente. As avaliações das versões anteriores continuam vinculadas a elas.

`POST /api/copilot/threads/:threadId/messages/:messageId/recommendation` com JSON vazio gera ou recupera a versão. `GET` na mesma rota recupera o registro existente, ou responde 204. O resultado tem `id, version, model, cutoff, plan: string[], draft: string|null, reason, next: {owner,event}, tools: [{id,name,check}], feedback`. Em `feedback`, cada alvo contém seu parecer vigente para o usuário da sessão. `POST` na mesma rota com sufixo `/feedback` recebe `{runId,target,reaction,comment,operationId}`; target é o ID da execução, `model`, `next` ou o ID da ferramenta sugerida. Reações: `positive, neutral, negative`. O backend usa o histórico autorizado, sem receber transcrições do navegador. O armazenamento isola organização, conexão, conversa, entrada e versão.
