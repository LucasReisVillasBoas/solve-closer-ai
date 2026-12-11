# Solve Cross · tarefas do copiloto consultivo

## Login e administração de pessoas · 11/12/2026

- Novo login responsivo com identidade Solve, formulário separado da navegação, mostrar/ocultar senha e estados de acesso.
- Administração → Pessoas restrita ao administrador, com cadastro de closer/supervisor, convite por link, definição da própria senha, reemissão para pendentes e bloqueio/reativação. Administradores não podem ser bloqueados ou promovidos nessa tela.
- Reutiliza Supabase Auth e permissões administrativas atuais. Sem banco paralelo, SMTP ou envio automático de convites. Senhas e links ficam protegidos na governança; acesso pendente ou bloqueado é recusado pelo servidor.
- Validação e publicação em andamento. Testes locais de backend: 234 passaram, zero falhas e um teste dependente do ambiente não executado. TypeScript, ESLint e build passaram.

[Contrato](specs/login-usuarios/entrega.md) · [Operação](specs/login-usuarios/operacao.md) · [Plano integral](specs/login-usuarios/PLANO_LOGIN_ADMIN_MASTER.md)

## Atualização recente e entradas sem texto · 11/12/2026

- Reproduzido o `invalid_turn` com entrada recebida contendo anexo e texto vazio/espaços. A normalização agora identifica mensagem com anexo ou sem texto, preservando o conteúdo bruto e orientando conferência sem inventar o que há no arquivo.
- A conversa visível e a fila consultam a origem com `fresh=1` a cada cinco segundos, além do SSE. Consultas não se sobrepõem; pausar a aba ou sair da conversa cancela o trabalho e o retorno refaz a leitura.
- O contexto interativo do copiloto é conferido no HubSpot, e o hash da cabeça recente invalida o cache quando há mudança. A política `consultivo-v7-recente-5s-2026-12-11` conserva versões anteriores. Uma consulta sem mudança não dispara nova inferência.
- As correções de revisão preservam catálogo inicial completo, seleção, rolagem, filtros e paginação mesmo após expiração de cursor. Fila atualiza por janela de atividade após conferir a cobertura inicial, sem varrer prévias desnecessariamente.
- Regressões de anexo vazio, espelho antigo, chegada sem SSE, rede lenta, ocultação/retorno e paginação após 325 segundos passaram nos testes locais e na revisão independente.
- Publicada a revisão `895e19ebd84828893a456afdd9a21530eefa3bf2` pelo [workflow 48863869159](https://github.com/LucasReisVillasBoas/solve-closer-ai/actions/runs/48863869159), concluído com sucesso. Passaram 224 testes de backend e 45 de navegador, sem falhas; um teste dependente do ambiente ficou sem execução. O healthcheck confirmou o SHA e estado pronto.
- Conferência real em Chromium na versão publicada: conversa ativa entre as mais recentes, com duas entradas e anexo sem texto, gerou a orientação sem clicar em solicitar. Houve um POST para a conversa selecionada, zero POSTs para outras conversas, e a leitura seguinte recuperou o mesmo ID salvo. A política v7 sugeriu revisar o anexo. Sete consultas de cabeça vieram do HubSpot; após a geração, os intervalos medidos foram de aproximadamente cinco segundos. Nenhuma mensagem enviada e nenhuma alteração no CRM.

[Contrato e aceites](specs/copiloto-consultivo/atualizacao-cinco-segundos.md)

## Geração automática do bloco ativo · 11/12/2026

- Reproduzidas duas causas no caso informado: o lembrete pelo número do WhatsApp era classificado como resposta humana, dividindo o pedido; e a interface de espelho aguardava um worker ausente, em vez de gerar a orientação ao receber HTTP 204.
- A conversa aberta e visível gera o bloco ativo automaticamente após estabilizar as entradas. Consulta primeiro a versão salva e reutiliza a geração idempotente. Histórico e conversas não abertas ficam sem geração automática.
- A classificação compartilhada reconhece o lembrete operacional pelo número do canal, além da identidade de bot. Frontend, prefixo, leitura ao vivo e espelho usam a mesma regra. A resposta humana continua encerrando o bloco.
- A contestação de cobranças e a urgência têm prioridade sobre os dados antigos da triagem. A orientação pede conferir negócio, competências, parcelas e acordo se existir, sem assumir dívida nem crédito. Uma geração concorrente retorna HTTP 202 e a mesa acompanha o andamento.
- Política `consultivo-v6-bloco-ativo-2026-12-11`; versões e avaliações existentes permanecem preservadas. Regressões de agrupamento e de geração no espelho ficaram vermelhas antes da correção e passaram depois.
- Publicada a revisão `31ed90fa14e2edabda339736082bc6d33f82e52b` pelo [workflow 48806627142](https://github.com/LucasReisVillasBoas/solve-closer-ai/actions/runs/48806627142), concluído com sucesso. Passaram 213 testes de backend e 40 de navegador; um teste de backend dependente do ambiente ficou sem execução, sem falhas. A recuperação do deploy reconhece somente o par revisado de versão/nome da migração adjacente já aplicada, sem executar seu SQL.
- Validação real em Chromium, na aplicação publicada: fila móvel → busca do caso → abrir conversa, sem clicar em solicitar orientação. A mesa fez um único POST automático e reuniu 14 entradas no mesmo bloco, incluindo a urgência informada. A resposta tratou de urgência e cobranças, sugeriu consultar o negócio e revisar o anexo, e o GET seguinte recuperou o mesmo ID salvo no Supabase. Zero POSTs para recomendações de outras conversas, zero envios de WhatsApp e zero alterações no CRM.

[Contrato e aceites](specs/copiloto-consultivo/geracao-automatica-do-bloco.md)

## Continuidade do atendimento · 11/12/2026

- Reproduzida a falha proposta anterior → duas saudações → resposta genérica. O histórico chegava ao modelo, mas a regra de saudação e sua contingência ignoravam o assunto anterior.
- A retomada usa o marco humano mais recente e mantém um follow-up da proposta, pedindo escolha ou ajuste. Análise, assinatura, pagamento e encerramento prevalecem quando mais recentes. Saudação não marca aceite.
- A janela de contexto preserva o último marco humano mesmo depois de muitas mensagens breves. Notas, mensagens futuras e nudges automáticos não substituem esse marco. Cifras históricas não são reapresentadas como vigentes.
- Política `consultivo-v5-continuidade-2026-12-11`: as versões e os votos antigos são preservados; a nova geração usa a orientação contextual também quando o modelo exige contingência.
- Regressão vermelha antes da correção e seis testes novos passaram, incluindo prioridade de etapa, primeira conversa, assunto novo e contingência. A consulta de versões retornou HTTP 202 → 200 com lista válida em produção; não foi confirmada falha no backend atual. A hipótese de cliente antigo aberto permanece apenas uma hipótese.
- Publicada a revisão `4d6a070809ef872dd16f0c0edf201e49cd1fe5a4` pelo [workflow 48793924772](https://github.com/LucasReisVillasBoas/solve-closer-ai/actions/runs/48793924772), concluído com sucesso. Passaram 204 testes de backend e 40 de navegador, com zero falhas e um teste de backend não executado por depender do ambiente.
- Na conversa real do exemplo, o G4OS gerou a orientação para as duas entradas com follow-up contextual, sem saudação genérica nem cifras históricas. Sugeriu consultar o negócio e preparar o acompanhamento. O GET recuperou o mesmo ID salvo; a comparação retornou duas versões e conservou a política anterior. O healthcheck confirmou o SHA publicado. Não houve envio nem mudança no CRM.

[Contrato](specs/copiloto-consultivo/continuidade-do-atendimento.md)

## Contexto do copiloto sob demanda · 11/12/2026

- Reproduzido HTTP 409 `turn_incomplete` na conversa informada. A thread estava na fila de sincronização, sem cópia no espelho.
- O backend passa a recuperar o prefixo autorizado diretamente do HubSpot quando o espelho não contém um turno íntegro. A referência da conversa e a orientação continuam no Supabase; não há envio ou alteração do CRM.
- A mesa acompanha HTTP 202 automaticamente e mostra “Preparando contexto da conversa…”. Trocar de conversa cancela a espera. Falhas reais de acesso continuam explícitas.
- A recuperação compartilha chamadas, confere caixa e versão, pagina até o início do bloco e revalida todas as páginas e textos originais utilizados. Anexo indisponível não bloqueia texto íntegro. Contexto ausente não é inventado.
- Testes: regressão HTTP vermelha antes da correção. Na suíte remota passaram 197 testes de backend e 40 de navegador, com zero falhas; um teste de backend dependente do ambiente ficou marcado como não executado. SQL em PGlite e PostgreSQL 17 descartável passaram, incluindo isolamento e exclusão por privacidade.
- Publicada a revisão `ea7c60cf1ad90ca451bc5775258f5479e5c53b26` pelo [workflow 48789677426](https://github.com/LucasReisVillasBoas/solve-closer-ai/actions/runs/48789677426), concluído com sucesso. O healthcheck confirmou o mesmo SHA. Na entrada real informada, o fluxo retornou `202 → 204 → 200 → 200`: recuperou o contexto, gerou um rascunho com G4OS e recuperou do Supabase exatamente o mesmo ID. O prefixo estava completo. Não houve envio ou alteração do CRM.

[Contrato e aceites](specs/copiloto-consultivo/contexto-sob-demanda.md)

## Workflow de publicação no Render gratuito · 11/12/2026

| Entrega | Estado observado |
|---|---|
| Servidor hospedável | Implementado servidor Node próprio para o build e a API, origem HTTPS explícita, login Supabase e healthcheck com SHA. Dockerfile web preparado. |
| Base exclusiva | O modo `SOLVE_STORAGE=supabase` exige o Supabase para configuração, espelho, sugestões, votos e governança. Recusa fallback persistente local e informa o estado do buffer transitório de auditoria. |
| Desenvolvimento | Comandos `supabase:local`, `dev`, `sync:local` e `check:local` preparados. A base local é `127.0.0.1:54321` e tem autorização exclusiva no modo development. O teste com a pilha real aguarda Docker Engine ligado. |
| Promoção | Push para `main` chama testes de produto e banco antes de aplicar migrações, configurar funções e publicar o SHA testado. Serviço Render gratuito, autodeploy paralelo desligado e captura periódica pelo Supabase. |
| Secrets | Os quinze secrets de publicação foram cadastrados pela API GitHub com criptografia de chave pública. A permissão Secrets do token foi corrigida e o token administrativo Supabase recebeu HTTP 200. A configuração utiliza as credenciais cifradas já fornecidas. |
| Validação | Passaram 184 testes automatizados de backend e deploy simulado, 35 de navegador, TypeScript, ESLint, build e validação do kit. A migração de cadastro foi exercitada em PostgreSQL em memória. A revisão independente e as lacunas de integração estão documentadas. |
| Ativação | Publicada em https://solve-cross-mesa.onrender.com em 11/12/2026, revisão `e03d2680b0f1786087d95368e802b70da15ef977`. O PR #1 foi aprovado e integrado. O workflow [48740572011](https://github.com/LucasReisVillasBoas/solve-closer-ai/actions/runs/48740572011) passou em produto, banco e publicação. Conferência real: healthcheck com o mesmo SHA, login administrativo, configuração Supabase, fila com total 100 e primeira página de 10 conversas, histórico com 15 mensagens e encerramento da sessão retornaram HTTP 200. |
| Sincronização e limites | Agendamento Supabase ativo a cada cinco minutos; o workflow processou 139 trabalhos. A carga inicial continua em segundo plano, e leituras podem recorrer ao HubSpot enquanto o espelho fica completo. O webhook imediato ainda depende do segredo de assinatura. O serviço Render é gratuito e pode suspender por inatividade; sugestões são geradas sob demanda. |
| Recuperação validada | O cliente Render aceita respostas HTTP bem-sucedidas sem corpo. O pipeline reconhece registros `v2_test_*` já aplicados no banco compartilhado por referências transitórias de histórico, sem executar SQL externo nem reparar versões. Dez testes direcionados e revisão independente passaram. |

[Operação e configuração](docs/publicacao.md) · [Workflow de produção](.github/workflows/producao.yml) · [Revisão independente](specs/revisao-deploy.md)

## Rascunho de negociação na mesa principal · 11/12/2026

| Entrega | Verificação |
|---|---|
| Versão disponível | A [mesa local das closers](http://127.0.0.1:4175/#mesa) serviu a interface e o JavaScript com HTTP 200 e o identificador `copilot-negociador-v1`. A conexão HubSpot estava configurada e o armazenamento de recomendações desta estação usa SQLite. |
| Plano de ação por bloco | A política `consultivo-v4-cross-2026-11-19` usa o playbook de novembro. O cartão mostra a ordem das consultas, os dados a conferir, o rascunho ou o motivo da espera e o próximo responsável. Mantém as versões e as avaliações anteriores. [Plano aprovado](specs/copiloto-consultivo/plano-rascunho-negociador.md) |
| Conferência da proposta | A closer preenche os campos da condição vigente, confere o teto, a entrada, as parcelas, o total e o vencimento. Pode excluir uma opção reprovada antes da cópia. O envio pelo WhatsApp continua a cargo da closer. |
| Reavaliação do histórico | Seis blocos de atendimento antes sem texto, reunindo 40 entradas de clientes, foram reproduzidos localmente com o provedor controlado. Cinco receberam resposta específica e um indicou aguardar o retorno do contato. Na matriz de 19 cenários fictícios, passaram as 38 execuções. [Validação e reprodução](specs/copiloto-consultivo/validacao-negociador.md) |
| G4OS real | Três pedidos fictícios pela rota da recomendação retornaram HTTP 200. Para o parcelamento e a segunda via, a validação usou o modelo de texto local do playbook. Na dúvida sobre o extrato, preservou o texto do G4OS. Em cada ensaio o GET recuperou o mesmo ID e a consulta de versões gerou zero chamadas extras ao G4OS. Os ensaios usaram armazenamento em memória. |
| Engenharia | Passaram 160 testes de backend, contratos e regras, 35 testes de navegador, TypeScript, ESLint, build e verificação do pacote. O teste em PostgreSQL em memória exercitou escopo, migração de revisões e votos. [Revisão independente por critério](specs/copiloto-consultivo/revisao-negociador.md) |
| Aceite comercial | Aguardando avaliações das closers na nova versão. A avaliação distingue sugestão usada como está, usada após editar a redação e descartada. A consulta e o próximo passo podem ser avaliados separadamente. |

## Mesa em tempo quase real · 11/12/2026

| Entrega | Estado verificável |
|---|---|
| Fila e histórico progressivos | Na release anterior `copilot-live-v1`, a leitura real da Cross confirmou 100 conversas na fila, dois lotes distintos de 10, 440 ms na primeira consulta e duas páginas de 15 mensagens da conversa selecionada. A interface completa 20 e preserva a rolagem. O tempo corresponde a uma medição individual. |
| Webhook, arquivo e atualização das telas | Implementados receptor assinado, reconciliação, histórico de versões, Storage privado, expurgo por privacidade e atualização por Realtime privado + SSE. Retenção sem prazo automático para mensagens, comentários e anexos disponíveis na origem. A mesa mostra as lacunas que a coleta encontra. [Operação](specs/hubspot-tempo-real/operacao.md) |
| Sugestão por bloco | O serviço aguarda dois segundos, reúne o pedido até a última entrada e grava a orientação e os votos por versão. Encerramento, perda de acesso ou nova entrada invalidam a reserva anterior. A geração depende do contexto conferido. [Serviço e identidade](specs/hubspot-tempo-real/servico-copiloto.md) |
| Verificação local | Passaram 130 testes de backend, contratos e integração e 28 de navegador. Dois roteiros adicionais em PostgreSQL 17.5 validaram o espelho e o copiloto compartilhado. A versão publicada na estação exibiu 20 conversas reais na primeira página. [Revisão por aceite](specs/hubspot-tempo-real/revisao.md) |
| Ativação hospedada | Pendente. A RPC `solve_mesa_mirror_v1` retornou HTTP 404 / `PGRST202` no projeto `intxefwzjkhysxoargll`. A chave de dados está disponível. O conector administrativo recusou acesso ao projeto e a estação não dispõe dos secrets de implantação e assinatura do app. A leitura direta segue ativa. A cópia real, o cotejo das 100, as metas p95 e o aceite da closer ficam para a homologação. |

## Checkpoint anterior do copiloto G4OS na mesa principal

| Entrega | Estado e evidência |
|---|---|
| Cartão por bloco de mensagens | Cada sequência do cliente recebe uma orientação conjunta abaixo da última fala. Uma resposta pública da closer encerra o bloco. A mesa reconhece intervenções automáticas e notas privadas entre as entradas. O cartão mostra plano, rascunho, próxima ação, ferramentas sugeridas e avaliação. [Abrir a mesa](http://127.0.0.1:4175/#mesa) |
| Integração e registro | O servidor usa a chave da mesa, o prefixo público disponível até a entrada e o transporte auditado. O SQLite da estação mantém versões e revisões por alvo. O histórico bruto e as credenciais ficam fora do registro de recomendações. [Contrato e aceites](specs/copiloto-consultivo/spec.md) |
| Revisão técnica | Passaram 100 testes de backend, integração e regras e 26 de jornada e interface. A regressão cobre o JSON em bloco Markdown, reformulação limitada a uma chamada adicional, proteção do contexto durante a geração e preservação de ID e votos. [Testes do modelo](tests/copilot-model.test.mjs) · [Testes da API](tests/copilot-api.test.mjs) · [Testes da mesa](tests/copilot-ui.test.mjs) |
| Instância da operação | A porta 4175 serve `copilot-turnos-v2.1` e o HubSpot segue configurado. O G4OS aceitou a chave do servidor. Um ensaio pela rota de recomendação, com histórico fictício de três entradas e G4OS real, devolveu HTTP 200 e plano com cinco passos. O GET seguinte recuperou o mesmo ID. Nesse ensaio a orientação ficou sem rascunho público. A avaliação pela closer permanece pendente. |

**A mesa lê a caixa Cross – WhatsApp e rastreia suas chamadas.** A validação técnica carregou as 100 conversas mais recentes da conta confirmada pela thread de referência. O histórico de uma conversa retornou 30 mensagens na primeira página e 30 na anterior. O aceite operacional da closer e a gravação central no projeto Supabase de produção estão pendentes.

**Para validar nesta estação**, abra [Configurações → HubSpot](http://127.0.0.1:4175/#configuracoes/hubspot). O iniciador selecionou 4175 porque a porta 4174 estava ocupada por uma versão anterior. Para reabrir após reiniciar o Windows, use [abrir-mesa.cmd](abrir-mesa.cmd).

## Governança de requisições

| Entrega | Implementação e evidência |
|---|---|
| 01 · Testar conexão | Uma entrada na API gerou três GETs com HTTP 200 ao HubSpot real. No simulador, o detalhe do 403 expôs a categoria permitida. SQLite preservou os mesmos IDs após reinício. A migração e os testes de persistência passaram em PostgreSQL 17.5 isolado. |
| 02 · Fila e histórico | A jornada com o token de ambiente registrou 114 chamadas ao HubSpot, zero falhas e zero respostas 429. Inclui uma consulta da conversa de referência, a descoberta do teste e da seleção, a fila com 100 prévias e as duas páginas de histórico. Simuladores cobrem cache, transferência de caixa durante uma gravação, 429, timeout e trabalho compartilhado. |
| 03 · Painel e aba | A página e a aba HubSpot consultam o mesmo backend. Ambas têm filtros, indicadores, paginação e detalhe por ID. No histórico real, abrir detalhe e trace gerou zero chamadas extras ao HubSpot. [Governança](http://127.0.0.1:4175/#governanca) · [Aba HubSpot](http://127.0.0.1:4175/#configuracoes/hubspot/requisicoes) |
| 04 · Permissões e privacidade | Testes HTTP e SQL verificaram duas organizações, dois ambientes e os papéis de consulta e administrador. Os detalhes guardam contagens e estados de corpo. Tokens, textos das mensagens e notas ficam protegidos. A interface desta estação usa o operador local. |
| 05 · Recuperação e retenção | Fila SQLite durável por escopo, limite configurável, reenvio por ID/revisão, expiração e resultado indeterminado após queda. Testadas interrupção, restauração, confirmação perdida, reinício e retenção zero de detalhes. |
| 06 · Produção | A URL e a chave do servidor chegaram ao projeto `intxefwzjkhysxoargll`. A consulta retornou HTTP 404 / `PGRST202` para a RPC da governança. Workflow, migrações e testes SQL estão publicados na `main`. A operação de promoção no navegador foi interrompida antes do disparo. A mesa conserva o lote real no SQLite do ambiente `homologacao` e tenta entregá-lo automaticamente. [Workflow de produção](https://github.com/LucasReisVillasBoas/solve-closer-ai/actions/workflows/supabase.yml) |

O ensaio ponta a ponta do primeiro aceite usou a composição real do servidor com as RPCs da migração em PostgreSQL 17.5 e um HubSpot de teste. Uma segunda instância, com SQLite vazia, recuperou do PostgreSQL os mesmos seis IDs das saídas dos dois testes de conexão (sucesso e 403). A inspeção gerou zero consultas adicionais ao HubSpot. [Ensaio reproduzível](supabase/tests/validar-fluxo-governanca.mjs)

O servidor usa o token de `.env.local` para a conexão selecionada. A configuração da estação vincula o diário a UUIDs estáveis de organização e conexão. Para compartilhar a mesma organização com outra estação, reutilize seu UUID. O Vault e o cache remoto do checkpoint anterior têm ativação independente. O repositório público recebeu apenas arquivos técnicos de banco e workflow. O código da aplicação e a identidade visual estão no projeto local.

**Reprodução dos testes.** Os 65 testes de `npm run test:ci` passaram. Cobrem API, rastreamento, arquitetura, persistência, isolamento, fila e histórico. TypeScript, ESLint, build Vite, inspeção do pacote, kit e quatro testes de jornada HTTP passaram. O ensaio React/JSDOM validou filtros, paginação, trace, foco, perfis e aviso de indisponibilidade. O Windows bloqueou a inicialização do Chromium com `spawn EPERM`. No GitHub Actions, o job `banco-local` aplicou as duas migrações em um Supabase descartável, passou pelos dois roteiros SQL e pelo lint das funções. Os jobs de promoção ficaram fora dessa execução. [Testes integrados](tests/governance-integration.test.mjs) · [Fila e concorrência](tests/governance-queue.test.mjs) · [Teste SQL](supabase/tests/governanca.sql) · [CI do banco](https://github.com/LucasReisVillasBoas/solve-closer-ai/actions/runs/48701408684)

Para promover, use **Run workflow** na `main`, selecione somente `promover_prod` e informe `intxefwzjkhysxoargll` em `confirmar_ref_prod`. O job consome os secrets `SUPABASE_ACCESS_TOKEN` e `SUPABASE_DB_PASSWORD` do Environment `solve-prod`. Depois da execução, **Governança** deve exibir uma última confirmação do Supabase e a drenagem das pendências. Compare os IDs de uma mesma ação antes e depois da confirmação. [Configuração e retenção](supabase/README.md)

## Histórico do checkpoint anterior

| Tarefa do roadmap | O que existe neste checkpoint | Estado do aceite |
|---|---|---|
| 01 · Base reproduzível | Aplicação React/Vite, build com playbook fictício e fixtures locais, contrato do kit, branch local `main` e `origin` configurado. | Build, TypeScript, ESLint, verificação do kit e inspeção da distribuição passaram. A cópia isolada instalou os pacotes do lock com scripts de instalação desabilitados. Primeiro push e CI remota pendentes. |
| 02 · Acesso à mesa | Servidor de estação única limitado a loopback e mesma origem. O token permanece no servidor. | Modelo local testado. Auth por convite, papéis de closer/admin, API NestJS e acesso de múltiplas empresas permanecem no plano de homologação compartilhada. |
| 03 · Configurar a conexão | Tela de teste, seleção de caixa e conta WhatsApp, substituição e desconexão. Validação no servidor antes de trocar a credencial. O iniciador Windows usa DPAPI e configuração cifrada. Adaptador opcional do Supabase usa Vault. | Configuração, seleção inválida, credencial rejeitada, troca em voo e remoção passaram com dados fictícios. A credencial real disponível recebeu 403 na descoberta. |
| 04 · Atualizar a fila | Até 100 threads distintas da caixa e da conta selecionadas, abertas ou encerradas. Ordenação por última mensagem, desempate por ID, paginação de origem e prévias com concorrência limitada. | Massas de 0, 37, 100 e 130 passaram. A maior retorna os 100 IDs esperados. A tela informa quando uma prévia falha. |
| 05 · Abrir o histórico | Mensagens recebidas, enviadas e comentários internos, autoria, data/hora e paginação de mensagens anteriores. Cada leitura revalida a caixa e o canal. | Ordenação, duplicatas e mudança de caixa cobertas. O histórico é lido sob demanda. A persistência de páginas de histórico no banco fica para homologação. |
| 06 · Recuperar de falhas | Aviso e horário da última fila completa por até 60 segundos em falha temporária. A troca e a perda de permissão invalidam o acesso anterior. | Passaram os cenários de 429, credencial inválida, configuração alterada em voo e reinício com cache simulado. Registro persistente de cada sincronização e agendamento de novas tentativas seguem pendentes. |
| 07 · Preparar o Supabase | Migração, Vault, cache e auditoria de rotação, teste SQL de isolamento e workflow de CI com promoção manual para homologação. | Testes do contrato REST passaram. SQL e workflow aguardam runner com Docker e projeto dedicado de homologação. O Docker Engine local estava indisponível. [Configuração e comandos](supabase/README.md) |
| 08 · Homologar com a Solve | Roteiro abaixo para conferir a mesma fila e históricos no portal. | **Bloqueado no escopo da credencial. Zero conversas reais foram lidas nesta execução.** |

## Evidências do checkpoint anterior

- **33/33 testes automatizados de API, fila e persistência** passaram. Cobrem também isolamento por caixa/conta, cursor inválido, comentários, remoção de thread, revogação e cruzamento de origem. [Testes do checkpoint](tests/checkpoint.test.mjs) · [HubSpot](tests/hubspot.test.mjs) · [Supabase](tests/supabase-store.test.mjs)
- **Quatro verificações HTTP e de empacotamento** passaram na suíte de jornada, incluindo o bloqueio de acesso à configuração privada. O ensaio em JSDOM acessou o build e a API local por HTTP com um HubSpot sintético. Testou selecionar a caixa entre canais, abrir duas conversas, carregar três eventos incluindo uma nota e recuperar a fila após erro 429. Os 14 cenários que exigem Chromium aguardam uma execução em navegador real. O Windows bloqueou o lançamento do processo com `spawn EPERM`. [Jornada](tests/jornada.test.mjs) · [Tela de configuração](tests/configuracoes-ui.test.mjs)
- **Chamada autenticada ao serviço real.** Quatro GETs a caixas, canais, contas de canal e threads receberam `403 MISSING_SCOPES`. A resposta do HubSpot apontou `conversations.read`. O teste não recuperou conteúdo pessoal. A aplicação local permanece desconectada até a configuração de um token com acesso à caixa.
- **Git e publicação.** A branch local é `main` e o remoto é [solve-closer-ai](https://github.com/LucasReisVillasBoas/solve-closer-ai). O acesso Git por HTTPS ao remoto falhou nesta estação. O destino consultado é público. O logo da Solve integra o produto local e ainda requer liberação para distribuição pública. O registro de aceite não depende de enviar dados de atendimento ao Git.

## Planejamentos vinculados

O contrato funcional e os critérios de aceite estão no [plano de governança](specs/governanca-requisicoes/README.md) e nas [seis entregas](specs/governanca-requisicoes/entregas.md).

## Aceite com conversas reais

- [x] Habilitar a configuração por `SOLVE_HUBSPOT_TOKEN` em `.env.local`. Testes fictícios passaram em descoberta, seleção, persistência, rotação e remoção do token. A credencial também pode ser informada no formulário.
- [x] Configurar o token de ambiente, testar a conexão e verificar as três consultas reais de descoberta.
- [x] Confirmar a conta da caixa Cross – WhatsApp pela thread de referência e salvar a seleção. Atualizar a fila e carregar o histórico e a página anterior.
- [ ] Conferir na mesma janela de tempo o total (até 100), IDs e ordem por atividade com a caixa no HubSpot. Incluir uma conversa aberta, uma encerrada e a fronteira da fila quando existirem.
- [ ] Em uma amostra, conferir uma mensagem recebida, uma enviada, um comentário interno existente e uma página de mensagens anteriores. Registrar data/hora, contagem, divergências e aceite da closer sem copiar textos de clientes.

**Próxima etapa de produto após o aceite:** selecionar um turno pós-triagem e validar um rascunho de resposta, o objetivo daquele turno e a próxima ação sugerida à closer, como consultar o negócio ou simular na calculadora. [Entregas previstas](specs/plataforma-conversas/entregas.md) · [Evolução do agente](specs/plataforma-conversas/evolucao.md)
