# Operação do espelho da Cross

O receptor confirma o webhook depois que o PostgreSQL grava o recebimento. O consumidor consulta o HubSpot em leitura, confere a caixa e a conta do canal e grava o conteúdo no projeto Supabase da Solve. A estação pode ficar desligada durante a captura. O agendamento e a instalação do app são necessários para o funcionamento contínuo.

## Preparação da instalação

1. No projeto dedicado, aplique as migrações em ordem. A migração do espelho cria as tabelas privadas, as RPCs de serviço e o bucket privado `solve-mirror-private`. Verifique com a role `authenticated` que a RPC e o bucket estão bloqueados. [Migração do espelho](../../supabase/migrations/202612110001_espelho.sql)
2. Configure a caixa na Mesa e obtenha do cadastro privado a versão UUID da conexão, organização, conexão, inbox e conta de canal. Ao substituir a credencial ou a seleção, atualize esses valores no consumidor. As leituras da versão anterior são bloqueadas.
3. Disponibilize ao ambiente das Edge Functions os valores abaixo pelos controles de secrets do projeto. O gateway Supabase fornece `SUPABASE_URL` e a credencial de serviço. Se o Vault contiver uma referência ao token da estação, a função confere a impressão digital de sua própria cópia de `SOLVE_HUBSPOT_TOKEN`. Se o Vault guardar a credencial, o consumidor usa o valor cadastrado.

| Configuração | Uso |
|---|---|
| `SOLVE_SUPABASE_ORG_ID`, `SOLVE_SUPABASE_CONNECTION_ID`, `SOLVE_MIRROR_VERSION` | Vínculo ativo |
| `SOLVE_HUBSPOT_INBOX_ID`, `SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID` | Escopo WhatsApp confirmado no cadastro |
| `SOLVE_HUBSPOT_PORTAL_ID`, `SOLVE_HUBSPOT_APP_ID` | Instalação que envia eventos |
| `SOLVE_HUBSPOT_CLIENT_SECRET`, `SOLVE_WEBHOOK_PUBLIC_URL`, `SOLVE_WEBHOOK_SIGNATURE_VERSION` | Segredo do app, URL HTTPS canônica e versão de assinatura efetivamente usada pela instalação, como `v3` |
| `SOLVE_MIRROR_WORKER_SECRET` | Segredo aleatório dedicado ao cron, mínimo de 32 caracteres |
| `SOLVE_MIRROR_SCAN_SECONDS` | Intervalo entre varreduras. Padrão de 900 s, limites de 60 a 86.400 s |

4. Implante as duas funções e invoque o consumidor uma vez para cadastrar o vínculo antes de ativar a entrega. A função de webhook usa assinatura do HubSpot. O consumidor exige seu próprio segredo. O arquivo de configuração do projeto define a autenticação do gateway para esses dois endpoints. [Configuração](../../supabase/config.toml)

```sh
supabase functions deploy solve-hubspot-webhook --project-ref <projeto-solve>
supabase functions deploy solve-mirror-worker --project-ref <projeto-solve>
```

5. No app HubSpot com autorização de conversas, cadastre a URL da função `solve-hubspot-webhook` para `conversation.creation`, `conversation.newMessage`, `conversation.propertyChange`, `conversation.deletion` e `conversation.privacyDeletion`. Teste o mecanismo de assinatura do app com um contato fictício e confirme portal, app e versão. Para arquivos privados, a instalação também precisa de permissão para obter a URL assinada do arquivo. [Eventos de conversas](https://developers.hubspot.com/docs/api-reference/legacy/conversations/guide#webhooks) · [Assinatura do HubSpot](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/request-validation)

## Agendamento hospedado

Ative Supabase Cron e `pg_net`. Cadastre no Vault os segredos `solve_mirror_worker_url` (URL completa HTTPS da função consumidora) e `solve_mirror_worker_bearer` (mesmo valor de `SOLVE_MIRROR_WORKER_SECRET`). O SQL abaixo registra a chamada contínua. Use um projeto que suporte intervalos em segundos e acompanhe o custo do cron. [Agendar Edge Functions](https://supabase.com/docs/guides/functions/schedule-functions)

```sql
select cron.schedule('solve-mirror-consumir', '5 seconds', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name='solve_mirror_worker_url'),
    headers := jsonb_build_object(
      'Content-Type','application/json',
      'Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='solve_mirror_worker_bearer')),
    body := '{}'::jsonb, timeout_milliseconds := 55000
  );
$job$);
```

O consumidor processa até 12 trabalhos por chamada e verifica o orçamento de 22 s entre trabalhos. Uma reserva dura 120 s e é renovada antes das consultas externas. Falhas guardam um código e nova data de tentativa. O `Retry-After` de um 429 suspende novas consultas da instalação. Após oito tentativas com erro, a operação fica disponível para revisão. Resolvida a causa e verificada a permissão, um administrador pode reativar os trabalhos com a ação `replay` da RPC privada de escrita. Ao desativar o agendamento, use `select cron.unschedule('solve-mirror-consumir')`.

## Cobertura, privacidade e recuperação

- A varredura percorre a caixa por ID para escolher as 100 conversas mais recentes por atividade, continua a conferir as threads anteriormente capturadas e mantém o cursor entre invocações. O consumidor aceita novas conversas por evento mesmo fora da seleção inicial. A leitura do histórico usa o espelho quando concluiu a paginação na última hora. O campo `coverage.complete` exige zero lacunas de original ou de mídia. A reconciliação também identifica mensagens editadas e ausências em uma varredura concluída.
- Mensagens, notas, conteúdo rico, cópias anteriores das mensagens e mídias ficam no Supabase sem expiração por idade. O conteúdo textual de objetos devolvidos pelo HubSpot é preservado. Componentes de autorização de URLs temporárias são retirados da cópia operacional. O worker recupera conteúdo truncado e copia a mídia para Storage privado em fluxo, verifica o tamanho conhecido e guarda SHA-256. Arquivos ausentes, tipos sem ID resolvível, limites do projeto e falta de permissão ficam sinalizados para nova conferência. A RPC de leitura `attachment` exige escopo, thread, mensagem e arquivo e devolve a referência privada apenas ao servidor autorizado.
- Uma exclusão de privacidade expurga conteúdos, versões e referências da thread, impede a reintrodução por webhook antigo e envia a revisão de exclusão aos consumidores autorizados. O acesso ao binário passa a ser negado imediatamente. A remoção física do Storage ocorre após uma margem de três minutos para uploads em voo, na próxima execução bem-sucedida do consumidor. O processo de restauração de backups deve reaplicar os marcadores de privacidade antes de liberar qualquer acesso.
- A ação `health` informa varredura, cobertura, lacunas, repetições, pendências, idade da fila, trabalhos falhos, 429 e suspensão da instalação. Há sete dias de metadados de transporte e feed. O cursor de mudança expirado pede nova fotografia, e `pending_turns` permite ao executor retomar a geração pendente. O histórico tem cursor separado iniciado por `mirror:`.
- Em Governança, selecione o ambiente `mirror` para consultar os recebimentos autenticados gravados e as chamadas do consumidor ao HubSpot e à CDN. O registro contém operação, vínculo, tempo, status e tentativa. As consultas de arquivo ao CDN usam a URL assinada sem encaminhar a credencial do HubSpot.
- Valide em homologação com um WhatsApp de teste e um arquivo privado. Compare as páginas do HubSpot com as projeções do espelho, verifique o hash do arquivo, repita uma notificação e retire a thread da caixa durante uma consulta. A geração de recomendações e a interface podem ser habilitadas após confirmar o recebimento real e a saúde do cron.

## Testes locais

Execute o teste do worker com Node 22 e o teste da migração com PostgreSQL descartável via PGlite. A variável `SOLVE_TEST_PGLITE_MODULE` aceita o caminho para um módulo já instalado. Os testes usam somente fixtures. [Worker e receptor](../../supabase/tests/espelho-worker.test.mjs) · [SQL e isolamento](../../supabase/tests/validar-espelho.mjs)
