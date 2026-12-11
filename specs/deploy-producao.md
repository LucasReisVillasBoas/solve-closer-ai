# Publicação contínua da mesa Solve

Pedido aprovado em 11/12/2026. O operador valida localmente e envia a revisão para `main`. O GitHub Actions testa a mesma revisão, aplica as migrações aditivas, publica as funções e os serviços e verifica a versão em execução. Tokens ficam nos gerenciadores de secrets. O Supabase é a única base persistente da mesa, inclusive para configurações, históricos, recomendações, avaliações e governança.

| Critério | Demonstração exigida |
|---|---|
| DEP1 · Mesma aplicação local e hospedada | Servidor HTTP próprio serve o build e a API. Origem HTTPS pública permitida explicitamente. APIs e páginas privadas exigem identidade Supabase e respeitam organização e conexão. Acesso local continua funcional. |
| DEP2 · Persistência exclusiva | No modo `SOLVE_STORAGE=supabase`, configuração, captura, sugestões, votos e auditoria usam o projeto configurado. Nenhum SQLite ou arquivo de dados é criado. Falha do Supabase é exposta sem desviar a persistência para disco. Buffers transitórios de rede têm limite e sinalização de falhas. |
| DEP3 · Revisão única até produção | Pull requests e validação local executam verificações sem secrets produtivos. Push em `main` promove somente o SHA aprovado pelas verificações. Migrações precedem funções, mesa e worker. Autodeploy paralelo do Render fica desativado. Novas versões aguardam a sequência anterior. |
| DEP4 · Configuração e observação | Provisionamento idempotente configura secrets sem imprimi-los, healthcheck, origem e IDs. O workflow acompanha o status e compara o SHA no healthcheck, falhando se a aplicação publicada divergir. |
| DEP5 · Ambiente local | Exemplo de ambiente explica desenvolvimento com Supabase e teste descartável. Dados de produção são usados apenas na verificação explicitamente dirigida ao projeto autorizado. Chaves não são compiladas no frontend ou gravadas no Git. |
| DEP6 · Recuperação | Migrações são aditivas. Uma falha interrompe a promoção. A revisão anterior da aplicação pode ser reimplantada sem reverter ou apagar os dados do Supabase. |

## Ordem e dependências

1. Servir a mesa com autenticação e persistência Supabase. DEP1 e DEP2 podem ser implementados em arquivos independentes e são integrados antes da publicação.
2. Validar a revisão e configurar o pipeline, condicionado a DEP1 e DEP2. O teste local com cenários fictícios precede qualquer envio a `main`.
3. Provisionar e testar o destino com as credenciais disponíveis. Recursos com cobrança dependem da seleção do usuário. Uma credencial administrativa faltante ou permissão negada deve ser reportada com a ação exata pendente.

O deploy inicial e a ativação dos serviços ficam registrados em `TASKS.md`, com o SHA e a URL quando confirmados. O aceite comercial das sugestões continua a cargo das closers.
