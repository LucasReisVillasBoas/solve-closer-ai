# Login e administração de usuários — proposta

Atualização: o usuário autorizou implementar o primeiro fluxo de administração e o novo login. A entrega usa convites por link, sem SMTP, e mantém o perfil administrativo existente. Veja o [contrato desta entrega](./entrega.md) e o [guia de uso](./operacao.md). O plano abaixo conserva as evoluções posteriores.

Pedido: melhorar a tela de acesso e permitir ao administrador master adicionar e administrar pessoas. Este documento é um plano; nenhuma conta, permissão, mensagem de convite ou configuração de autenticação foi alterada.

## Resultado esperado

Login com identidade Solve, formulário central de aproximadamente 420 px, fundo discreto, logo e nome do produto. Em tela larga, uma área lateral apresenta o copiloto; em celular, há somente o formulário. A sidebar de atendimento não aparece antes do acesso.

Campos legíveis, botão principal de largura completa, mostrar/ocultar senha, recuperação de senha e estados claros de carregamento, erro e sessão expirada. Teclado, autofill e gerenciadores de senha continuam funcionando. Não haverá cadastro público.

Na aplicação, o master terá **Administração → Pessoas**: buscar, convidar, acompanhar convites, alterar perfil, bloquear acesso e consultar o histórico. Cada pessoa terá sua própria identidade e suas próprias avaliações de recomendações.

## Perfis propostos

| Ação | Master | Supervisor | Closer |
|---|---|---|---|
| Ler conversas e usar o copiloto nas caixas autorizadas | Sim | Sim | Sim |
| Avaliar sugestões com identidade própria | Sim | Sim | Sim |
| Revisar resultados da equipe | Sim | Sim | Não |
| Convidar, bloquear e alterar perfil de pessoas | Sim | Não | Não |
| Alterar integrações e credenciais | Sim | Não | Não |
| Consultar governança | Completa | Resumo autorizado | Não, por padrão |

O administrador inicial será migrado de forma explícita e idempotente para master. O provisionamento de deploy deverá preservar esse perfil, sem rebaixá-lo a admin. Um perfil jamais poderá ser escolhido ou elevado pelo navegador.

## Entregas pequenas

| Nº | Entrega completa | Depende de | Aceite e validação |
|---|---|---|---|
| 01 | Login profissional usando a autenticação atual | Nenhuma | Login e saída funcionam; erro não revela se o e-mail existe; senha não vai para logs. Conferir teclado e autofill em celular e desktop, incluindo zoom de 200%. |
| 02 | Master reconhecido e administração com a lista atual da equipe | Nenhuma | O master vê apenas pessoas da organização Solve; closer recebe 403 na mesma API. Migrar o primeiro administrador sem duplicá-lo, preservar suas avaliações e testar que deploy repetido não altera seu perfil. |
| 03 | Master convida uma closer pelo e-mail e define as caixas permitidas | 01 e 02 | A pessoa recebe um convite, define sua própria senha e entra somente nas caixas atribuídas. Repetir o envio não duplica vínculo nem usuário. Testar convite expirado, revogado e e-mail existente em outra organização. |
| 04 | Alteração de perfil e bloqueio com efeito nas sessões abertas | 02 | Bloqueado perde acesso à API e ao SSE sem depender de novo login. Mudança é auditada com autor e alvo. Duas operações concorrentes não podem bloquear ou remover o último master ativo. |
| 05 | Reenvio de convite e recuperação de senha dentro da mesma experiência | 01 e 03 | Fluxos funcionam com links de uso único e retorno para a Solve. Erro e sucesso têm mensagens claras. Testar limites de envio, expiração e tentativas repetidas, sem expor tokens nem a senha ao master. |
| 06 | Homologação da jornada completa e publicação automática | 03, 04 e 05 | Master convida; closer entra, abre conversa e avalia sugestão; supervisor revisa; master bloqueia e a sessão perde acesso. CI valida isolamento entre organizações e caixas. Migrar e publicar pelo workflow existente e confirmar em produção com contas autorizadas de teste. |

As entregas 01 e 02 podem ser desenvolvidas separadamente. Cada entrega só libera a dependente quando seus testes e seu aceite estiverem registrados. A validação visual do novo login pode acontecer ao concluir 01.

## Estrutura e integração

- Manter React/Vite, o backend atual e Supabase Auth. Criar componentes pequenos para formulário, recuperação e administração; reaproveitar tokens visuais, botões e estados de erro do projeto.
- Usar identidades do Auth e vínculos próprios da Solve no Supabase para organização, caixas, perfil e situação. Autorizações são verificadas no servidor e no banco. Nome de exibição pode ser editável; perfil e organização não podem vir de metadados editáveis pelo usuário.
- Migrar em etapas: aceitar a identidade atual, criar os vínculos e validar a equivalência, migrar os verificadores de permissão e retirar a compatibilidade somente depois dos testes. Não duplicar fontes de autorização indefinidamente.
- Usar as operações administrativas do Supabase apenas no backend, com o transporte governado. A tela não recebe a chave administrativa, senhas de terceiros, tokens ou links de convite em logs.
- Convites têm estado pendente, aceito, expirado ou revogado. Auditoria registra autor, alvo, alteração e horário. Não apagar conversas, versões ou avaliações ao bloquear alguém.
- Não apresentar criação de novos usuários antes de o envio de e-mail e as URLs de retorno estarem homologados. Recuperar sessão por renovação controlada do Supabase; um cookie sem sessão válida nunca deve liberar dados. Avaliar separadamente a continuidade da sessão após reinício do Render.

## Requisitos para executar

O projeto Supabase e o backend com chave administrativa já existem. Antes de homologar convites reais, confirmar um remetente autorizado e SMTP transacional, configurar os retornos exatos da Solve e obter e-mails de teste autorizados. Preservar os remetentes e URLs utilizados por outras aplicações no mesmo projeto; não substituir configurações globais sem mapear esse impacto.

O e-mail de cada pessoa será seu login. A senha será definida pelo próprio destinatário; o master não precisará conhecê-la. Mecanismos de MFA para master e renovação durável de sessão podem ser acrescentados depois do fluxo básico, mantendo a arquitetura preparada para isso.

## Referências verificadas

- [Administração e convite de usuários](https://supabase.com/docs/guides/auth/users): convites administrativos são emitidos pelo servidor.
- [Dados e autorização do usuário](https://supabase.com/docs/guides/auth/managing-user-data): não usar `user_metadata` editável como fonte de autorização.
- [SMTP para autenticação](https://supabase.com/docs/guides/auth/auth-smtp) e [limites de envio](https://supabase.com/docs/guides/auth/rate-limits): homologar um envio adequado ao uso real antes dos convites.
- [URLs de retorno](https://supabase.com/docs/guides/auth/redirect-urls): permitir os caminhos exatos da aplicação em produção.

Proposta estruturada em entregas verticais com dependências, conforme a skill `to-tickets`. Não foram publicados tickets externos nem iniciada a implementação deste plano.
