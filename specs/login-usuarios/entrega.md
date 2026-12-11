# Login e pessoas — contrato de implementação

Entrega autorizada em 11/12/2026: publicar login profissional e permitir ao administrador adicionar pessoas. Reutilizar Supabase Auth e permissões administrativas existentes; não migrar toda a autorização nesta entrega.

## Critérios

- AC1: login responsivo independente da sidebar, identidade Solve, campos acessíveis, mostrar senha, carregamento e erros sem revelar existência do e-mail.
- AC2: somente administrador da organização acessa Administração → Pessoas e sua API; perfis closer/supervisor não administram usuários. Identidade validada no servidor, nunca pelo navegador.
- AC3: administrador adiciona nome, e-mail e perfil closer/supervisor. Convite por link copiável, sem enviar e-mail; destinatário define senha própria. Tokens e senhas nunca entram na governança, logs ou tabelas da UI. Impedir sobrescrita de usuário de outra organização e duplicação por repetição.
- AC4: pessoas da organização aparecem com perfil e estado; bloquear acesso de não administradores tem efeito nas APIs existentes. Não permitir remover/bloquear administrador nesta entrega.
- AC5: manter sessão atual, governança, conversas, histórico e avaliações. Mudanças de credenciais preservam bootstrap e organização atual. Testar isolamento, bloqueio, repetição, ativação inválida e teclado/celular.
- AC6: CI completa, revisão independente, workflow de publicação e conferência real em produção. Não criar contas reais de terceiros nem enviar convites sem destinatário autorizado; testar cadastro com provedores fictícios.

Contrato HTTP a combinar entre executores antes da integração. Prefixos: `/api/admin/people`, `/api/session/activate`. Interface: `#administracao/pessoas`, `#ativar` com segredo somente no fragmento. Respostas administrativas sempre `Cache-Control: no-store`.

Fora desta entrega: SMTP, recuperação por e-mail, promoção de novos administradores, remoção de administrador e renovação durável das sessões.
