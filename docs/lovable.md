# Passagem para o Lovable
1. Identifique o commit, runtime, lockfile, variáveis públicas e estrutura de build React + Vite. Separe DS, regras de marca, tela aprovada e contrato do domínio.
2. Quando autorizado, crie o destino de desenvolvimento e escolha Supabase externo como único backend. A conexão nativa pode exigir ação de administrador. Não conecte organizações ou ambientes de cliente durante a validação inicial.
3. Git Sync cria um repositório no vínculo. Leve o código por branch no repositório de destino e abra PR. Confirme branch sincronizada e proteção da principal. Importe os tokens e componentes como código; use o recurso de design systems conforme plano e necessidade.
4. Aplique migrações em banco de desenvolvimento por pipeline separado. Configure segredos somente no servidor e exponha ao Vite apenas URL e chave publicável apropriadas.
5. Valide build, rotas, autenticação de teste, consultas com RLS, funções e comparação da tela no preview. Registre diferenças e os dois SHAs. Preserve a versão anterior até a aprovação. Um revert de frontend não desfaz a migração; planeje compatibilidade e recuperação separadamente.
6. ZIP via Upload code também é possível. O Lovable pode reconstruir o app nesse processo. Repita as verificações antes de aceitar o resultado.
