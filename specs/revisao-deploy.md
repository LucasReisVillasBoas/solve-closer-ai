# Revisão da publicação da mesa Solve

Revisão independente de engenharia em 11/12/2026. A verificação usa dados fictícios e transportes simulados. O destino escolhido pelo usuário é a demonstração gratuita do Render, com o Supabase como base persistente. A execução da publicação depende das credenciais administrativas e do envio da revisão para `main` pelo operador.

| Critério | Evidência observada |
|---|---|
| DEP1 | A fronteira HTTP exige a origem pública HTTPS configurada, valida host e origem e recusa APIs anônimas. A sessão usa cookie opaco e a autorização consulta organização, conexão e papel no Supabase. O servidor limita os arquivos ao diretório do build e recusa caminhos privados. |
| DEP2 | O journal no modo Supabase confirma o início antes de despachar a operação. A consulta vai ao banco remoto. Os testes verificaram ausência de arquivos no diretório de dados, indisponibilidade, repetição com o mesmo ID, finalização concorrente e limites do buffer. O modo do copiloto recusa voltar ao SQLite quando a conexão compartilhada faltar. |
| DEP3 | O workflow produtivo chama a validação do produto e do banco e aplica migrações antes de publicar. O cliente Render pede o commit explícito e compara a revisão do deploy. O autodeploy do Render fica desligado e as mutações produtivas manuais e automáticas compartilham a trava `solve-producao`. A contraprova rejeitou um deploy que retornou outro SHA. |
| DEP4 | O healthcheck consulta cadastro e espelho pelo transporte governado e retorna somente status, revisão e modo de armazenamento. Uma falha impede a promoção. O cliente Render configura plano gratuito, um serviço web, origem canônica e autodeploy desligado. |
| DEP5 | O código mantém o modo local e acrescenta a entrada HTTP hospedável. A execução local com a base compartilhada real aguarda a instalação das RPCs e uma identidade autorizada. |
| DEP6 | O provisionamento preserva uma conexão ativa e recusa substituí-la silenciosamente por outra. A repetição do cadastro da migração 005 criou uma única conexão no PostgreSQL em memória, e o papel `authenticated` foi impedido de executá-lo. O código mantém as versões do histórico. Recuperação real de uma publicação no Render aguarda a ativação do ambiente. |

## Correções conferidas durante a revisão

O acesso ao playbook privado anteriormente perdia a sessão do cookie antes de consultar o Supabase. A rota foi incluída na propagação e o cookie produtivo passou a usar o caminho raiz. O novo teste confirmou leitura por usuário autenticado e recusa do acesso anônimo.

As consultas iniciais do healthcheck anteriormente usavam o transporte HTTP nativo. Passaram a usar a mesma governança da aplicação. A contraprova confirmou que o healthcheck consulta cadastro e espelho pelo transporte central, inclusive quando ainda não há mensagens no espelho.

## Testes executados pelo revisor

Passaram 20 testes de governança exclusivamente Supabase, sessão e API do copiloto. Passaram também 8 testes da fronteira pública e do servidor de produção. Os testes foram executados com Node 22.23.1 e `--experimental-test-isolation=none`. O modo padrão do runner encontrou `spawn EPERM` no Windows e foi substituído pelo modo em processo único.

No delta de publicação, passaram os quatro testes de `tests/deployment.test.mjs`. A lógica da migração 006 foi exercitada em PostgreSQL em memória, substituindo somente as extensões por funções de teste. A conferência repetida reativou um job pausado, restaurou o intervalo e o comando corretos e conservou apenas um job e um segredo. A chamada agendada leu a nova versão do segredo no Vault. O comando armazenado no cron permaneceu sem o segredo em texto e o papel `authenticated` não pôde configurar o agendamento. A instalação real de `pg_cron`, `pg_net` e Vault continua a cargo da validação Supabase no workflow.

Em contraprovas adicionais com APIs em memória, configurei o Render duas vezes e conferi que foi criado um único serviço web no plano gratuito. Os valores de origem e armazenamento foram configurados. O deploy solicitou o SHA explícito, aceitou a confirmação correspondente e rejeitou outra revisão. O provisionamento da base conservou a versão da conexão sem chamar substituição de credencial. O provisionamento do administrador recusou uma identidade vinculada a outra organização antes de qualquer escrita.

O cadastramento do administrador existente preserva a senha. Para uma identidade nova, exige e-mail e senha inicial fornecidos pelo operador. Esse caminho permite utilizar o login por senha já implementado pela mesa.

## Limites da evidência

O buffer de auditoria em RAM é transitório. Inícios confirmados no banco preservam a evidência de que uma operação foi iniciada. Encerramento gracioso publica resultado indeterminado para operações sem finalização. Uma queda abrupta pode deixar o evento como pendente no Supabase.

O agendamento da demonstração usa `pg_cron` e `pg_net` no Supabase para solicitar a sincronização da Edge Function a cada cinco minutos. O segredo fica no Vault e é lido durante a execução. O workflow auxiliar de captura tem somente disparo manual, evitando o consumo de minutos do GitHub Actions pelo agendamento. A mesa gratuita pode ser suspensa pelo Render durante inatividade. Não há worker contínuo pago nesta configuração.

A revisão não executou APIs do Render, HubSpot ou Supabase reais e não publicou a aplicação. O aceite comercial das sugestões continua com as closers.
