# Persistência da conexão Solve

A mesa local permite usar o Supabase dedicado à Solve para recuperar a configuração do HubSpot após reiniciar o servidor. A caixa, a conta do canal e a versão da conexão ficam em uma tabela privada. O Vault guarda o token. A aplicação local usa a Data API pelo servidor. O botão de configuração continua sujeito ao controle de acesso local da mesa. Convites, login de usuários e implantação compartilhada ficam para outro checkpoint.

## Preparar um projeto dedicado

1. No projeto Supabase destinado à Solve, aplique a [migração](./migrations/202612100001_solve_mesa.sql) com a conta administrativa. Ela exige a extensão `supabase_vault`, as roles padrão do Supabase e o schema `public` publicado na Data API. Mantenha o schema `solve_mesa_private` privado. [Vault](https://supabase.com/docs/guides/database/vault) · [Permissões de funções](https://supabase.com/docs/guides/database/functions)
2. Cadastre o par de identidades. A consulta abaixo gera os dois UUIDs que o operador usará no servidor. Para outra conexão na mesma organização, reutilize o UUID da organização.

```sql
insert into solve_mesa_private.connections (org_id, connection_id)
values (gen_random_uuid(), gen_random_uuid())
returning org_id, connection_id;
```

3. Configure as variáveis abaixo no ambiente **do servidor** e reinicie a mesa. A ativação é opcional. Uma configuração ativa e incompleta produz erro. A primeira chamada verifica o cadastro do par antes de enviar o token do HubSpot ou a fila.

| Variável | Valor |
|---|---|
| `SOLVE_SUPABASE_ENABLED` | `true` ativa a integração. Ausente ou `false` desativa. |
| `SOLVE_SUPABASE_URL` | Origem HTTPS padrão do projeto, no formato `https://<project-ref>.supabase.co`. Para desenvolvimento local, aceita endereço de loopback. |
| `SOLVE_SUPABASE_SERVICE_ROLE_KEY` | Secret key do servidor (`sb_secret_…`) ou JWT legado `service_role`. |
| `SOLVE_SUPABASE_ORG_ID`, `SOLVE_SUPABASE_CONNECTION_ID` | UUIDs cadastrados no passo anterior. |

## Contrato do servidor

Com `SOLVE_HUBSPOT_TOKEN` no ambiente, o cadastro de caixa e canal usa a mesma RPC. O valor guardado no Vault é uma referência vinculada ao token. O backend lê a credencial do ambiente ao consultar o HubSpot. Um token digitado explicitamente no formulário utiliza o armazenamento de credencial no Vault. Depois de trocar o token do arquivo, confirme a nova seleção de caixa e canal na tela.

`createSupabaseStore(env, fetchImpl)` recebe o transporte auditado e retorna `null` no modo desativado. No modo ativo, as operações abaixo retornam Promises. O adaptador usa a RPC `public.solve_mesa_store_v1`. A organização e a conexão vêm exclusivamente do ambiente. A role de serviço pode atuar nos pares cadastrados no projeto. A credencial deve ficar sob controle do operador desse projeto dedicado. [Adaptador](../server/supabase-store.mjs)

| Método | Resultado |
|---|---|
| `loadConfig()` | `null` ou `{ token, inboxId, channelAccountId, version }`, para uso interno do servidor. |
| `saveConfig({token, inboxId, channelAccountId})` | Os mesmos campos mais o novo UUID de versão. A transação substitui o segredo, limpa o cache e registra a troca. |
| `removeConfig()` | Remove o segredo, esvazia o cache e registra a remoção. Uma segunda remoção termina normalmente. |
| `saveCache(version, inboxId, channelAccountId, payload)` | `true` se gravou. Uma versão, caixa ou canal divergente, ou um snapshot vencido ou anterior ao já salvo, retorna `false`. |
| `loadCache(version, inboxId, channelAccountId)` | A última fila válida ou `null`. O snapshot preserva `updatedAt` da leitura do HubSpot. |
| `clearCache(version, inboxId, channelAccountId)` | Apaga a fila persistida da versão ativa após uma recusa do HubSpot. Retorna `true` também para uma fila já vazia, ou `false` se a versão, caixa ou canal já mudou. |

A fila guarda, por até 100 threads, ID, nome exibido, status, horário, prévia curta e indicador de disponibilidade. A validade para leitura é de 60 segundos desde a coleta. A tabela mantém um único snapshot por conexão até que outro o substitua, a conexão mude ou seja removida. O histórico integral é consultado no HubSpot sob demanda. Se o middleware servir uma fila em cache após reinício, deverá revalidar a thread e sua caixa/canal antes de entregar histórico. O servidor entrega ao navegador somente um resumo da configuração.

## Verificação

Na raiz de `mesa-react`, execute `node --test tests/supabase-store.test.mjs` para verificar requisições REST com dados fictícios. Em um Supabase de desenvolvimento com a migração aplicada, execute `psql -v ON_ERROR_STOP=1 -f supabase/tests/isolamento.sql` usando a conexão administrativa de teste. O roteiro verifica permissões, isolamento entre organizações, Vault, rotação, expiração, bloqueio de escritas de versão antiga e remoção. Os dados fictícios do roteiro são descartados no rollback. [Teste SQL](./tests/isolamento.sql)

## CI e homologação

Alterações em `supabase/**` ou no workflow que chegam à `main` executam o banco descartável e os testes. Para publicar em um projeto remoto, use a execução manual e os respectivos parâmetros de destino. O ambiente `solve-prod` requer os secrets `SUPABASE_ACCESS_TOKEN` e `SUPABASE_DB_PASSWORD`.

O workflow assume que `mesa-react` é a raiz do repositório publicado. Em PRs e execuções manuais, o runner cria um Supabase local com PostgreSQL 17, aplica as migrações com `db reset --local`, executa o SQL pelo `psql` e verifica as funções com `db lint`. O teste troca as roles dentro da transação para verificar o acesso efetivo. A configuração local publica somente o schema `public`. A RPC pública usa os privilégios do chamador. A execução privilegiada fica na função privada de nome qualificado, com `search_path` vazio. As tabelas têm RLS e privilégios diretos revogados. [Workflow](../.github/workflows/supabase.yml) · [Configuração local](./config.toml) · [CLI utilizada](https://github.com/supabase/cli/releases/tag/v2.39.2)

A promoção para homologação exige o workflow manual na branch padrão com a opção de promoção marcada e sucesso do banco local. O job usa o GitHub Environment `solve-hml`. No repositório, configure `SOLVE_HML_ALLOWED_REF` com o project ref dedicado aprovado. No Environment, cadastre `SOLVE_HML_PROJECT_REF` com o mesmo ref e guarde ali os secrets `SUPABASE_ACCESS_TOKEN` e `SUPABASE_DB_PASSWORD` exclusivos de homologação. Se a conta tiver projeto de produção, registre seu ref em `SOLVE_PRODUCTION_PROJECT_REF` no repositório para o bloqueio adicional. Ative a proteção de branch e o revisor do Environment antes de usar a promoção.

O job confronta os refs, verifica o vínculo confirmado pela CLI, executa `db push --dry-run`, aplica a mesma revisão e lista o histórico. O destino vem da configuração aprovada do repositório. A primeira migração cria um cadastro vazio, e o operador faz o cadastro da conexão separadamente. A recuperação de uma alteração aplicada usa uma migração corretiva versionada. [Ambientes e migrações Supabase](https://supabase.com/docs/guides/deployment/managing-environments)

A promoção para produção tem um job separado no Environment `solve-prod`. Ele só executa após aprovação dos testes locais, em acionamento manual na branch padrão, com apenas `promover_prod` selecionado. O operador digita `intxefwzjkhysxoargll` em `confirmar_ref_prod`. O workflow verifica esse valor contra o ref fixo da Solve, contra `SOLVE_PRODUCTION_PROJECT_REF` quando a variável está configurada e contra o vínculo efetivo da CLI. Configure a proteção do Environment com revisor e credenciais exclusivas de produção. O job de homologação rejeita esse ref.

## Governança de requisições

O servidor grava as tentativas de entrada e saída por organização e ambiente. A lista e o resumo leem metadados. Só o detalhe lê request e response já sanitizados na captura. O registro inicial e o final usam o mesmo ID e horário de início. Uma repetição ou revisão atrasada preserva o resultado já gravado. A primeira migração cria o schema privado usado pela segunda. [Migração aditiva](./migrations/202612100002_governanca.sql) · [Adaptador do servidor](../server/governance-remote.mjs)

| Variável do servidor | Função |
|---|---|
| `SOLVE_GOVERNANCE_SUPABASE_ENABLED` | `true` ativa somente a persistência de governança. Quando ausente, herda `SOLVE_SUPABASE_ENABLED`. |
| `SOLVE_SUPABASE_URL`, `SOLVE_SUPABASE_SERVICE_ROLE_KEY`, `SOLVE_SUPABASE_ORG_ID` | Destino, chave privada do servidor e UUID da organização Solve. Use o mesmo UUID nos processos da organização. |
| `SOLVE_GOVERNANCE_PROJECT_REF` | Ref aprovado que tem de coincidir com o hostname HTTPS do destino. Supabase local em loopback dispensa esse campo. |
| `SOLVE_GOVERNANCE_ENVIRONMENT` | Ambiente que este processo grava. Padrão `local`. Use, por exemplo, `hml` ou `prod`. |
| `SOLVE_GOVERNANCE_READ_ENVIRONMENTS` | Ambientes adicionais da mesma organização que o operador pode consultar, separados por vírgula. Por padrão, o operador vê apenas o ambiente atual. |
| `SOLVE_GOVERNANCE_METADATA_DAYS`, `SOLVE_GOVERNANCE_PAYLOAD_DAYS` | Retenção de metadados e detalhes. Padrão de 30 e 7 dias. Metadados aceitam de 1 a 3.650 dias. Detalhes aceitam de zero até o prazo dos metadados. |

Para iniciar somente a governança, defina o UUID da organização, as credenciais e o ref do destino e ative `SOLVE_GOVERNANCE_SUPABASE_ENABLED=true`. O primeiro lote aceito registra a organização e o ambiente, inclusive quando ainda não há conexão HubSpot. Mantenha valores de retenção consistentes nos processos do mesmo ambiente.

`createGovernanceRemote(env, writerFetch, readerFetch)` expõe `write(events)` e `query(kind, params)`. O gravador usa `public.solve_governance_write_v1`, reserva IDs pela revisão 1 e finaliza pela revisão 2. O leitor usa `public.solve_governance_query_v1` com `list`, `summary`, `detail` e `trace`. A aplicação verifica a autorização do operador para resumo e detalhes antes da RPC. As duas RPCs exigem a role do servidor. As tabelas de escopo, metadados e payloads são privadas e têm RLS.

Lista e resumo compartilham filtros por período, instante de corte, ambiente, provedor, rota, operação, direção, resultado e conexão. O valor `unconfigured` inclui as consultas anteriores à seleção de conexão. O cursor da lista usa horário e ID, além do ambiente quando o operador pode ver mais de um. Reutilize o mesmo corte para as páginas seguintes. O resumo calcula p95 da duração em milissegundos e a contagem de resultados indeterminados. O detalhe expõe `bodyState=expired` após a retenção do payload.

As consultas respeitam a expiração imediatamente. A remoção física ocorre por meio de `solve_mesa_private.governance_purge_v1()`, agendada no minuto 17 de cada hora quando o PostgreSQL disponibiliza `pg_cron`. A ingestão também verifica escopos vencidos uma vez por hora. Em instalações sem `pg_cron`, agende a função com o administrador do banco para cobrir períodos sem tráfego. O teste transacional usa duas organizações e dois ambientes e o CI o executa com PostgreSQL local. [Teste SQL de governança](./tests/governanca.sql) · [Workflow](../.github/workflows/supabase.yml)

Para reproduzir a verificação isolada em PostgreSQL 17.5 sem Docker, instale `@electric-sql/pglite@0.3.14` em uma pasta temporária, configure `SOLVE_TEST_PGLITE_MODULE` com o caminho absoluto de `node_modules/@electric-sql/pglite/dist/index.js` nessa pasta e execute `node supabase/tests/validar-governanca-pglite.mjs`. O script cria um banco em memória, roles de teste e o schema esperado, aplica a migração de governança e executa o roteiro com rollback. A CI cobre o Vault e o ambiente Supabase completo. [Verificação em memória](./tests/validar-governanca-pglite.mjs)
