# Revisão de engenharia do rascunho de negociação

Revisão independente de 11/12/2026 para a mesa da closer. Foi avaliada a árvore de trabalho sobre `50917bceef9f562451aee864000474ea53b60df5`, política `consultivo-v4-cross-2026-11-19`. As conversas, os valores e os votos usados pelo revisor são fictícios. A geração recebeu um transporte em memória e a migração rodou com PostgreSQL em memória pelo PGlite.

**Aprovado em engenharia para o piloto da mesa.** Na rodada final, os 53 testes de modelo, negociação, replay, preenchimento e API passaram no Node 22.23.1. A revisão também executou a validação SQL e repetiu de forma independente as contraprovas relatadas abaixo. A decisão comercial sobre o uso com clientes cabe às closers.

## AC8 — Abordagem comercial

O replay percorre a geração, a validação do texto sugerido e a alternativa local. As contraprovas adicionais incluíram recusa explícita, aceite entre duas opções, aprovação de outro objeto, mudança de imóvel, solicitação de segunda via sem pagamento e uma pergunta da closer seguida de “Sim”.

Na reexecução, escolher a primeira opção recusada ou dizer “aceito a opção B” sem oferta anterior passou a exigir conferência. Uma aprovação de reemissão, um desconto “em análise para aprovação” e uma quitação aprovada para outro apartamento deixaram de liberar a condição aprovada. A recusa explícita da exceção manteve a rota de parcelamento padrão. [Política comercial](../../server/copilot-negotiation.mjs)

“Não paguei e quero segunda via” voltou ao fluxo de boleto. O pedido de extrato por um inquilino preservou a busca do negócio mesmo quando o modelo devolveu uma lista vazia de consultas. “Sim” após a pergunta sobre assinar no dia passou a preparar a análise. Uma ciência de espera continuou indicando a área e o evento de retomada.

O motor reteve “dez parcelas ou vinte?” quando a pessoa havia pedido somente para parcelar. A pergunta aberta “Qual valor mensal você considera confortável para seu orçamento?” conservou a redação do modelo. A suíte comercial passou nos 19 cenários com dois candidatos por cenário. [Teste de replay](../../tests/copilot-negotiation-replay.test.mjs) · [Cenários e expectativas](../../tests/fixtures/negotiation-replay.mjs)

## AC9 — Conferência e cópia

A geração descartou três variações que trocavam entre opções apenas os marcadores de parcela, total ou vencimento. Em cada caso, o texto final veio da alternativa local e manteve os valores da opção correta. A data de quitação aprovada em 01/01/2020 foi recusada. [Validação do modelo](../../server/copilot-policy.mjs) · [Conferência dos campos](../../src/features/copiloto/draft-values.ts)

A conferência aceitou duas parcelas de R$ 100 sem entrada com total de R$ 200 e cinco parcelas de R$ 200 com entrada de R$ 50 e total de R$ 1.050. Totais divergentes impediram a conclusão. Selecionar uma opção retirou da prévia os dados da outra. Selecionar nenhuma removeu a mensagem. Duas modalidades sem entrada bloquearam entradas positivas em ambas. [Painel da closer](../../src/features/copiloto/DraftPanel.tsx) · [Testes de preenchimento](../../tests/copilot-draft-values.test.mjs)

No pedido de comparação entre uma opção com e outra sem entrada, o motor emitiu máximo zero para a primeira e mínimo de R$ 0,01 para a segunda. Preencher as duas com zero foi recusado. Isolar a primeira conservou a conferência do valor e mostrou “sem entrada”. Ao selecionar a segunda, o texto incluiu apenas o valor da entrada dessa opção.

## AC10 — Versões e avaliações

No PostgreSQL em memória, a migração 004 preservou as avaliações por execução, por closer e por alvo. A repetição da operação sobre o próximo passo manteve o voto. Outra closer recebeu a versão com suas próprias avaliações, outro bloco retornou lista vazia e outra empresa teve o acesso negado. O teste SQLite confirmou a ordem das versões e preservou os votos ao reabrir o histórico. [Migração](../../supabase/migrations/202612110004_revisoes_copiloto.sql) · [Teste SQL](../../supabase/tests/copiloto-compartilhado.sql) · [Teste da API](../../tests/copilot-api.test.mjs)

A mesa passou a expor “Consultar orientações salvas” também quando a política atual ainda não gerou uma versão ou ocorreu falha técnica. A inspeção da interface confirmou a chamada de leitura. O responsável pela integração confirmou no navegador o cenário de indisponibilidade do G4OS com o histórico acessível, sem nova geração. [Comparação de versões](../../src/features/copiloto/VersionComparison.tsx) · [Teste de navegador](../../tests/copilot-ui.test.mjs)

## Cobertura comercial

O parecer das closers continua pendente. A validação comercial registra zero pareceres para respostas prontas, modelos e esperas. A reconstituição dos seis blocos da estação foi conduzida pela frente responsável e está documentada separadamente. [Validação comercial](./validacao-negociador.md)
