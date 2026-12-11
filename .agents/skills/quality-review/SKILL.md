---
name: quality-review
description: Faz revisão independente de segurança, acessibilidade, escalabilidade e critérios de aceite antes do merge.
---

# quality-review

Comece em sessão distinta dos autores pelo diff integrado, AC e saídas da CI. Siga templates/revisao.md. Mapeie fronteiras e selecione controles ASVS aplicáveis; revise autenticação, autorização, dependências, segredos, políticas e permissões. Reexecute casos permitidos e negados em ambiente de desenvolvimento com dados fictícios. Verifique planos de consulta e orçamento de latência quando previstos. Compare a tela com a referência aprovada e verifique com teclado e mobile. Diferencie teste executado, inspeção manual e pendência. Devolva achados priorizados e evidência por AC. Devolva aos autores as correções e revise o novo SHA.
