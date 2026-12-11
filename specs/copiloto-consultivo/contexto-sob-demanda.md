# Recuperação do contexto do copiloto

Correção solicitada em 11/12/2026. Uma conversa já visível pode estar ausente ou atrasada no espelho Supabase. Esse estado não deve terminar em erro `turn_incomplete` nem exigir paginação manual.

- CTX1: tentar o espelho e, se não houver turno verificável, obter diretamente do HubSpot o prefixo autorizado e o bloco completo da entrada. Não usar respostas futuras nem notas privadas no modelo. Nunca divulgar dados de outra caixa, conexão ou versão.
- CTX2: registrar a referência da conversa no Supabase, conservando histórico existente, exclusões e bloqueios. Sugestões e avaliações continuam no armazenamento compartilhado; não usar disco local.
- CTX3: compartilhar recuperações simultâneas, limitar chamadas e duração, detectar cursor repetido e revalidar contexto antes de salvar. Falta de anexo não deve bloquear texto íntegro. Não inventar conteúdo ausente.
- CTX4: enquanto o contexto está sendo obtido, responder HTTP 202 com estado explícito e repetição automática na interface. Preservar cancelamento ao trocar de conversa; não disparar múltiplas gerações nem esconder falhas de permissão ou autenticação.
- CTX5: demonstrar regressão para espelho ausente, texto com anexo indisponível, paginação, pedido substituído, mudança de permissão/conexão, concorrência e retomada. Validar a conversa reportada sem gravar mensagens ou alterar o CRM.

A supervisão comercial das sugestões continua necessária. Não há garantia de disponibilidade permanente de terceiros; falhas reais devem continuar explícitas e seguras.
