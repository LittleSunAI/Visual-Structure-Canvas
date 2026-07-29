from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from agentlib import ROOT, project_tempdir
from self_test import create_task


def run(project: Path, script: str, *args: object) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, '-B', f'scripts/{script}', *map(str, args)],
        cwd=project,
        capture_output=True,
        text=True,
        encoding='utf-8',
        errors='replace',
        timeout=90,
        shell=False,
    )


def digest(path: Path) -> str | None:
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else None


def control_hashes(task: Path) -> dict[str, str | None]:
    return {
        name: digest(task / name)
        for name in ('plan-lock.json', 'routing.json', 'state.json')
    }


def write_json(path: Path, value: dict) -> None:
    path.write_text(
        json.dumps(value, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
    )


def main() -> int:
    rows: list[tuple[str, bool]] = []
    with project_tempdir('adoption-') as temp_name:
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
        first = create_task(project, 'TASK-911')
        second = create_task(project, 'TASK-912')
        assert run(project, 'lock_task.py', first).returncode == 0
        assert run(project, 'lock_task.py', second).returncode == 0

        with (project / 'AGENTS.md').open('a', encoding='utf-8') as handle:
            handle.write('\n<!-- adoption test control-plane change -->\n')

        (first / 'routing.json').unlink()
        (first / 'state.json').unlink()
        before_first = control_hashes(first)
        before_second = control_hashes(second)
        failed = run(
            project,
            'adopt_existing_project.py',
            '--apply', '--fail-after', '1',
        )
        failed_data = json.loads(failed.stdout)
        rows.append((
            'batch_failure_rolls_back_every_object',
            failed.returncode != 0
            and failed_data.get('rollback_verified') is True
            and control_hashes(first) == before_first
            and control_hashes(second) == before_second,
        ))
        rows.append((
            'new_metadata_removed_on_rollback',
            not (first / 'routing.json').exists()
            and not (first / 'state.json').exists(),
        ))

        applied = run(project, 'adopt_existing_project.py', '--apply')
        rows.append((
            'batch_commit_relocks_all_objects',
            applied.returncode == 0
            and run(project, 'task_gate.py', first, '--phase', 'locked').returncode == 0
            and run(project, 'task_gate.py', second, '--phase', 'locked').returncode == 0,
        ))

        original_lock = json.loads(
            (first / 'plan-lock.json').read_text(encoding='utf-8')
        )
        invalid_control_results = []
        for invalid_path in (
            '../../../../outside.txt',
            'C:\\outside\\control.txt',
            '\\\\server\\share\\control.txt',
        ):
            poisoned = dict(original_lock)
            poisoned['control_files'] = {invalid_path: '0' * 64}
            write_json(first / 'plan-lock.json', poisoned)
            invalid_control_results.append(
                run(project, 'adopt_existing_project.py').returncode != 0
            )
        write_json(first / 'plan-lock.json', original_lock)
        rows.append((
            'unsafe_control_lock_paths_rejected',
            all(invalid_control_results),
        ))

        external_lock = Path(temp_name) / 'external-plan-lock.json'
        external_lock.write_text(
            json.dumps(original_lock, ensure_ascii=False, indent=2) + '\n',
            encoding='utf-8',
        )
        (first / 'plan-lock.json').unlink()
        metadata_symlink_created = False
        try:
            os.symlink(external_lock, first / 'plan-lock.json')
            metadata_symlink_created = True
            metadata_probe = run(project, 'adopt_existing_project.py')
            metadata_result = metadata_probe.returncode != 0
        except OSError:
            metadata_result = False
        finally:
            link = first / 'plan-lock.json'
            if link.is_symlink():
                link.unlink()
            write_json(first / 'plan-lock.json', original_lock)
        if metadata_symlink_created:
            rows.append((
                'metadata_symlink_rejected',
                metadata_result and digest(external_lock) is not None,
            ))

        sentinel = Path(temp_name) / 'outside-sentinel.txt'
        sentinel.write_text('SAFE\n', encoding='utf-8')
        lock = json.loads((first / 'plan-lock.json').read_text(encoding='utf-8'))
        lock['reference_files'] = {'../../../../outside-sentinel.txt': digest(sentinel)}
        write_json(first / 'plan-lock.json', lock)
        unsafe = run(project, 'adopt_existing_project.py')
        rows.append((
            'unsafe_old_lock_path_rejected',
            unsafe.returncode != 0
            and sentinel.read_text(encoding='utf-8') == 'SAFE\n',
        ))

    failures = [name for name, passed in rows if not passed]
    print(json.dumps({
        'verdict': 'PASSED' if not failures else 'FAILED',
        'scenarios': len(rows),
        'results': [{'id': name, 'passed': passed} for name, passed in rows],
        'failures': failures,
        'skipped': (
            [] if metadata_symlink_created
            else ['metadata_symlink_rejected: OS privilege unavailable']
        ),
        'isolated_copy': True,
    }, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == '__main__':
    raise SystemExit(main())
