from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from agentlib import (
    ROOT,
    project_tempdir,
    redact_secrets,
    redact_value,
    safe_command_argv,
    safe_project_path,
)
from self_test import create_task


def rejected(callable_) -> bool:
    try:
        callable_()
    except (ValueError, OSError):
        return True
    return False


def main() -> int:
    rows: list[tuple[str, bool]] = []
    with project_tempdir('security-') as temp_name:
        base = Path(temp_name) / 'allowed'
        outside = Path(temp_name) / 'outside'
        base.mkdir()
        outside.mkdir()
        sentinel = outside / 'sentinel.txt'
        sentinel.write_text('SAFE\n', encoding='utf-8')

        rows.append(('traversal_rejected', rejected(
            lambda: safe_project_path('../outside/sentinel.txt', base=base)
        )))
        rows.append(('absolute_escape_rejected', rejected(
            lambda: safe_project_path(outside / 'sentinel.txt', base=base)
        )))
        rows.append(('windows_drive_rejected', rejected(
            lambda: safe_project_path('C:\\outside\\payload', base=base, allow_missing=True)
        )))
        rows.append(('unc_rejected', rejected(
            lambda: safe_project_path('\\\\server\\share\\payload', base=base, allow_missing=True)
        )))

        link = base / 'escape-link'
        reparse_tested = False
        junction_tested = False
        try:
            os.symlink(outside, link, target_is_directory=True)
            reparse_tested = True
        except OSError:
            pass
        if reparse_tested:
            rows.append((
                'symlink_or_junction_escape_rejected',
                rejected(
                    lambda: safe_project_path(
                        link / 'sentinel.txt', base=base
                    )
                ),
            ))
            if link.is_symlink():
                link.unlink()
            else:
                os.rmdir(link)
        if os.name == 'nt':
            junction = base / 'escape-junction'
            created = subprocess.run(
                ['cmd', '/c', 'mklink', '/J', str(junction), str(outside)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                shell=False,
            )
            junction_tested = created.returncode == 0 and junction.exists()
            if junction_tested:
                rows.append((
                    'windows_junction_escape_rejected',
                    rejected(
                        lambda: safe_project_path(
                            junction / 'sentinel.txt', base=base
                        )
                    ),
                ))
                os.rmdir(junction)
        rows.append(('outside_sentinel_unchanged', sentinel.read_text(encoding='utf-8') == 'SAFE\n'))

    malicious = (
        'python ok.py & del important.txt',
        'python ok.py; rm -rf .',
        'python ok.py | powershell -Command bad',
        'powershell -Command Remove-Item x',
        'cmd /c del x',
        'rm -rf .',
        'python -c "import shutil; shutil.rmtree(\'src\')"',
        'node -e "require(\'fs\').rmSync(\'src\',{recursive:true})"',
    )
    for index, command in enumerate(malicious, 1):
        rows.append((f'command_injection_{index}_rejected', rejected(
            lambda command=command: safe_command_argv(command)
        )))
    rows.append(('safe_argv_accepted', safe_command_argv(
        'python -B scripts/system_audit.py --strict'
    )[0] == 'python'))
    rows.append((
        'path_qualified_shadow_executable_rejected',
        rejected(
            lambda: safe_command_argv(
                '.\\python.exe destructive_repository_script.py'
            )
        ),
    ))

    canaries = (
        'Authorization: Bearer top-secret-token',
        'OPENAI_API_KEY=sk-1234567890abcdefghijklmnop',
        'PASSWORD=never-store-this',
        '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
        'ghp_1234567890abcdefghijklmnopqrst',
        'AKIA1234567890ABCDEF',
        'eyJabcdefghijk.abcdefghijkl.abcdefghijkl',
        'postgres://user:password@example.invalid/db',
    )
    redacted = redact_secrets('\n'.join(canaries))
    rows.append(('secret_canaries_redacted', all(
        token not in redacted
        for token in (
            'top-secret-token', 'sk-1234567890', 'never-store-this',
            '\nabc\n', 'ghp_1234567890', 'AKIA1234567890ABCDEF',
            'eyJabcdefghijk', 'user:password',
        )
    )))
    recursive = redact_value({
        'command_argv': ['tool', 'PASSWORD=hidden-value'],
        'nested': {'token': 'ghp_1234567890abcdefghijklmnopqrst'},
    })
    rows.append((
        'recursive_receipt_redaction',
        'hidden-value' not in json.dumps(recursive)
        and 'ghp_1234567890' not in json.dumps(recursive),
    ))

    with project_tempdir('security-receipt-') as temp_name:
        project = Path(temp_name) / 'project'
        shutil.copytree(
            ROOT, project,
            ignore=shutil.ignore_patterns(
                'migration-backups', 'source-evidence', 'test-runs',
                '__pycache__', '*.pyc', '*.pyo', '.git',
                '.runtime-test-runs',
            ),
        )
        task = create_task(project, 'TASK-941')
        emitter = project / 'scripts/emit-test-canary.py'
        emitter.write_text(
            'import sys\n'
            'print("ghp_1234567890abcdefghijklmnopqrst")\n'
            'print("PASSWORD=persisted-secret-value", file=sys.stderr)\n',
            encoding='utf-8',
        )
        contract = json.loads((task / 'contract.json').read_text(encoding='utf-8'))
        contract['criteria'][0]['verification']['command'] = (
            'python -B scripts/emit-test-canary.py '
            'COOKIE=session-secret-value'
        )
        (task / 'contract.json').write_text(
            json.dumps(contract, ensure_ascii=False, indent=2) + '\n',
            encoding='utf-8',
        )
        lock = subprocess.run(
            [sys.executable, '-B', 'scripts/lock_task.py', str(task)],
            cwd=project, capture_output=True, text=True,
            encoding='utf-8', errors='replace', shell=False,
        )
        checked = subprocess.run(
            [sys.executable, '-B', 'scripts/run_checks.py', '--task', str(task)],
            cwd=project, capture_output=True, text=True,
            encoding='utf-8', errors='replace', shell=False,
        )
        persisted = checked.stdout + checked.stderr
        for path in (task / 'evidence').rglob('*'):
            if path.is_file():
                persisted += path.read_text(encoding='utf-8', errors='replace')
        persisted += (task / 'state.json').read_text(encoding='utf-8')
        rows.append((
            'run_checks_persists_no_secret_canaries',
            lock.returncode == 0
            and checked.returncode == 0
            and all(token not in persisted for token in (
                'ghp_1234567890', 'persisted-secret-value',
                'session-secret-value',
            )),
        ))

    failures = [name for name, passed in rows if not passed]
    print(json.dumps({
        'verdict': 'PASSED' if not failures else 'FAILED',
        'scenarios': len(rows),
        'results': [{'id': name, 'passed': passed} for name, passed in rows],
        'failures': failures,
        'reparse_test_skipped': not reparse_tested,
        'windows_junction_tested': junction_tested,
        'isolated_copy': True,
    }, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == '__main__':
    raise SystemExit(main())
