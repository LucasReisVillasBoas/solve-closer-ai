# Piloto de aceitação proposto
CRUD sintético, empresas A e B, uma sessão autenticada por empresa e uma sessão anônima. Prepare ao menos um registro por empresa. Execute as operações pelo mesmo caminho que a aplicação usa. Reserve papéis administrativos à preparação dos dados.

| AC | Ação | Evidência |
|---|---|---|
| 01 | Usuário A cria, lista, altera e exclui um registro próprio | Apenas mudanças previstas no estado de A |
| 02 | A lista e consulta pelo ID de B | Zero registros de B nas respostas |
| 03 | A tenta atualizar ou excluir um registro de B | B consulta novamente e confirma estado original |
| 04 | A insere declarando empresa B ou tenta transferir registro de A para B | Rejeição e nenhuma alteração em B |
| 05 | Anônimo solicita dados privados | Nenhum dado retornado ou alterado |
| 06 | Usuário B repete o fluxo legítimo depois dos casos negativos | Dados próprios continuam acessíveis |
| 07 | Preview Lovable em desktop e mobile | Mesmo fluxo, estados, design e backend de desenvolvimento |

Implemente pgTAP por operação, incluindo estado final. RLS pode ocultar linhas silenciosamente. A contagem de linhas e a integridade dos registros são critérios verificáveis mesmo quando o transporte indica sucesso. O PR carrega spec, UI, migração e testes. A execução deste exemplo depende de um pedido para iniciar o piloto.
