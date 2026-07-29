from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

from agentlib import ROOT, project_tempdir


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(project: Path, *args: object) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, '-B', 'scripts/prepare_codex_migration.py', *map(str, args)],
        cwd=project,
        capture_output=True,
        text=True,
        timeout=90,
    )


def make_backup(project: Path, sources: list[Path]) -> Path:
    backup = project / 'docs/migration-backups/codex-native-test'
    snapshot = backup / 'full-control-plane'
    entries = []
    for source in sources:
        rel = source.relative_to(project)
        target = snapshot / rel
        if source.is_dir():
            shutil.copytree(source, target)
            files = sorted(target.rglob('*'))
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
            files = [target]
        for item in files:
            if not item.is_file():
                continue
            entries.append({
                'path': item.relative_to(backup).as_posix(),
                'sha256': sha(item),
                'size': item.stat().st_size,
            })
    manifest = {
        'timestamp': 'test',
        'project_root': str(project),
        'previous_version': '1.6.0-codex',
        'saved_files': entries,
        'complete_control_plane_snapshot': {
            'path': 'full-control-plane/',
            'file_count': len(entries),
            'verified': True,
        },
        'rollback_instructions': ['restore full-control-plane paths'],
    }
    (backup / 'MANIFEST.json').write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
    )
    return backup


def main() -> int:
    rows: list[tuple[str, bool]] = []
    with project_tempdir('migration-') as temp_name:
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
        product = project / 'src/product.py'
        tests = project / 'tests/test_product.py'
        completed = project / 'docs/tasks/completed/TASK-777/contract.json'
        for path, text in (
            (product, 'VALUE = 42\n'),
            (tests, 'def test_value(): assert 42 == 42\n'),
            (completed, '{"task_id":"TASK-777","completed":true}\n'),
        ):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding='utf-8')
        legacy_prompt = project / '.github/prompts'
        legacy_open = project / '.opencode'
        legacy_prompt.mkdir(parents=True)
        legacy_open.mkdir()
        (legacy_prompt / 'legacy.md').write_text('legacy prompt\n', encoding='utf-8')
        (legacy_open / 'legacy.md').write_text('legacy opencode\n', encoding='utf-8')
        before_legacy_prompt = sha(legacy_prompt / 'legacy.md')
        before_legacy_open = sha(legacy_open / 'legacy.md')
        backup = make_backup(project, [legacy_prompt, legacy_open])

        before = {path.name: sha(path) for path in (product, tests, completed)}
        dry = run(project)
        plan = json.loads(dry.stdout)
        rows.append(('dry_run_is_read_only', dry.returncode == 0 and legacy_prompt.exists() and legacy_open.exists()))

        wrong = run(project, '--apply-plan', '0' * 64, '--backup', backup)
        rows.append(('wrong_plan_digest_rejected', wrong.returncode != 0 and legacy_prompt.exists() and legacy_open.exists()))

        injected = run(
            project, '--apply-plan', plan['plan_digest'], '--backup', backup,
            '--fail-after', '1',
        )
        injected_data = json.loads(injected.stdout)
        rows.append((
            'partial_failure_rolls_back',
            injected.returncode != 0
            and injected_data.get('rollback_verified') is True
            and not injected_data.get('rollback_errors')
            and legacy_prompt.exists()
            and legacy_open.exists()
            and sha(legacy_prompt / 'legacy.md') == before_legacy_prompt
            and sha(legacy_open / 'legacy.md') == before_legacy_open,
        ))

        backup_item = next((backup / 'full-control-plane').rglob('*.md'))
        backup_bytes = backup_item.read_bytes()
        backup_item.write_bytes(backup_bytes + b'tampered')
        current_plan = json.loads(run(project).stdout)
        tampered_backup = run(
            project,
            '--apply-plan', current_plan['plan_digest'],
            '--backup', backup,
        )
        rows.append((
            'tampered_backup_rejected',
            tampered_backup.returncode != 0
            and legacy_prompt.exists()
            and legacy_open.exists(),
        ))
        backup_item.write_bytes(backup_bytes)

        refreshed = json.loads(run(project).stdout)
        applied = run(
            project, '--apply-plan', refreshed['plan_digest'], '--backup', backup,
        )
        rows.append(('verified_cleanup_applies', applied.returncode == 0 and not legacy_prompt.exists() and not legacy_open.exists()))
        after = {path.name: sha(path) for path in (product, tests, completed)}
        rows.append(('product_test_completed_preserved', before == after))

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
