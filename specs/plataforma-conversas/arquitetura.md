# Arquitetura e operação de M1

**Fluxo.** A closer usa a mesa React/Vite. O Supabase Auth autentica a sessão. A API NestJS verifica o JWT, identifica a organização e aplica a permissão. O módulo de sincronização lê o HubSpot e mantém uma projeção no PostgreSQL do Supabase. O navegador consulta a API da própria aplicação. O middleware Vite atual serve de referência de comportamento até a troca pelo Nest. [Integração existente](../../server/hubspot.mjs) · [JWT no Supabase](https://supabase.com/docs/guides/auth/jwts)

## Fronteiras do código

| Local proposto | Responsabilidade |
|---|---|
| `src/` e `src/features/conversas/` | Reaproveitar a web atual. Acrescentar a configuração administrativa como feature separada. O frontend recebe DTOs públicos. |
| `server/` → API NestJS | Organizar por domínio: identidade e acesso, integrações, conversas, sincronizações e auditoria. Manter o cliente HubSpot substituível por um servidor simulado. Usar o worker dentro da API em M1; o estado do job reside no banco. |
| `supabase/migrations/` e `supabase/tests/` | SQL versionado, chaves e índices, roles/grants, RLS e testes de isolamento. Seed exclusivamente sintético para ambientes de teste. |
| `specs/<feature>/`, `tests/` e `.agents/skills/` | Especificação por comportamento, exemplos, regressões e instruções para executar e revisar. Os testes do frontend e da API compartilham o contrato público. |

Aplicar as convenções verificadas do **nestjs-structure-toolbox**: módulos por domínio, MikroORM para PostgreSQL, Joi para validar configuração, Swagger/OpenAPI para a API, guards para empresa e permissão e módulo de auditoria. Adaptar a estratégia JWT para validar emissor, audiência, assinatura e expiração do Supabase Auth. Adotar chaves assimétricas e verificação via JWKS. Credenciais de implantação têm papel distinto da conta de execução do Nest. [Referência NestJS conferida](https://github.com/LucasReisVillasBoas/nestjs-structure-toolbox/tree/78647127a5f82765e9f8ef01df375e3f447e8ea9)

## Dados, credenciais e parâmetros

| Entidade proposta | Conteúdo e regra de acesso |
|---|---|
| `organizations`, `memberships` | Identidade da empresa, vínculo com o usuário do Auth, papéis `admin` e `closer`. A API deriva a empresa da sessão e do vínculo ativo. |
| `integration_connections`, `config_versions` | Provedor, portal, caixa, conta WhatsApp, referência ao segredo, parâmetros tipados, versão ativa, estado e autor da alteração. Uma conexão ativa por operação Cross da empresa em M1. |
| `conversations`, `messages` | Identificadores externos como texto, timestamps da origem, status, autoria, tipo e conteúdo necessário à tela. Unicidade por empresa + conexão + ID externo, com a thread compondo a chave das mensagens. Chaves estrangeiras compostas impedem ligação entre empresas. |
| `sync_runs`, `queue_entries` | Início/fim, versão da configuração, cursor/checkpoint, resultado, contagem e fila ordenada por execução. A API serve a última execução completa. Chave ou trava por conexão e lease com expiração permitem retomar um job interrompido. |
| `audit_events` | Quem alterou configuração, testou conexão, iniciou sync, revogou acesso ou promoveu uma versão. Guardar instante, tipo, versão e resultado. Excluir conteúdo de conversas, chaves e cabeçalhos de autorização. |

**Isolamento.** Aplicar RLS e privilégios mínimos nas tabelas acessíveis. A conexão MikroORM do Nest usa role sem `BYPASSRLS` e sem propriedade das tabelas. Por transação, vincular o usuário e a empresa verificados ao contexto consultado pelas políticas. O pool deve descartar o contexto ao finalizar a transação. Testar requisições alternadas entre empresas na mesma conexão. Restringir o schema operacional à API; testes cobrem também tentativas pela Data API. [Row Level Security no Supabase](https://supabase.com/docs/guides/database/postgres/row-level-security)

**Segredo configurável na plataforma.** Após login, o admin digita o token em formulário de escrita única sobre HTTPS. O Nest testa a credencial com `conversations.read`, descobre as opções disponíveis e pede a confirmação da caixa e conta WhatsApp. Guardar o token no **Supabase Vault**, com acesso ao valor descriptografado restrito ao componente de integração. O registro de configuração contém apenas referência, versão e estado. A interface permite substituir, testar e desconectar. Uma troca passa a valer depois do teste bem-sucedido; invalidar jobs antigos e registrar o autor. Desconectar na mesa cessa o uso local; a revogação da credencial no portal é uma operação distinta. Segredos de infraestrutura para iniciar API e migrações ficam no ambiente de deploy. [Supabase Vault e privilégios sobre a visão descriptografada](https://supabase.com/docs/guides/database/vault)

| Parâmetro | Valor inicial proposto | Como mudar e validar |
|---|---|---|
| Operação e credencial | HubSpot, caixa Cross – WhatsApp, conta WhatsApp confirmada pelo admin | Validar portal + caixa + canal com a credencial candidata. Registrar uma nova versão por empresa. |
| Quantidade e ordenação | Até 100 threads; padrão 100. Atividade mais recente primeiro, seguida de ID numérico decrescente | O limite aceita inteiros de 1 a 100 em M1. A ordenação canônica de seleção fica explícita na versão. Ordenar a tela futuramente preserva a composição da fila. |
| Atualização e desempenho | Manual, uma sincronização ativa por conexão | Parâmetros internos com limites para tamanho de página, tentativas, concorrência e timeout. Medir chamadas e demora antes de habilitar agenda. |
| Retenção e privacidade | Só os campos exibidos; metadados técnicos nos logs | Admin autorizado define retenção conforme a decisão da Solve. Expirar conteúdo no cache e no banco. Exclusões e trocas de canal invalidam as referências anteriores. |
| Ordem de ações do agente, em M2+ | Registro ordenado por política e versão, por exemplo: conferir vínculo → verificar condição → redigir | Administração de rascunho, validação de dependências/ciclos, simulação em replay, publicação e reversão. Em runtime, o agente pode pular passo já satisfeito. Permissões, alçadas e desligamento prevalecem sobre a ordem editável. |

O mesmo formulário de integrações poderá receber **chaves operacionais futuras**, como G4OS e um exportador de observabilidade, cada uma com finalidade, ambiente, empresa e teste próprios. Em M1 a tela oferece somente HubSpot. A configuração herda padrões da plataforma e admite ajustes da empresa e limites mais restritivos por papel ou usuário. Uma negação explícita prevalece. Nunca incorporar chaves operacionais em variáveis `VITE_*`.

## Contrato da fila e sincronização

1. Portar o filtro por `inboxId`, `originalChannelAccountId` e arquivamento. No adaptador v3 atual, a ordenação por timestamp é crescente e exige `latestMessageTimestampAfter`. Uma única chamada com limite 100 não garante o recorte desejado. Confirmar a versão suportada e seus limites no teste de contrato. [Conversations API do HubSpot](https://developers.hubspot.com/docs/api-reference/legacy/conversations/guide)
2. Reutilizar a lógica de janela recente quando ela estiver completa e contiver elegíveis suficientes. Caso contrário, paginar por ID com o cursor documentado até obter cobertura comprovada. Deduplicar e conservar os maiores 100 por timestamp e desempate estável. Um cursor repetido ou página inválida marca execução incompleta. Processar mudanças ocorridas durante a leitura em uma atualização subsequente e registrar a janela da coleta.
3. Gravar candidatos em staging por execução e trocar o ponteiro para o resultado completo em transação, conferindo a versão ativa da conexão. Evitar 100 leituras de históricos em série para montar a fila. Exibir o resumo disponível, reaproveitar previews do cache e buscar a página de mensagens sob demanda, com concorrência limitada e tratamento de 429.
4. A API oferece leitura da fila e histórico com cursor, estado da sincronização e comando autenticado de atualização **local**. Comandos de salvar/testar/trocar token exigem admin. O adaptador de M1 expõe somente operações de leitura do HubSpot. A API revalida a empresa e a participação da thread na fila ao servir cada página.

<a id="repositorio"></a>
## Repositório e primeiro push

Destino: `origin` aponta para [LucasReisVillasBoas/solve-closer-ai](https://github.com/LucasReisVillasBoas/solve-closer-ai); a branch é `main`. Executar a partir da pasta do produto quando a implementação for iniciada. Publicar somente arquivos explicitamente revisados. A cópia do playbook usada hoje pelo build é um ponto de atenção: ignorar `dist/` no Git, sozinho, não protege o conteúdo de um build hospedado.

```sh
git ls-remote --heads https://github.com/LucasReisVillasBoas/solve-closer-ai.git
git init
git remote add origin https://github.com/LucasReisVillasBoas/solve-closer-ai.git
git branch -M main
# Selecionar código, documentação e fixtures autorizados para o índice.
git diff --cached --name-status
git diff --cached --check
git commit -m "Estabelece a base da mesa Solve Cross"
git push -u origin main
git rev-parse HEAD
git ls-remote --heads origin main
```

Antes do commit, conferir arquivos e conteúdo selecionados com scanner de segredos e revisão dos materiais do cliente. Excluir `.env*` com valores reais, exports, anexos, gravações, dados da análise, capturas com pessoas reais e documentos internos. Se o remoto receber commits antes desse procedimento, clonar a `main` existente e integrar a base por PR. Se já houver `origin`, conferir a URL. Evitar sobrescrever histórico. Depois do bootstrap, PR com checks para `main`.

## Workflow Supabase e deploy da aplicação

| Gatilho | Ação e evidência exigida |
|---|---|
| Desenvolvimento | Criar migração SQL com timestamp em `supabase/migrations/`. O CLI do Supabase é o único aplicador. MikroORM fica com mapeamento e acesso a dados. Fixar versões de Node e CLI. Subir o Supabase local e reconstruir com `supabase db reset` local e seed sintético. |
| Pull request | GitHub Actions sobe Supabase local em runner com Docker, aplica migrações do zero, roda lint de banco, `supabase test db`, testes Nest, testes de contrato HubSpot, build Vite e jornada no Chromium. Se houver tipos gerados versionados, regenerar e comparar. Validar também a atualização partindo da versão anterior. PRs usam dados e segredos de teste locais. |
| Merge em `main` | Serializar por ambiente, selecionar o GitHub Environment de homologação e validar o project ref esperado. Injetar `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD` e referência daquele ambiente no runner apenas. Executar `supabase link --project-ref …`, `supabase db push --dry-run`, conferir migrações pendentes, aplicar `supabase db push` e verificar histórico remoto. Implantar API e web da mesma revisão conforme compatibilidade e rodar smoke de saúde, login e leitura. |
| Promoção de uma versão aceita | Reutilizar o artefato e o SHA homologados. Ambiente de produção protegido, aprovação e credenciais próprias. Migração aditiva primeiro, backfill verificável e retirada de estrutura antiga só após todos os leitores migrarem. Falha impede promoção; restaurar a versão da aplicação quando compatível ou aplicar migração corretiva. Testar restauração em ambiente isolado antes de mudança destrutiva. |

O GitHub guarda cada credencial de implantação por ambiente. O token operacional do HubSpot continua configurado pelo admin na plataforma. Inclui-se no aceite uma execução repetida sem novas migrações e uma divergência intencional de schema que bloqueie o pipeline. O deploy da web e do Nest pode usar a infraestrutura que a Solve disponibilizar; o preview Vite local segue para demonstração. [Supabase · gestão de ambientes](https://supabase.com/docs/guides/deployment/managing-environments) · [Supabase CLI · db push](https://supabase.com/docs/reference/cli/supabase-db-push)
