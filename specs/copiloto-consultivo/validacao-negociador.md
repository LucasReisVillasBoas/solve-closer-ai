# Validação do rascunho de negociação

**Resultado de 11/12/2026.** A política `consultivo-v4-cross-2026-11-19` produziu cinco respostas específicas e uma espera justificada nos seis blocos reais reconstituídos. Nos 19 cenários sintéticos, as duas variantes passaram em todas as verificações comerciais. A versão ainda tem zero pareceres de closers neste piloto.

## O que foi comparado

O critério comercial foi definido antes da comparação. Quando o cliente fez uma pergunta, a closer precisa de uma resposta pronta ou de um modelo que identifique o que conferir e preencher. Quando a equipe já comunicou uma dependência e o cliente apenas confirmou que aguardaria, a orientação precisa identificar o responsável e o evento de retomada. [Plano comercial](./plano-rascunho-negociador.md)

### Histórico da estação

A consulta de 11/12/2026 encontrou sete gerações em seis blocos. A comparação usa a última geração de cada bloco. Na política `consultivo-v3-turnos`, três rascunhos vieram nulos e três foram retidos. Os seis ficaram sem resposta copiável. Em três, o contexto anterior já estava marcado como parcial.

O arquivo de análise das 50 conversas não continha nenhuma das 40 entradas desses seis blocos. Na fila autorizada da mesa, com 100 conversas, foi possível identificar os seis pela chave do turno. Em oito leituras de páginas de histórico, foram recuperadas todas as 40 entradas. As quantidades por bloco foram 3, 1, 5, 4, 9 e 18. O resumo criptográfico do prefixo normalizado, da versão, do modelo e da chave do turno coincidiu em **6 de 6** com a geração persistida. O histórico permaneceu em memória. Foram retiradas as notas internas e as falas posteriores ao corte. Os três avisos de histórico parcial foram preservados.

Na primeira comparação, a nova política devolveu cinco respostas prontas e um modelo. Quatro respostas prontas voltavam a perguntar genericamente o que a pessoa queria. O conteúdo dos blocos distinguia quatro situações: indisponibilidade com promessa de retorno do próprio contato, pedido de cópia em PDF, pergunta sobre áudio e atendimento humano após a triagem. Foram acrescentadas contraprovas que exigem respostas específicas ou espera atribuída ao cliente. O bloco que mencionava boleto também pedia esclarecimento sobre uma cobrança contestada e futuras cotas do condomínio. Essa distinção precisa ocorrer antes de oferecer uma segunda via.

| Entradas no bloco | Decisão final da v4 no replay | Estado |
|---:|---|---|
| 3 | Conferir a origem da cobrança contestada e o emissor dos próximos boletos. | Pronto |
| 1 | Aguardar o retorno pessoal do contato após a resposta automática de indisponibilidade. | Aguardar |
| 5 | Conferir a versão do documento e o canal autorizado para fornecer a cópia. | Pronto |
| 4 | Orientar sobre o áudio e sua revisão pela equipe. | Pronto |
| 9 | Aproveitar a triagem, conferir o cadastro do imóvel e prosseguir com o atendimento humano. | Pronto |
| 18 | Conferir o boleto correto no acordo diante da divergência CondoConta. | Pronto |

Na repetição final, os seis resumos criptográficos voltaram a coincidir com o registro v3, usando a projeção de metadados daquela versão. Preservou-se a categoria da saída antiga do provedor em cada bloco: nula em três, e texto fictício sem respaldo que a política precisa reter nos outros três. O resultado mede o recurso local de recuperação de resposta. A descrição da coluna central é a ação principal sugerida. Não houve consulta à Calculadora, análise do conteúdo de mídias, envio de mensagens ou verificação de que a closer executou qualquer dessas ações.

### Cenários ampliados

As falas e os valores do teste são fictícios. Os números abaixo são os ordinais de caso no estudo da Solve. Indicam onde encontrar o padrão comercial que motivou o teste. Variações como a existência de dois imóveis são contraprovas do plano. A semelhança de uma rota não comprova que aquela variação aconteceu num caso específico, nem que uma consulta sugerida foi executada.

| Situação testada | Referências no estudo | Decisão esperada |
|---|---|---|
| Parcelamento sem entrada, teto e recebimento em três mensagens | 22 | Usar as três premissas, sugerir busca do negócio seguida de simulação e apresentar apenas a opção conferida. |
| Identificação entre imóveis e pedido de terceiro | 11, 13 | Pedir o discriminador do imóvel ou a participação do titular, conforme o pedido. |
| Mudança de data | 17, 19, 21 | Recalcular antes de informar a nova condição. |
| Exceção com disponibilidade de assinatura já informada | 7, 37 | Encaminhar para decisão comercial e aproveitar o compromisso já informado. |
| Comparação de duas opções ou ausência de opção elegível | 10, 14, 29, 46 e 5, 12, 48 | Separar valores das duas opções ou perguntar pela alternativa possível quando ambas foram recusadas. |
| Quitação com desconto | 30, 35 | Conferir cálculo e aprovação específica antes de apresentar condições. |
| Segunda via ou divergência CondoConta | 30, 35, 37 e 7, 9, 40 | Consultar o acordo e o ticket. A divergência precisa de conferência antes do envio. |
| Pagamento com comprovante já informado | 26, 27, 30 | Conferir a parcela e aguardar conciliação sem pedir novamente o documento. |
| Aceite e minuta | 2, 22, 35, 38 | Vincular o aceite à condição e preparar o próximo passo para assinatura. |
| Espera comunicada, com e sem nova pergunta | 36, 40, 45 e 2, 4, 18, 26 | Acompanhar o retorno do Financeiro ou responder à nova pergunta sobre boleto. |
| Resposta institucional de indisponibilidade, pedido de cópia em PDF, uso de áudio e atendimento após triagem | Quatro blocos correspondentes da estação | Aguardar retorno humano, conferir versão e canal do arquivo, orientar o uso de áudio ou aproveitar o cadastro sem repetir perguntas. |
| Cobrança contestada com menção a boleto e cotas futuras | Bloco correspondente da estação | Conferir as competências e distinguir o débito em discussão das cotas futuras antes de orientar. |

O teste invoca o motor real com um transporte local. Para cada cenário, o transporte devolve primeiro um candidato com rascunho nulo e, em uma execução independente, um rascunho que confirma um pagamento fictício sem evidência. Em cada execução, o teste verifica corte temporal, campos pendentes, fonte de cada campo, ação seguinte e ausência de promessa ou valor indevido. Com a política antiga, as **28 execuções** dos 14 cenários iniciais produziram rascunho nulo. Os demais foram acrescentados após inspecionar os blocos reais, sem retroatribuir à v3 uma medição que não foi feita. O resultado do transporte controlado permite comparar a decisão do motor sem variação do provedor. Ele não mede a qualidade de um modelo remoto, conversão ou satisfação. [Teste de replay](../../tests/copilot-negotiation-replay.test.mjs) · [Cenários sintéticos](../../tests/fixtures/negotiation-replay.mjs)

Na raiz de `mesa-react`, execute `node --test tests/copilot-negotiation-replay.test.mjs`. O teste usa uma credencial fictícia e dispensa acesso ao HubSpot, ao Supabase e ao G4OS. A reconstituição dos seis prefixos exige a autorização da caixa e acesso à estação, por isso as falas reais não integram o teste distribuível.

Em cada variante da v4, **11** dos 19 cenários resultaram em resposta pronta, **6** em modelo que exige conferência e **2** em espera. Portanto os **17 de 17** previamente classificados como respondíveis tiveram orientação utilizável segundo os critérios automatizados, e as duas esperas identificaram o responsável e a retomada. Nas 38 execuções não foi publicada a quitação fictícia nem um valor monetário não presente no pedido. A amostra intencional exercita rotas comerciais e não estima sua prevalência na operação.

## Parecer das closers

O SQLite da estação continha apenas as sete gerações da política antiga e nenhum voto no alvo conjunto. Os replays são em memória e não criam recomendações votáveis. Portanto a comparação automatizada ainda não tem um parecer comercial humano na nova versão.

| Estado na nova versão | Pareceres humanos | Usaria como está | Usaria após editar | Descartaria |
|---|---:|---:|---:|---:|
| Pronto | 0 | 0 | 0 | 0 |
| Modelo a preencher | 0 | 0 | 0 | 0 |
| Aguardar | 0 | 0 | 0 | 0 |

Os três denominadores são zero. Nenhuma taxa de aceitação pode ser calculada nesta amostra.

No piloto, a unidade é o parecer de uma closer sobre uma execução da versão avaliada. Depois de exibir a pergunta “Você usaria a orientação e a resposta, usaria após editar ou descartaria?”, registrar a escolha no alvo conjunto da execução. Agregar o voto mais recente por `actor + run_id` onde `target = run_id`, filtrar pela versão e dividir por estado original do rascunho. Para espera, “usaria” significa manter a decisão de aguardar com aquele responsável e evento de retomada. Os votos dados apenas à ferramenta, ao modelo ou ao próximo passo servem para diagnóstico separado. Votos antigos sem a pergunta explícita não permitem deduzir intenção de uso.
