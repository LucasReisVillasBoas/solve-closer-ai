# Acesso e gestão de pessoas

## Administrador

1. Entre na mesa Solve com sua conta administrativa.
2. Abra **Pessoas** na navegação e clique em **Adicionar pessoa**.
3. Informe nome, e-mail e perfil: closer ou supervisor.
4. Copie o link individual exibido e compartilhe com a pessoa pelo canal autorizado da equipe. A aplicação não envia e-mail nesta entrega.
5. A pessoa abre o link, define sua própria senha e entra com o e-mail cadastrado.

O convite é um segredo de acesso: compartilhe apenas com o destinatário. Sua validade é determinada pelo Supabase Auth e ele é consumido na ativação. Não há cadastro público nem seleção de perfil pelo convidado.

Na lista, o administrador pode gerar outro link para convites pendentes e bloquear ou reativar closers e supervisores. Bloquear preserva conversas e avaliações; o servidor verifica a permissão nas próximas chamadas. Não é possível bloquear ou promover administradores por essa tela.

## Implantação

A entrega reutiliza o Supabase Auth e os metadados administrativos existentes. Não altera o SMTP ou as URLs globais do projeto compartilhado e não cria banco paralelo. O backend guarda as credenciais do serviço; o navegador recebe apenas o estado da sessão e os dados autorizados da equipe.

Senhas e links de ativação não entram nos detalhes de governança. O histórico de API continua registrando operação, status e duração. A validação usa identidades fictícias no provedor de testes; em produção são conferidos somente o login administrativo existente, a lista e a recusa de duplicação desse mesmo cadastro.

Recuperação de senha por e-mail, envio automático de convites e promoção de novos administradores permanecem como evolução do [plano integral](./PLANO_LOGIN_ADMIN_MASTER.md).
