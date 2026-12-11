# Revisão independente — login e pessoas

Data: 11/12/2026. Autores: `pessoas_backend` e `pessoas_ui`. Revisor: `pessoas_revisao`, sessão distinta. Base remota: `895e19ebd84828893a456afdd9a21530eefa3bf2`; revisão do delta integrado no workspace, antes do commit de publicação.

Decisão: **aprovado para CI e publicação autorizada**. A aprovação técnica não substitui a conferência do workflow e do ambiente publicado pelo agente principal.

| AC | Verificação independente | Resultado |
|---|---|---|
| AC1 | Executados os cinco cenários Chromium de `tests/login-users-ui.test.mjs`; inspecionadas as capturas desktop e celular do login. Labels, mostrar senha, erro seguro, limpeza da senha após login recusado, responsividade sem overflow e saída de sessão. | Passou. A sidebar deixa de aparecer antes do login. |
| AC2 | Reexecutados testes de administração e sessão: administrador reconhecido no servidor; closer, supervisor, bloqueado, convite pendente e organização externa recusados; rota direta de UI sem admin não consulta pessoas. | Passou. A flag do navegador é apenas apresentação. |
| AC3 | Provedor fictício exercita criação sem SMTP, perfil mínimo, e-mail duplicado/externo, ativação única e retenção de senha/hash fora da governança. Chromium exercita criação, link e formulários invite/recovery com falha e repetição. | Passou, sem criar identidades reais nem enviar mensagens. |
| AC4 | Testes verificam bloqueio na autorização da mesa e governança e protegem o administrador. Regressão de concorrência garante que ativar não sobrescreve o bloqueio. O SSE reutiliza o autorizador e revalida até o limite existente de 15 segundos. | Passou nos testes e na inspeção; não se alega revogação de bytes já enviados ao navegador. |
| AC5 | Reexecutados `people-admin`, `desk-session` e `governance-architecture`: **19 testes, 19 passaram**. Os cinco testes Chromium também passaram. Inspecionados o foco do dialog nativo de confirmação, Escape e o limite do menu móvel após incluir Sair. | Passou. A sessão mantém os mecanismos atuais, sem mudança do bootstrap ou do histórico. |
| AC6 | Revisão local independente concluída. CI completa e validação real da nova revisão são acompanhadas e registradas pelo agente principal após o commit. | Publicação e healthcheck não foram executados por este revisor. |

## Correções encontradas e conferidas

1. Chamadas administrativas agora reutilizam `mesaServiceHeaders`, preservando suporte a `sb_secret_` sem tentar tratá-la como JWT.
2. Uma confirmação de convite pode consumir o hash antes de uma falha ao definir a senha. A recuperação mantém uma reserva curta em memória; após reinício, o administrador pode gerar link de recuperação somente para uma identidade ainda pendente da própria organização. O teste de reinício passou. Não permite redefinir senha de identidade já ativa por essa rota.
3. Ativação e bloqueio usam a mesma fila de mutações. O teste com interleaving preservou `solve_disabled=true`.
4. Reemitir o link limpa a reserva local anterior, impedindo que um hash já verificado e retido após falha seja reutilizado.
5. O menu móvel considera o botão Sair como último controle; a confirmação de bloqueio usa dialog nativo com Cancelar em foco.

## Fronteiras e limitações

App metadata administrativo é a fonte vigente de organização, perfil, caixas, pendência e bloqueio. As respostas da administração contêm somente pessoas da organização; o usuário não pode fornecer app metadata nem criar novo administrador. As rotas e o transporte são auditados, mas os payloads de autenticação são protegidos, incluindo convites, senhas, tokens e dados pessoais. O token de ativação sai do endereço por `replaceState` e permanece apenas em memória durante o formulário.

Não há SMTP, cadastro público, remoção de administrador nem alteração das políticas de outras aplicações do projeto Supabase. Convites são entregues manualmente pelo administrador. Cadastro e ativação foram testados com provedores fictícios; a conferência de produção deve usar leitura administrativa e o login autorizado, sem inventar destinatários reais.

O uso de `generate_link` para um usuário previamente criado e ainda não confirmado foi conferido na [implementação oficial do Supabase Auth](https://github.com/supabase/auth/blob/master/internal/api/mail.go): o fluxo invite reutiliza a identidade não confirmada e rejeita uma identidade já confirmada. Os campos sensíveis desse retorno não são persistidos na governança.

Novas mudanças relevantes após esta revisão exigem revisão do delta correspondente.
