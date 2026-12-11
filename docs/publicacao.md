# Do desenvolvimento à demonstração da Solve

O código é validado na estação e promovido pelo operador para `main`. O workflow de produção usa a mesma revisão do começo ao fim. A demonstração usa um serviço web gratuito no Render. A persistência da aplicação fica no Supabase, incluindo configuração, mensagens, anexos privados, sugestões, avaliações e auditoria. [Workflow](../.github/workflows/producao.yml) · [Critérios](../specs/deploy-producao.md)

## Primeira configuração

Execute [configurar-deploy.cmd](../configurar-deploy.cmd). O terminal recebe entradas ocultas e grava os acessos cifrados na conta Windows, em `.local/`. A configuração cifra cada secret com a chave pública do repositório e o transfere pela API do GitHub. A saída confirma somente os nomes configurados. A chave Render já capturada e as credenciais HubSpot, Supabase de dados e G4OS já existentes são reaproveitadas. As credenciais produtivas são lidas de `.env.local` com eventual complemento em `.env.deploy.local`. O arquivo de desenvolvimento `.env.development.local` fica restrito ao Supabase local.

| Acesso solicitado | Finalidade e obtenção |
|---|---|
| Token pessoal Supabase | Permite ao workflow aplicar migrações e publicar funções. Criar no [painel da conta](https://supabase.com/dashboard/account/tokens), com acesso ao projeto `intxefwzjkhysxoargll`. |
| Senha do banco | Permite aplicar as migrações desse projeto. É a senha definida ao criar o banco, diferente da chave de API. Consultar a configuração de conexão no [projeto da Solve](https://supabase.com/dashboard/project/intxefwzjkhysxoargll). |
| Token GitHub | Permite cadastrar os secrets em `LucasReisVillasBoas/solve-closer-ai`. Selecionar somente esse repositório e permissão `Secrets → Read and write` no [cadastro de tokens](https://github.com/settings/personal-access-tokens/new). |
| E-mail e senha inicial do administrador | Cria o primeiro login por senha na mesa. A senha precisa ter pelo menos 12 caracteres. Um usuário existente conserva a senha. Um usuário já vinculado a outra organização é recusado. A aplicação usa os papéis do Supabase Auth. |

O formulário cria também um segredo aleatório exclusivo para o consumidor de sincronização. O script registra os IDs da caixa salva na estação e os IDs do portal e do app conferidos pela API do HubSpot em 11/12/2026. O segredo de assinatura de webhook é opcional nesta demonstração. Quando configurado, o receptor pode tratar eventos imediatos da instalação autorizada.

## Validação local

Instale as dependências com `npm ci`. Inicie o Docker Desktop e instale a Supabase CLI. Em `.env.local`, preencha HubSpot e G4OS e os campos `SOLVE_ADMIN_EMAIL` e `SOLVE_ADMIN_INITIAL_PASSWORD`. Execute `npm run supabase:local`. Esse comando inicia o Supabase local em `http://127.0.0.1:54321`, aplica as migrações pendentes e gera `.env.development.local` com a seleção da caixa. A base e as credenciais locais ficam isoladas do projeto produtivo.

Abra a aplicação com `npm run dev`. Em outro terminal, execute `supabase functions serve --env-file .local/functions-local.env` e depois `npm run sync:local` para carregar a amostra. Use o login definido no ambiente local. A consulta de mensagens ao HubSpot e a geração no G4OS consomem os acessos de teste que você configurar. A origem de dados persistidos será sempre o Supabase local nesse modo.

Antes de promover, execute `npm run check:local`. A verificação cobre estilo, tipos, build, contratos, banco simulado, jornadas do navegador e conteúdo do pacote. Os testes automatizados usam dados fictícios. A validação SQL completa com extensões e permissões roda no workflow do Supabase. [Testes do produto](../.github/workflows/produto.yml) · [Testes do banco](../.github/workflows/supabase.yml)

## Publicação automática

Após validar e enviar o código para `main`, o workflow executa esta sequência.

1. Testar produto e banco em paralelo, sem os secrets produtivos.
2. Conferir todos os secrets antes da primeira alteração externa.
3. Aplicar as migrações no projeto autorizado, primeiro em simulação.
4. Preservar ou criar o cadastro da conexão e conferir o administrador.
5. Configurar os secrets e publicar as Edge Functions de captura.
6. Fazer a carga inicial e agendar a captura no próprio Supabase, a cada cinco minutos. O segredo do agendamento fica no Vault.
7. Criar ou atualizar um único serviço Render `web_service` no plano `free`, com o autodeploy do Render desativado.
8. Publicar o SHA testado, aguardar o estado `live` e conferir `/healthz` com a mesma revisão.

Somente as execuções de promoção gravam no ambiente produtivo. A exclusividade `solve-producao` coordena o workflow principal e a operação manual de banco. Se `main` avançar durante uma execução, a revisão antiga é impedida de publicar a aplicação e a execução nova deve completar a promoção. Falhas de migração, configuração, build ou healthcheck interrompem a sequência e aparecem no GitHub Actions.

A sincronização periódica usa o agendador do Supabase. O workflow auxiliar de captura serve para acionamento manual. O plano gratuito do Render pode suspender a mesa por inatividade e tem retomada a frio. Na conversa aberta e visível, o bloco ativo gera a orientação automaticamente após estabilizar as entradas; a mesa consulta primeiro a versão salva. O histórico continua sob demanda. Não há geração por serviço dedicado para conversas não abertas nesta demonstração gratuita. Os consumos de Supabase, G4OS, HubSpot e GitHub seguem as respectivas franquias e condições das contas.

A fila e a conversa em uso consultam o HubSpot a cada cinco segundos com leitura recente (`fresh=1`), sem depender da chegada de eventos ao espelho. A aplicação pausa essa consulta ao ocultar a aba ou a conversa e retoma ao voltar. O SSE continua como sinal adicional. O contexto do copiloto é conferido na origem; o sincronizador mantém o arquivo de mensagens e anexos no Supabase. A assinatura do webhook continua opcional e ainda depende do segredo do aplicativo HubSpot.

## Recuperação e pendências

Para restaurar a lógica de uma revisão anterior, reverta o commit com `git revert`, valide e promova o novo commit para `main`. A sequência normal publica o novo SHA e preserva os dados. As migrações desta entrega são aditivas. A troca de token ou caixa exige a conferência explícita da conexão, pois a versão vincula o histórico e as avaliações.

O modo Supabase confirma o início das chamadas antes de despachá-las. Eventos ainda sem confirmação podem existir em um buffer RAM limitado. Encerramento normal tenta drená-lo. Uma parada abrupta pode deixar um início confirmado como pendente no banco. A saúde da coleta informa o atraso e a condição transitória do buffer.

Em 11/12/2026, a revisão `e03d2680b0f1786087d95368e802b70da15ef977` foi publicada em [Solve Cross](https://solve-cross-mesa.onrender.com/#mesa) pelo [workflow automático validado](https://github.com/LucasReisVillasBoas/solve-closer-ai/actions/runs/48740572011). Produto, banco e publicação passaram. O teste real conferiu a revisão no healthcheck, login, configuração persistida no Supabase, fila com 100 conversas, primeira página com 10 itens, histórico com 15 mensagens e logout. Os quinze secrets estão configurados. A carga inicial continua em segundo plano e a captura periódica está ativa a cada cinco minutos. O webhook imediato ainda depende do segredo de assinatura do app HubSpot.

O banco é compartilhado com a área `v2-test`. Antes do `db push`, o pipeline consulta somente versão e nome do histórico já aplicado e cria referências transitórias, sem SQL executável, para versões externas `v2_test_*`. Versões desconhecidas interrompem a publicação. Nenhum histórico remoto é reparado ou apagado. Uma nova migração externa registrada entre essa leitura e o CLI pode exigir repetir o job que falhou.
