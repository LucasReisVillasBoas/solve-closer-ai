---
name: edge-function
description: Implementa ou revisa operações de servidor no Supabase com autorização e efeitos controlados.
---

# edge-function

Confirme o motivo da função: segredo, webhook ou operação de servidor. Leia contrato e permissões. Valide método, identidade ou assinatura prevista, autorização por recurso e formato da entrada antes de produzir efeitos. Derive a empresa da relação autorizada; use o contexto de usuário quando aplicável. Isole segredo no ambiente servidor e privilegie o menor escopo. Para retries, defina chave de idempotência e persistência transacional. Faça logs com ID de correlação sem payload sensível. Entregue testes de entrada inválida, acesso negado, sucesso e repetição quando houver efeito externo, com serviços simulados.
