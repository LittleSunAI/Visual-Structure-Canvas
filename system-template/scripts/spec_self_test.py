from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

from agentlib import ROOT, project_tempdir


def run(project: Path, script: str, *args: object) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, '-B', f'scripts/{script}', *map(str, args)],
        cwd=project, capture_output=True, text=True, encoding='utf-8',
        errors='replace', timeout=90, shell=False,
    )


def write_json(path: Path, value: dict) -> None:
    path.write_text(
        json.dumps(value, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
    )


def main() -> int:
    rows: list[tuple[str, bool]] = []
    with project_tempdir('spec-') as temp_name:
        project = Path(temp_name) / 'project'
        shutil.copytree(
            ROOT, project,
            ignore=shutil.ignore_patterns(
                'migration-backups', 'source-evidence', 'test-runs',
                '__pycache__', '*.pyc', '*.pyo', '.git',
                '.runtime-test-runs',
            ),
        )
        spec = project / 'docs/specs/active/SPEC-901'
        shutil.copytree(project / 'docs/templates/SPEC', spec)
        text = (
            '# Verified source\n\nThe user requires a deterministic isolated '
            'SPEC workflow with locked routing and no product implementation.\n'
        )
        for name in (
            'source.md', 'overview.md', 'system-impact.md',
            'test-strategy.md', 'decisions.md',
        ):
            (spec / name).write_text(text, encoding='utf-8')
        write_json(spec / 'requirements.json', {
            'schema_version': 1, 'spec_id': 'SPEC-901',
            'title': 'Isolated SPEC workflow',
            'requirements': [{
                'id': 'REQ-901',
                'statement': 'The SPEC route and lock sequence completes deterministically.',
                'type': 'functional', 'priority': 'must', 'status': 'confirmed',
                'source_refs': ['source.md#verified-source'],
                'acceptance_hint': 'Every SPEC gate exits with zero.',
            }],
        })
        write_json(spec / 'gaps.json', {
            'schema_version': 1, 'spec_id': 'SPEC-901', 'gaps': [],
        })
        write_json(spec / 'task-map.json', {
            'schema_version': 1, 'spec_id': 'SPEC-901',
            'tasks': [{
                'id': 'TASK-921',
                'title': 'Execute isolated SPEC workflow test',
                'requirement_ids': ['REQ-901'], 'depends_on': [],
                'risk': {
                    'architecture_change': False, 'data_migration': False,
                    'security_sensitive': False, 'critical_visual': False,
                    'unclear_requirements': False, 'cross_module_count': 1,
                    'existing_tests': True, 'irreversible': False,
                },
            }],
        })
        write_json(spec / 'state.json', {
            'schema_version': 1, 'phase': 'draft',
            'blocking_questions_asked': False, 'ready_at': None,
        })

        commands = (
            run(project, 'spec_gate.py', spec, '--phase', 'draft'),
            run(project, 'route_work.py', '--spec', spec),
            run(project, 'spec_gate.py', spec, '--phase', 'ready'),
            run(project, 'lock_spec.py', spec),
            run(project, 'spec_gate.py', spec, '--phase', 'locked'),
        )
        rows.append((
            'route_ready_lock_sequence',
            all(item.returncode == 0 for item in commands),
        ))

        routing = json.loads((spec / 'routing.json').read_text(encoding='utf-8'))
        routing['spec_id'] = 'SPEC-999'
        write_json(spec / 'routing.json', routing)
        rows.append((
            'tampered_spec_route_rejected',
            run(project, 'spec_gate.py', spec, '--phase', 'locked').returncode != 0,
        ))
        (spec / 'routing.json').unlink()
        rows.append((
            'missing_spec_route_rejected',
            run(project, 'spec_gate.py', spec, '--phase', 'ready').returncode != 0,
        ))

    failures = [name for name, passed in rows if not passed]
    print(json.dumps({
        'verdict': 'PASSED' if not failures else 'FAILED',
        'scenarios': len(rows),
        'results': [{'id': name, 'passed': passed} for name, passed in rows],
        'failures': failures, 'isolated_copy': True,
    }, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == '__main__':
    raise SystemExit(main())
