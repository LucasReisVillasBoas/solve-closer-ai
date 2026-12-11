# Mesa de negociação · Solve Cross

O fluxo local → GitHub Actions → Render, com persistência Supabase, está em [Publicação da aplicação](docs/publicacao.md). Use [configurar-deploy.cmd](configurar-deploy.cmd) para configurar os acessos de publicação em um terminal com entrada oculta.

O primeiro checkpoint do copiloto consultivo permite à closer ler até **100 conversas recentes** da caixa de WhatsApp selecionada no HubSpot. Abra uma conversa para ver mensagens recebidas, enviadas e comentários internos. Use **Carregar mensagens anteriores** para percorrer o histórico. O detalhamento da entrega e do aceite real está em [TASKS.md](TASKS.md).

## Abrir e conectar

1. No Windows, com o build preparado, abra [abrir-mesa.cmd](abrir-mesa.cmd). A mesa principal usa [127.0.0.1:4175/#mesa](http://127.0.0.1:4175/#mesa).
2. No arquivo `.env.local` da raiz da mesa, preencha `SOLVE_HUBSPOT_TOKEN` com o token de leitura da Solve, com escopo `conversations.read`. Abra ou atualize **Configurações → HubSpot**, deixe o campo do formulário vazio e clique em **Testar conexão**. A mesa detecta as alterações do token no arquivo e lista as caixas com WhatsApp. [Modelo de configuração](.env.example) · [Escopo de leitura do HubSpot](https://developers.hubspot.com/changelog/fall-2026-spotlight)
3. Escolha **Cross - Whatsapp**, confirme a conta de WhatsApp dessa caixa e clique em **Salvar configuração**. Volte a **Conversas** e clique em **Atualizar**. Compare a amostra com a mesma caixa no HubSpot.
4. Para testar a navegação com quatro conversas fictícias, abra `/?demo=1`. A aplicação também informa quando uma consulta real falha ou quando exibe uma captura recente durante uma falha temporária.

## Copiloto G4OS na conversa conectada

Abra uma conversa na [mesa das closers](http://127.0.0.1:4175/#mesa). O cartão sob a última fala reúne os pedidos feitos desde a última resposta pública da closer. Notas internas e intervenções identificadas do bot preservam o agrupamento. Para rever um bloco anterior, use o botão abaixo da última fala dele.

Leia as consultas sugeridas na ordem indicada. Quando a resposta depender de valores ou documentos, o cartão identifica a fonte de cada campo. **Copiar modelo com campos** copia o texto com os marcadores. Para habilitar **Copiar resposta pronta**, preencha os dados da mesma condição vigente e confirme a conferência. Se a consulta divergir, sinalize isso no cartão. Quando a espera já foi comunicada e o cliente apenas concorda em aguardar, o cartão mostra quem retoma e em qual evento.

Use a comparação de versões para rever o que o copiloto sugeriu antes. Você pode avaliar a sugestão completa, a resposta, cada consulta e o próximo passo. Preencher os valores previstos no modelo faz parte da conferência. Marque **usaria após edição** se precisar alterar a redação ou a abordagem. [Plano comercial e critérios de aceite](specs/copiloto-consultivo/plano-rascunho-negociador.md)

Configure no `.env.local` deste projeto a variável `SOLVE_G4OS_API_KEY` com uma chave de API de IA do workspace G4OS. O campo opcional `SOLVE_G4OS_MODEL` aceita um alias liberado para essa chave. O padrão é `claude-haiku-4-5-20251001`. As duas configurações são lidas pelo servidor. Após salvar, use **Tentar novamente**. [Modelo de ambiente](.env.example)

O G4OS interpreta as falas públicas disponíveis até a entrada. A mesa sinaliza contexto parcial, omite notas privadas do prompt e reduz identificadores reconhecíveis. A closer pode carregar mensagens anteriores e pedir uma nova avaliação daquele turno. As ferramentas de negócio aparecem como sugestões de consulta para a closer. As chamadas reais ao G4OS aparecem na [Governança](http://127.0.0.1:4175/#governanca) com o provedor `g4os`, horário, duração e status. O conteúdo das conversas e o texto do modelo ficam protegidos nos logs.

As recomendações e os pareceres da mesa local ficam em SQLite no servidor, na pasta `.local/copilot` por padrão. A mesma versão sobrevive à recarga do navegador e ao reinício da mesa. O modo local atribui o parecer à conta do sistema operacional desta estação. Pessoas que usam o mesmo login da estação compartilham essa identidade. A edição das regras e o isolamento de armazenamento e autoria estão nos [critérios do copiloto](specs/copiloto-consultivo/spec.md).

## Governança das requisições

Abra **Governança** para consultar a atividade de entrada e saída nas últimas 24 horas. Em **Configurações → HubSpot → Requisições**, a mesma lista já vem filtrada para as saídas ao HubSpot. Selecione uma linha para inspecionar Request, Response e Chamadas relacionadas. As horas aparecem no fuso de São Paulo. [Governança local](http://127.0.0.1:4175/#governanca) · [Requisições do HubSpot](http://127.0.0.1:4175/#configuracoes/hubspot/requisicoes)

Cada operação grava o início e o resultado em SQLite no servidor. Quando a persistência remota está habilitada, o gravador entrega os eventos sanitizados ao Supabase pelo mesmo ID. O painel informa a última confirmação, o atraso e as perdas por expiração. Durante uma queda, exibe os dados disponíveis nesta estação. O backend bloqueia uma nova operação se estiver sem capacidade de reservar seu registro. Resumo, filtro, trace e detalhe respeitam a organização do servidor.

| Configuração do servidor | Efeito |
|---|---|
| `SOLVE_GOVERNANCE_AUTH=local` | Modo da mesa desta estação. `SOLVE_GOVERNANCE_ROLE=admin` abre detalhes, `summary` consulta indicadores e linhas, e `none` restringe a leitura. |
| `SOLVE_GOVERNANCE_AUTH=supabase` | A API valida o Bearer em Supabase Auth e verifica `app_metadata.solve_org_id` e `app_metadata.solve_governance_role`. A interface atual usa a identidade local da estação. O login de usuários pela interface pertence à implantação compartilhada. |
| `SOLVE_GOVERNANCE_MAX_BODY_BYTES` | Limite do corpo sanitizado por lado, entre 0 e 16.384 bytes. Mensagens e notas guardam contagem, tipo e direção. |
| `SOLVE_GOVERNANCE_QUEUE_LIMIT` | Limite de eventos em entrega ou aguardando finalização. Padrão de 10.000. O reenvio é automático, com intervalo progressivo de até um minuto após falha. |
| `SOLVE_GOVERNANCE_DIRECTORY` | Diretório opcional do SQLite. O padrão é `.local/governance/`, separado por projeto, organização e ambiente. |

Os parâmetros de destino, ambientes e retenção estão no [modelo de ambiente](.env.example) e no [roteiro de persistência e promoção](supabase/README.md). Ao adicionar uma integração, injete o transporte de governança no adaptador. Para terminal e tarefas de fundo, inicie uma ação com `runJob`. [Comando de descoberta](scripts/discover-hubspot.mjs) · [Teste de arquitetura](tests/governance-architecture.test.mjs)

## Configuração da conexão local

O servidor aceita requisições da própria mesa em loopback. O modo local pressupõe uma única estação de trabalho de confiança. O iniciador do Windows protege a chave da configuração com DPAPI do usuário e guarda o token cifrado em `.local/`. O servidor iniciado diretamente usa memória até reiniciar, salvo se houver chave local ou Supabase configurado. **Desconectar** remove a configuração da mesa.

O operador também pode configurar o processo do servidor pelas variáveis abaixo. O navegador recebe apenas os metadados da conexão. Para uma instalação com banco dedicado, siga o [roteiro Supabase](supabase/README.md).

| Variável do servidor | Finalidade |
|---|---|
| `SOLVE_HUBSPOT_TOKEN` | Token de leitura do backend. Com o campo da tela vazio, **Testar** e **Salvar** usam o valor do ambiente. Um token digitado na tela permite configurar a conexão manualmente. |
| `SOLVE_HUBSPOT_INBOX_ID`, `SOLVE_HUBSPOT_CHANNEL_ACCOUNT_ID` | IDs opcionais para inicializar a fila local antes de existir uma seleção salva. Com apenas o token, selecione caixa e conta na interface. |
| `SOLVE_PLAYBOOK_PATH` | Caminho opcional do playbook privado para consulta local. O build contém a versão fictícia de demonstração. |
| `SOLVE_SUPABASE_ENABLED` | Ativa Vault e cache versionado quando o projeto dedicado já foi preparado. |

Para pesquisar as caixas pelo terminal usando a credencial do ambiente, execute `node --env-file-if-exists=.env.local scripts/discover-hubspot.mjs`.

No modo por ambiente, a conexão salva guarda a caixa, a conta e uma referência à credencial. O servidor recupera o token do ambiente também quando a persistência usa Supabase. Ao trocar o token de uma seleção salva, teste e salve novamente a seleção. Uma credencial definida no processo tem prioridade sobre o arquivo. Nos arquivos de ambiente, use o valor literal da credencial.

## Desenvolver e verificar

Use a versão do Node em [.nvmrc](.nvmrc) e execute na raiz do produto.

```sh
npm ci
npm run lint
npm run typecheck
npm run test:ci
npm run build
npm run security:check
npx playwright install chromium
npm run test:e2e
python tools/check.py
```

`npm run dev` inicia a [mesa em desenvolvimento](http://127.0.0.1:5173). `npm run preview` inicia o [preview do build](http://127.0.0.1:4173). O modo conectado requer o servidor local e acesso a `api.hubapi.com`. Os testes usam dados sintéticos.

## Documentação do projeto

- [Estado das tarefas e evidências do checkpoint](TASKS.md)
- [Critérios da fila e do histórico](specs/hubspot-conversas/spec.md)
- [Arquitetura, entregas e evolução do copiloto](specs/plataforma-conversas/README.md)
- [Demonstração de referência](specs/mesa-conversas/spec.md)
- [AI Project Kit](docs/README-kit.md)
