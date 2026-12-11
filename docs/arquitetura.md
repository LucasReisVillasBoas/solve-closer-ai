# Fronteiras do perfil React + Vite + Supabase
| Diretório do produto | Dono e dependências |
|---|---|
| src/app/ | Composição de rotas, providers e layout. Liga as features. |
| src/features/<domínio>/ | UI de negócio, consultas, testes e tipos locais. Exporta a interface pública que consumidores usam. |
| src/design-system/ | Tokens semânticos, estilos, componentes acessíveis e exemplos. Independente do domínio e do Supabase. |
| src/lib/supabase/ | Cliente com chave publicável e tipos gerados do schema. |
| supabase/migrations/ | SQL versionado e ordenado, políticas e índices. |
| supabase/functions/<operação>/ | Entrada HTTP curta e validação. Compartilhe funções puras usadas por mais de uma operação em _shared/. |
| supabase/tests/database/ | Fixtures fictícios e pgTAP por política ou fluxo. |
| specs/<feature>/ | Especificação, pacotes e evidências da entrega. |

Uma página compõe componentes e delega acesso a dados à feature. Um componente de apresentação recebe dados e callbacks tipados. Duas telas com o mesmo campo de busca podem compartilhar interação e acessibilidade mantendo filtros específicos em cada feature. Separe um arquivo quando mudar por dois motivos distintos. Antes de criar abstrações, localize consumidores reais.

Para escala, especifique cardinalidade, concorrência, paginação estável e meta de p95 com volume fictício representativo. Meça com RLS e perfil realista. Registre baseline, plano de consulta e resultado pós-mudança. Adicione índice conforme o plano e o padrão de leitura. Defina limites de entrada e tamanho de página. Para gravações com retry, teste idempotência e integridade transacional.
