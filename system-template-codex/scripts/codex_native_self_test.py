from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

from agentlib import ROOT, project_tempdir


def copy_project(destination: Path) -> None:
    shutil.copytree(
        ROOT,
        destination,
        ignore=shutil.ignore_patterns(
            'migration-backups', 'source-evidence', 'test-runs',
            '__pycache__', '*.pyc', '*.pyo', '.git',
            '.runtime-test-runs',
        ),
    )


def audit(project: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, '-B', 'scripts/system_audit.py'],
        cwd=project,
        capture_output=True,
        text=True,
        timeout=60,
    )


def skill_audit(project: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, '-B', 'scripts/skill_manifest_audit.py', '--strict'],
        cwd=project,
        capture_output=True,
        text=True,
        timeout=60,
    )


def main() -> int:
    rows = []
    with project_tempdir('codex-native-') as temp_name:
        project = Path(temp_name) / 'project'
        copy_project(project)
        first = audit(project)
        rows.append((
            'valid_native_tree',
            first.returncode == 0 and skill_audit(project).returncode == 0,
        ))

        config = project / '.codex/config.toml'
        original = config.read_text(encoding='utf-8')
        config.write_text('model = [\n', encoding='utf-8')
        rows.append(('malformed_config_rejected', audit(project).returncode != 0))
        config.write_text(original, encoding='utf-8')

        agent = project / '.codex/agents/planner.toml'
        original_agent = agent.read_text(encoding='utf-8')
        agent.write_text('name = "planner"\n', encoding='utf-8')
        rows.append(('malformed_agent_rejected', audit(project).returncode != 0))
        agent.write_text(original_agent, encoding='utf-8')

        agent.write_text(
            original_agent.replace('model = "gpt-5.6-sol"\n', ''),
            encoding='utf-8',
        )
        rows.append(('missing_agent_model_rejected', audit(project).returncode != 0))
        agent.write_text(original_agent, encoding='utf-8')

        duplicate_agent = project / '.codex/agents/planner-copy.toml'
        duplicate_agent.write_text(original_agent, encoding='utf-8')
        rows.append(('duplicate_agent_rejected', audit(project).returncode != 0))
        duplicate_agent.unlink()

        legacy = project / '.github/prompts'
        legacy.mkdir(parents=True)
        (legacy / 'legacy.md').write_text('legacy\n', encoding='utf-8')
        rows.append(('legacy_dependency_rejected', audit(project).returncode != 0))
        shutil.rmtree(legacy)

        skill = project / '.agents/skills/duplicate/SKILL.md'
        skill.parent.mkdir(parents=True)
        skill.write_text(
            '---\nname: agent-dev-help\ndescription: duplicate\n---\nbody\n',
            encoding='utf-8',
        )
        rows.append(('duplicate_skill_rejected', audit(project).returncode != 0))
        shutil.rmtree(skill.parent)

        help_skill = project / '.agents/skills/agent-dev-help/SKILL.md'
        original_skill = help_skill.read_text(encoding='utf-8')
        help_skill.write_text('not-frontmatter\n', encoding='utf-8')
        rows.append(('malformed_skill_rejected', skill_audit(project).returncode != 0))
        help_skill.write_text(original_skill, encoding='utf-8')

        help_skill.write_text(
            '---\nname: agent-dev-help\nname: duplicate\n'
            'description: duplicate key test with enough detail\n---\nbody\n',
            encoding='utf-8',
        )
        rows.append((
            'duplicate_skill_frontmatter_key_rejected',
            skill_audit(project).returncode != 0,
        ))
        help_skill.write_text(
            '---\nname: agent-dev-help\n'
            'description: "unmatched quote\n---\nbody\n',
            encoding='utf-8',
        )
        rows.append((
            'unmatched_skill_quote_rejected',
            skill_audit(project).returncode != 0,
        ))
        help_skill.write_text(original_skill, encoding='utf-8')

        ui = project / '.agents/skills/agent-dev-help/agents/openai.yaml'
        original_ui = ui.read_text(encoding='utf-8')
        ui.write_text('interface: [broken\n', encoding='utf-8')
        rows.append(('malformed_openai_yaml_rejected', skill_audit(project).returncode != 0))
        ui.write_text(original_ui, encoding='utf-8')

    failures = [name for name, passed in rows if not passed]
    print(json.dumps({
        'verdict': 'PASSED' if not failures else 'FAILED',
        'scenarios': len(rows),
        'results': [{'id': name, 'passed': passed} for name, passed in rows],
        'failures': failures,
        'isolated_copy': True,
    }, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == '__main__':
    raise SystemExit(main())
