"""Valida a distribuição do kit. Executar com Python 3 a partir de qualquer diretório."""
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
CANON = ROOT / ".agents/skills"
CLAUDE = ROOT / ".claude/skills"
REQUIRED = {
    "project-kickoff", "spec-plan", "brand-system", "react-feature",
    "supabase-data", "edge-function", "quality-review", "lovable-handoff",
}


def check():
    errors = []
    for directory in (CANON, CLAUDE):
        found = {p.parent.name for p in directory.glob("*/SKILL.md")}
        if found != REQUIRED:
            errors.append(f"{directory.name}: confira skills {sorted(found ^ REQUIRED)}")

    for name in sorted(REQUIRED):
        canonical = CANON / name / "SKILL.md"
        adapter = CLAUDE / name / "SKILL.md"
        for path in (canonical, adapter):
            if not path.is_file():
                continue
            content = path.read_text(encoding="utf-8")
            pattern = rf"\A---\nname: {re.escape(name)}\ndescription: [^\n]+\n---\n"
            if not re.match(pattern, content):
                errors.append(f"Metadados inválidos: {path.relative_to(ROOT)}")
            if path == adapter and canonical.relative_to(ROOT).as_posix() not in content:
                errors.append(f"Adaptador sem destino: {name}")

    for path in ("AGENTS.md", "CLAUDE.md", "GEMINI.md", "templates/product-ci.yml",
                 ".github/workflows/kit.yml", "templates/brief.md", "templates/spec.md",
                 "templates/pacote.md", "templates/design.md", "templates/revisao.md",
                 "docs/operacao.md", "docs/entrega.md", "docs/lovable.md",
                 "starter/design/Button.tsx", "examples/isolation.md"):
        if not (ROOT / path).is_file():
            errors.append(f"Arquivo ausente: {path}")
    for name in ("CLAUDE.md", "GEMINI.md"):
        path = ROOT / name
        if path.exists() and "@AGENTS.md" not in path.read_text(encoding="utf-8"):
            errors.append(f"Referência à política ausente em {name}")
    return errors


if __name__ == "__main__":
    issues = check()
    if issues:
        sys.exit("\n".join(issues))
    print(f"Kit íntegro: {len(REQUIRED)} skills e adaptadores conferidos.")
