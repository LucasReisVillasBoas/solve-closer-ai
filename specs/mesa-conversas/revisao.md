# Revisão de Conversas

Revisão independente da UI, fixtures, configurações e testes da cópia local em 8 de dezembro de 2026, com Node 22.23.1 e Python 3.12.13. A referência visual pertence ao acervo Solve. A revisão do método está registrada no [brief](./brief.md).

| AC | Verificação independente | Resultado observado |
|---|---|---|
| AC-01 · Abrir | Comparação textual da fixture e inspeção de `App.tsx` e `Panes.tsx` | O primeiro caso é Marina. O resumo deriva dos quatro registros e resulta em 4 / 2 / 2. A nota das 09:38 tem cadeado decorativo, rótulo de equipe e horário. |
| AC-02 · Alternar | Comparação literal com o array de `prototipo/mesa.js`; inspeção do vínculo entre fila, histórico e ficha | Coincidem os onze registros, a ordem, os textos, a autoria e os horários. A seleção por ID determina os três painéis. |
| AC-03 · Localizar | Execução dos dois testes de `tests/fila.test.mjs`; inspeção dos controles e da recuperação do foco | Os dois testes passaram para nome, imóvel, unidade, processo, normalização, filtros combinados e lista vazia. O componente indica seleção, quantidade de resultados e estado dos filtros. |
| AC-04 · Consultar | Inspeção do componente de ficha e execução de `scripts/check-build.mjs` | O saldo nulo tem texto próprio. O playbook no build é idêntico, byte a byte, ao documento canônico. O HTML contém o título esperado. |
| AC-05 · Navegar | Comparação do CSS e dos hashes SHA-256 de fonte e logo; inspeção da navegação | A folha original foi mantida com uma regra adicional para o elemento raiz do React. Fonte e logo coincidem. Há controles com rótulos acessíveis, devolução de foco, captura de Tab no painel e fechamento por Escape. |
| AC-06 · Distribuir | Execução de `scripts/check-build.mjs` e `tools/check.py` | O verificador da produção confirmou política restrita na entrada, assets relativos e playbook íntegro. O verificador do kit passou para oito skills e seus adaptadores. |

**Execução independente.** A sessão permitiu os testes da fila com `node --experimental-strip-types --experimental-test-isolation=none --test tests/fila.test.mjs`. A tentativa de iniciar o Chromium pela sessão de revisão recebeu `spawn EPERM` no gancho de abertura, antes das asserções de navegador. A evidência da jornada em preview pertence à execução integrada.

**Política de conteúdo.** Durante a inspeção, o HTML canônico do playbook continha estilos inline e imagens data URI, sem uma política própria em meta. A política da mesa vale para o documento de entrada. A coordenação recebeu o achado para conferir o cabeçalho entregue pela rota do playbook no dev e no preview.

## Resultado da integração

O build Vite 7.3.8 passou com 36 módulos. TypeScript, ESLint, os dois testes da fila, a verificação dos recursos de produção e o verificador do kit passaram. A instalação local usou `npm ci --offline --ignore-scripts` com o cache existente. O sandbox bloqueou o subprocesso de pós-instalação do esbuild, e a auditoria online ficou pendente porque o endpoint npm estava inacessível.

A rota do playbook passou a enviar CSP própria em desenvolvimento e no preview. A conferência via HTTP verificou o cabeçalho nos dois servidores. No preview em 4174, o documento recebido coincidiu byte a byte com a fonte. Seu título é “Playbook operacional Cross · Solve” e o HTML contém nove imagens em data URI.

Um ensaio em JSDOM 25.0.1 carregou a entrada e o módulo de produção pelo preview. Percorreu as quatro conversas, contou nove mensagens e duas notas, abriu a ficha, fechou com Escape, voltou à linha selecionada e conferiu busca por “andre”, filtro combinado, estado vazio, limpeza e foco. O ensaio simulou o breakpoint de celular.

Os 11 cenários Playwright estão em `tests/jornada.test.mjs`. O Windows retornou `spawn EPERM` no lançamento do Chromium, antes da primeira asserção. A tentativa de conferência manual foi interrompida com Escape. Permanecem pendentes a jornada em navegador real, as capturas nas três larguras e a recarga de desenvolvimento. O preview de produção respondeu na porta 4174 porque a porta 4173 já estava ocupada.
