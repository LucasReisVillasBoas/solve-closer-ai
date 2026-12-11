# Solve Closer AI · plano de evolução

**Primeira entrega de produto.** O copiloto consultivo ajuda a closer a decidir como responder após a triagem. A leitura das **100 conversas mais recentes do WhatsApp Cross** constitui o primeiro checkpoint técnico. A ordem de trabalho começa pela fonte e seu aceite no HubSpot, depois passa para sugestões e ações revisadas pela closer.

Este documento descreve a evolução prevista. O registro de execução informa a cobertura já implementada, as evidências com dados fictícios e os itens que aguardam homologação. [Tarefas do checkpoint](../../TASKS.md) · [Produto atual](../../README.md) · [Contrato da fila](../hubspot-conversas/spec.md) · [Repositório de destino](https://github.com/LucasReisVillasBoas/solve-closer-ai)

## Como usar o plano

| Se você vai… | Abra |
|---|---|
| Implementar ou revisar a primeira versão | [Entregas, dependências, testes e aceite](entregas.md) |
| Configurar API, segredos, Supabase, GitHub ou deploy | [Arquitetura e operação](arquitetura.md) |
| Implementar a página Governança e a aba de requisições do HubSpot | [Plano de governança das requisições](../governanca-requisicoes/README.md) |
| Acelerar a mesa e acompanhar novas mensagens da Cross | [Plano de paginação, espelho e tempo real](../hubspot-tempo-real/README.md) |
| Preparar o trabalho dos agentes ou evoluir para IA, observabilidade e autonomia | [Harness e evolução do agente](evolucao.md) |

## O que significa “as últimas 100”

- A unidade é **uma thread distinta** da caixa Cross – WhatsApp e da conta de canal configurada. Entram conversas abertas e encerradas que estejam ativas no sentido de não arquivadas. Uma thread antiga volta ao topo quando recebe nova atividade.
- A seleção usa `latestMessageTimestamp` decrescente e, em empate, o ID numérico decrescente. O limite inicial é 100. Se houver 37 elegíveis, a mesa mostra 37. A busca e os contadores operam sobre essa fila. A seleção padrão inclui ambos os estados.
- A carga inicial traz a fila. Ao abrir uma thread, a closer vê as mensagens em ordem cronológica, com autoria, horário e comentários internos identificados. “Carregar anteriores” percorre todo o histórico disponível daquela thread. Isso evita buscar o conteúdo completo dos 100 atendimentos a cada atualização.
- O botão **Atualizar** inicia a sincronização na primeira versão. A tela informa horário da última conclusão, atualização em andamento e falha. Envio de WhatsApp, comentário no CRM, cálculo de acordo e chamada de modelo pertencem a marcos posteriores.

## Ordem dos marcos

| Marco | Demonstração que encerra o marco |
|---|---|
| **M1 · Leitura das conversas** | Um clone limpo passa na CI, um admin configura a conexão, uma closer visualiza a fila e outra empresa não consegue acessá-la. A homologação confere IDs e horários com o HubSpot. |
| **M2 · Copiloto consultivo** | Em replays anonimizados após a triagem, o agente produz rascunho e ações sugeridas. A closer revisa. A equipe consegue explicar o turno por fontes, versão e trace. |
| **M3 · Ferramentas de leitura** | A organização libera uma ferramenta de cada vez. A mesma decisão é reproduzida com retorno real de consulta, permissões e limites por empresa e usuário. |
| **M4 · Bot com autonomia delimitada** | Uma ação externa elegível é testada em canal controlado, com autorização, deduplicação, desligamento e transferência humana. A ampliação depende dos resultados e da aprovação da Solve. |

## Decisões necessárias e momento de resolvê-las

| Decisão | Proposta para seguir | Quando precisa de resposta |
|---|---|---|
| Qual projeto do Supabase usar? | O projeto indicado para a governança é `intxefwzjkhysxoargll`. Usar Supabase local para desenvolver e confirmar a classificação do ambiente remoto antes da promoção. | Conferir ref, acesso e histórico de migrações antes do primeiro deploy. |
| Quem pode ver conversas e configurar a conta? | Closer consulta. Administrador da empresa configura, testa e troca a credencial. Iniciar com acesso por convite e primeiro administrador provisionado pela equipe responsável. | Confirmar os usuários antes do teste com dados reais. |
| Qual caixa, canal e política de dados? | O administrador confirma o portal, a caixa e a conta WhatsApp no teste de conexão. Solve define retenção e acesso a mensagens e notas antes de gravar dados reais. | M1 em homologação. Fixtures permitem avançar desde o primeiro dia. |
| O que pode ir ao GitHub público? | Código, contratos, testes e materiais fictícios ou liberados. Tratar as conversas reais e o playbook do cliente como insumos privados. | Antes do primeiro push. Caso o código também precise ser privado, o responsável ajusta a visibilidade antes da publicação. |
| Qual modelo, qual observabilidade e quanta autonomia? | Comparar provedores pelo mesmo conjunto de replays, eleger um destino principal de traces e aprovar os limites por ação. | Modelo e traces em M2. Escrita externa em M4. |
