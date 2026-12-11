# Do brief ao merge
1. Coordenação aprova o resultado observável, atribui IDs AC e fixa um exemplo de contrato com dados fictícios. Para uma alteração pequena, uma frente e um revisor bastam.
2. Distribua um pacote por frente usando templates/pacote.md. Declare arquivos de escrita e leitura, dependências, commit-base e resultado esperado. Dê a cada agente apenas seu pacote, skill e referências relevantes. Busque uma referência adicional só diante de uma lacuna concreta.
3. Para mudanças paralelas use Spec Kitty num projeto configurado para ele. Converta os pacotes em work packages, declare dependências e propriedade, finalize as tarefas e confira as lanes calculadas antes de implementar. Consulte a CLI instalada e a documentação da versão fixada. O kit funciona também sem o CLI.
4. Alternativa Git: crie uma branch de integração a partir da base aprovada. Para cada pacote independente, use uma worktree separada com `git worktree add -b work/NOME ../wt-NOME BASE` substituindo NOME e BASE. Cada sessão inicia na sua worktree. Compartilhe os contratos pelo commit-base. Use banco local e portas distintos se duas frentes precisarem de banco. Um único dono ordena as migrações.
5. Exemplo: coordenação define os campos e a paginação. React recebe um fixture fiel ao contrato. Banco implementa a consulta e a política. Edge só entra se houver operação de servidor. Mudou o contrato? Suspenda os dependentes, versione a mudança e atualize os pacotes.
6. Integre os commits das frentes na branch da feature e execute as verificações juntas. O revisor inicia sessão limpa, com especificação, diff e evidências. Ele devolve achados aos autores ou recomenda merge. A proteção da branch exige aprovação de identidade distinta e CI no commit atualizado.
7. Encerre com AC → teste → evidência → commit. Remova worktrees só após confirmar integração e ausência de alterações locais.

### Troca de modelo
Claude, Codex e Gemini podem assumir qualquer papel. Troque de ferramenta levando o pacote, SHA e handoff. O histórico do chat não é pré-requisito. No Lovable, forneça apenas brief, contrato, componentes aprovados e limites da frente de UI.
