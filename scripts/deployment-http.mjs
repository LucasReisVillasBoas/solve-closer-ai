// Infraestrutura precisa ser criada antes de o registro da aplicação existir.
// Este transporte é exclusivo do pipeline, cujos logs registram SHA e operação.
// Os adaptadores HTTP da mesa continuam obrigados a usar governance.fetch.
export const deploymentFetch = globalThis.fetch;
