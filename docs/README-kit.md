# AI Project Kit
Harness de desenvolvimento guiado por especificação para produtos comerciais. O perfil inicial usa React, TypeScript e Vite, com Supabase como único backend. A publicação da aplicação no Lovable é uma etapa do projeto. Este repositório contém o método e materiais de partida.

## Primeiro uso

1. Em um projeto novo, copie a árvore completa do kit, incluindo diretórios ocultos. Em um projeto existente, faça a integração em branch e reconcilie as instruções e workflows existentes.
2. Abra o repositório com Codex, Claude Code ou Gemini CLI. No chat sem acesso a Git, anexe AGENTS.md, a skill de descoberta e o breve contexto disponível. A execução paralela real exige agentes com acesso ao checkout.
3. Peça: **Inicie project-kickoff. Use as informações já dadas e faça apenas a próxima pergunta que muda o plano. Aguarde autorização para implementar.**
4. O coordenador produz o brief, a primeira especificação e os pacotes de trabalho a partir de templates/. O usuário decide a tarefa principal e aprova a direção visual antes das variações.
5. Confira o kit com `python3 tools/check.py` na raiz. Quando existir uma aplicação, habilite a CI do produto conforme docs/entrega.md.

## Mapa de leitura

| Preciso de | Abrir |
|---|---|
| Entender os papéis e a passagem de contexto | AGENTS.md e docs/operacao.md |
| Montar o DS com ou sem site | Skill brand-system e templates/design.md |
| Definir as fronteiras da aplicação | docs/arquitetura.md |
| Ver critérios de segurança e escala | docs/entrega.md e examples/isolation.md |
| Migrar para o Lovable | docs/lovable.md |
| Avaliar skills externas e padrões | docs/fontes.md |

Use o núcleo em projetos diferentes. Aplique os módulos de banco, funções e portabilidade quando o brief exigir. Para outro stack, registre a decisão, substitua os comandos de CI e preserve os contratos de trabalho.
