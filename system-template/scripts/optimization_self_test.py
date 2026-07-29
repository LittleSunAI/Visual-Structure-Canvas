from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

from agentlib import ROOT, project_tempdir
from model_execution import ROLE_IDS
from self_test import create_task


def run(project: Path, script: str, *args: object) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, '-B', str(project / 'scripts' / script), *map(str, args)],
        cwd=project,
        capture_output=True,
        text=True,
        timeout=90,
    )


def main() -> int:
    rows: list[tuple[str, bool]] = []
    with project_tempdir('optimization-') as temp_name:
        project = Path(temp_name) / 'project'
        shutil.copytree(
            ROOT,
            project,
            ignore=shutil.ignore_patterns(
                'migration-backups', 'source-evidence', 'test-runs',
                '__pycache__', '*.pyc', '*.pyo', '.git',
                '.runtime-test-runs',
            ),
        )
        task = create_task(project, 'TASK-910')
        rows.append(('isolated_lock', run(project, 'lock_task.py', task).returncode == 0))

        for role in ROLE_IDS:
            result = run(
                project, 'build_context_pack.py', '--task', task, '--role', role,
            )
            pack = task / 'context' / f'{role}.md'
            rows.append((f'{role}_context_pack', result.returncode == 0 and pack.is_file() and pack.stat().st_size > 100))

        adversarial = (
            task / 'context/adversarial_review.md'
        ).read_text(encoding='utf-8')
        rows.append(('adversarial_excludes_first_review', 'technical reviewer prose' not in adversarial.lower()))

        expansion = run(
            project, 'record_context_expansion.py', '--task', task,
            '--role', 'planner', '--path', 'agent-system.config.json',
            '--reason', 'A precise policy field is required for planning.',
        )
        rows.append(('context_expansion_recorded', expansion.returncode == 0 and (task / 'context/expansions.jsonl').is_file()))

        checks = run(project, 'run_checks.py', '--task', task)
        receipt = json.loads((task / 'evidence/machine/check-receipt.json').read_text(encoding='utf-8'))
        log = task / 'evidence/machine/logs/criterion-AC-01.stdout.log'
        rows.append(('full_log_persisted', checks.returncode == 0 and log.is_file() and receipt.get('full_logs_persisted') is True))
        rows.append(('compact_success_tail', all(not item.get('stdout_tail') and not item.get('stderr_tail') for item in receipt.get('results', []))))

        compact = run(project, 'task_report.py', '--task', task, '--detail', 'compact')
        full = run(project, 'task_report.py', '--task', task, '--detail', 'full')
        rows.append(('compact_and_full_reports', compact.returncode == 0 and full.returncode == 0 and len(full.stdout) >= len(compact.stdout)))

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
