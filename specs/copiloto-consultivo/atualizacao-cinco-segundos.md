# Mensagens recentes e orientação válida

Correção solicitada em 11/12/2026: `invalid_turn` impede a orientação e novas mensagens não chegam à mesa com rapidez.

- REC1: normalizar entradas sem texto ou com texto em branco, inclusive anexos, sem inventar seu conteúdo. A mensagem recebida deve continuar apta a uma orientação de conferência. Preservar ID, autoria e ordem.
- REC2: a conversa aberta e visível consulta o HubSpot a cada cinco segundos, além do SSE existente. Consultas de atualização usam `fresh=1` e não devolvem um espelho antigo. Não sobrepor consultas; pausar quando a aba/conversa não está visível, cancelar na troca e retomar ao voltar.
- REC3: manter a fila nas conversas mais recentes, com atualização periódica governada e limitada; preservar paginação, pesquisa, filtros, seleção e o histórico já carregado. Evitar varrer todo o portal ou todas as prévias a cada intervalo.
- REC4: o contexto do copiloto acompanha a mesma revisão da conversa; dado novo, alterado ou removido invalida contexto em cache. O retorno recente gera uma orientação para o bloco completo. Estado transitório é acompanhado automaticamente; falhas de acesso permanecem explícitas.
- REC5: testes para texto em branco, anexo, polling com rede lenta, retorno da aba, troca de conversa, mensagem nova, mudança de bloco e cache antigo. Validar produção com leitura e recomendações, sem disparar mensagem nem alterar CRM.

O polling de cinco segundos cobre a aplicação em uso. Webhook imediato depende do segredo de assinatura do aplicativo HubSpot, ainda não fornecido. O espelho e o arquivo de conversas no Supabase continuam sendo mantidos pelo sincronizador existente.
