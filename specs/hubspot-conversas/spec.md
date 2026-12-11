# Conversas recentes da Cross

A closer abre a mesa para retomar os até 100 atendimentos de WhatsApp mais recentes da operação Cross. Cada linha representa uma thread. Uma mensagem nova em uma conversa antiga pode levá-la ao topo da fila.

| Aceite | Comportamento |
|---|---|
| Origem | A API local lê a caixa e a conta de canal configuradas para a Solve. A credencial permanece no servidor. |
| Token no ambiente | Com apenas `SOLVE_HUBSPOT_TOKEN` no servidor, a tela permite testar, descobrir e salvar a caixa e a conta. O campo pode ficar vazio. No fluxo por ambiente, o armazenamento conserva uma referência vinculada à credencial usada na seleção. Rotacionar ou remover o token invalida essa seleção. A escolha manual continua disponível. |
| Fila | A aba inicial apresenta até 100 threads distintas e não arquivadas, abertas ou encerradas, pela data da última mensagem. O maior ID vem primeiro em caso de empate. A busca e os totais se aplicam à amostra exibida. |
| Histórico | A seleção mostra o histórico do atendimento, em ordem cronológica, com autor, horário e comentários internos disponíveis. A closer pode carregar mensagens anteriores. Os detalhes do atendimento usam somente dados da fonte. |
| Atualização | Atualizar preserva a seleção se ela continuar entre os resultados. Uma falha de leitura aparece na interface. A demonstração continua disponível explicitamente em `?demo=1`. |

O servidor expõe duas leituras da mesma origem. `GET /api/hubspot/threads` devolve a fila e o instante da atualização. `GET /api/hubspot/threads/:id/messages` devolve uma página do histórico e o cursor para a próxima requisição. A mesa usa texto simples ao renderizar conteúdo de clientes.

O aceite com dados reais compara a fila ao mesmo canal no HubSpot, observando identificadores e horários durante a mesma janela de leitura. As verificações automatizadas usam cenários fictícios para reproduzir paginação, filtragem e falhas.
