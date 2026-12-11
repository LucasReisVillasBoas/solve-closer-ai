# Geração automática do bloco ativo

Solicitado em 11/12/2026: o caso de contestação de cobranças seguido por cobranças de retorno e urgência ficou sem orientação, separado por um lembrete automático enviado pelo número do WhatsApp.

- AUT1: na conversa aberta e visível, o último bloco do cliente consulta a orientação salva e, se não houver, gera automaticamente após a estabilização das mensagens. A origem espelho não significa que exista um worker de geração. Não depender de serviço pago ou clique em Solicitar orientação.
- AUT2: lembretes automáticos da Solve não encerram o bloco. Reconhecer identidade de bot e o lembrete operacional padronizado enviado pelo número do canal. Mensagem humana de closer continua encerrando o bloco. Aplicar a mesma classificação no frontend, prefixo ao vivo e espelho.
- AUT3: contestação anterior mais “?”, “Olá” e “Estou com urgência” mantém o assunto da cobrança. Sugerir conferir negócio, acordo, parcelas e competências antes de explicar; não afirmar dívida, crédito ou quitação a partir do relato.
- AUT4: agrupar uma única orientação para a sequência; cancelar geração visual obsoleta ao mudar de conversa/bloco e reutilizar a recomendação idempotente. Uma geração concorrente aparece como HTTP 202 e é acompanhada automaticamente.
- AUT5: testes com lembrete pelo telefone, bot identificado, resposta humana, várias mensagens e nova entrada, sem orientação prévia no espelho e consulta concorrente. Validar a orientação salva no caso real, sem enviar mensagem ou alterar CRM.

A geração automática desta entrega acontece para a conversa visível. Conversas não abertas continuam sem geração automática por serviço dedicado no plano gratuito.
