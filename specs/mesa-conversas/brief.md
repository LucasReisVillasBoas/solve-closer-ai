# Mesa de negociação Solve Cross

A closer usa a fila para localizar um atendimento, retomar a conversa no ponto em que ela parou e consultar a próxima ação registrada na ficha. O aceite é conseguir percorrer os quatro atendimentos fictícios pelo navegador, inclusive pelo teclado no celular.

O protótipo aprovado orientou a migração para React. Os originais da conta estavam em `clientes/solve/Prototipo-Solve-Cross.html`, `clientes/solve/prototipo/mesa.js` e `clientes/solve/prototipo/mesa.css`. No repositório atual, a demonstração usa quatro conversas fictícias, identifica as responsáveis por equipe e mantém os estilos e recursos visuais no projeto. [Dados da demonstração](../../src/features/conversas/data.ts) · [Estilos da mesa](../../src/design-system/mesa.css) · [Jornada no navegador](../../tests/jornada.test.mjs)

A demonstração de leitura abre em `/?demo=1`, serve os arquivos em loopback e mantém busca, filtro e seleção em memória. A carteira tem quatro casos, nove mensagens de WhatsApp e dois comentários internos. Os valores e vencimentos são os da simulação de 7 de dezembro de 2026. O modo conectado tem critérios próprios para a fila e o histórico. [Integração HubSpot](../hubspot-conversas/spec.md)

O projeto usa React, TypeScript e Vite. O perfil frontend da CI verifica o método do kit, o código, o build, a jornada em Chromium e as dependências. A instalação e a auditoria de pacotes precisam de um registry acessível ou de cache para a instalação. O build pronto contém os recursos necessários para a consulta local. [Especificação](./spec.md) · [Fluxo de verificação](../../.github/workflows/produto.yml)

## Base do método

A cópia veio do Git no commit `2c2c1b42dc75f34b5afad6535cd4cea647a91d8e`. O README original foi preservado em `docs/README-kit.md`. A CI de produto foi derivada de `templates/product-ci.yml` para as verificações do frontend. [AI Project Kit](https://github.com/LucasReisVillasBoas/ai-project-kit/tree/2c2c1b42dc75f34b5afad6535cd4cea647a91d8e)

Na integração, os hashes SHA-256 dos 40 arquivos copiados coincidiram com os do arquivo exportado pelo Git nessa revisão. O verificador `python tools/check.py` passou em Python 3.12.13 e confirmou as oito skills e seus adaptadores.
