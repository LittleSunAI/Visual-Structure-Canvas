from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from agentlib import (
    ROOT,
    atomic_write_text,
    brief_hash,
    contract_hash,
    load_config,
    load_quality_exceptions,
    read_json,
    redact_value,
    redact_secrets,
    receipt_hash,
    resolve_active_task,
    safe_command_argv,
    sha256_bytes,
    sha256_file,
    update_state,
    workspace_fingerprint,
    write_json,
)
from task_gate import locked_errors


LEVEL_ORDER = {'none': -1, 'quick': 0, 'standard': 1, 'full': 2}


def platform_command_argv(argv: list[str]) -> list[str]:
    if os.name != 'nt' or not argv:
        return argv
    executable = shutil.which(argv[0])
    if executable is None:
        return argv
    if Path(executable).suffix.lower() not in {'.cmd', '.bat'}:
        return [executable, *argv[1:]]
    return [
        os.environ.get('COMSPEC', 'cmd.exe'),
        '/d',
        '/c',
        'call',
        executable,
        *argv[1:],
    ]


def resolved_level(task: Path, contract: dict) -> str:
    routing = task / 'routing.json'
    if routing.exists():
        level = read_json(routing).get('verification_level')
        if level in LEVEL_ORDER:
            return level
    requested = contract.get('verification_level', 'standard')
    return requested if requested in LEVEL_ORDER else 'standard'


def safe_name(value: str) -> str:
    value = re.sub(r'[^A-Za-z0-9._-]+', '-', value).strip('-')
    return value[:80] or 'check'


def execute(
    command: str,
    *,
    task: Path,
    command_key: str,
    reporting: dict,
) -> dict:
    started = time.monotonic()
    argv = safe_command_argv(command)
    process_argv = platform_command_argv(argv)
    completed = subprocess.run(
        process_argv,
        cwd=ROOT,
        shell=False,
        text=True,
        capture_output=True,
    )
    duration = round(time.monotonic() - started, 3)
    stdout = redact_secrets(completed.stdout or '')
    stderr = redact_secrets(completed.stderr or '')

    logs_dir = task / 'evidence/machine/logs'
    logs_dir.mkdir(parents=True, exist_ok=True)
    stdout_path = logs_dir / f'{safe_name(command_key)}.stdout.log'
    stderr_path = logs_dir / f'{safe_name(command_key)}.stderr.log'

    if reporting.get('persist_full_command_logs', True):
        atomic_write_text(stdout_path, stdout)
        atomic_write_text(stderr_path, stderr)

    passed = completed.returncode == 0
    tail_limit = int(
        reporting.get(
            'success_log_tail_chars' if passed else 'failure_log_tail_chars',
            0 if passed else 3500,
        )
    )
    return {
        'command': redact_secrets(command),
        'command_argv': redact_value(argv),
        'exit_code': completed.returncode,
        'duration_seconds': duration,
        'stdout_sha256': sha256_bytes(
            stdout.encode('utf-8', errors='replace')
        ),
        'stderr_sha256': sha256_bytes(
            stderr.encode('utf-8', errors='replace')
        ),
        'stdout_bytes': len(stdout.encode('utf-8', errors='replace')),
        'stderr_bytes': len(stderr.encode('utf-8', errors='replace')),
        'stdout_tail': stdout[-tail_limit:] if tail_limit else '',
        'stderr_tail': stderr[-tail_limit:] if tail_limit else '',
        'stdout_log': (
            stdout_path.relative_to(ROOT).as_posix()
            if reporting.get('persist_full_command_logs', True)
            else None
        ),
        'stderr_log': (
            stderr_path.relative_to(ROOT).as_posix()
            if reporting.get('persist_full_command_logs', True)
            else None
        ),
        'stdout_log_sha256': (
            sha256_file(stdout_path)
            if reporting.get('persist_full_command_logs', True)
            else None
        ),
        'stderr_log_sha256': (
            sha256_file(stderr_path)
            if reporting.get('persist_full_command_logs', True)
            else None
        ),
        'secrets_redacted': True,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--task', required=True, type=Path)
    args = parser.parse_args()
    task = resolve_active_task(args.task)

    errors = locked_errors(task)
    contract = (
        read_json(task / 'contract.json')
        if (task / 'contract.json').exists()
        else {'criteria': []}
    )
    exceptions, exception_errors = load_quality_exceptions(task, contract)
    errors.extend(exception_errors)
    if errors:
        for error in errors:
            print(f'ERROR: {error}', file=sys.stderr)
        return 2

    config = load_config()
    reporting = config.get('reporting', {})
    level = resolved_level(task, contract)
    if level == 'none':
        payload = {
            'schema_version': 6,
            'generated_at': datetime.now(timezone.utc).isoformat(),
            'task_id': contract['task_id'],
            'brief_sha256': brief_hash(task),
            'contract_sha256': contract_hash(task),
            'source': workspace_fingerprint(ROOT),
            'verification_level': 'none',
            'unique_commands_executed': 0,
            'full_logs_persisted': False,
            'skipped_project_checks': [],
            'quality_exceptions': {},
            'results': [],
            'overall': 'not_run',
            'execution_status': 'executed_unverified',
        }
        payload['receipt_hash'] = receipt_hash(payload)
        out = task / 'evidence/machine/check-receipt.json'
        write_json(out, payload)
        update_state(
            task,
            'executed_unverified',
            verification_level='none',
            last_error=None,
        )
        print(f'No checks selected; saved {out}')
        return 0
    results = []
    cache = {}
    skipped_project_checks = []

    def run_cached(command: str, command_key: str) -> dict:
        if command not in cache:
            cache[command] = execute(
                command,
                task=task,
                command_key=command_key,
                reporting=reporting,
            )
        return dict(cache[command])

    # Every active acceptance criterion is checked at every level.
    # The selected level only controls project-wide checks and review depth.
    for criterion in contract['criteria']:
        verification = criterion['verification']
        if verification['type'] not in {'automated', 'integration'}:
            continue
        cid = criterion['id']
        if cid in exceptions:
            exception = exceptions[cid]
            results.append({
                'criterion_id': cid,
                'type': verification['type'],
                'scope': 'criterion',
                'required': False,
                'passed': None,
                'skipped': True,
                'exception_action': exception['action'],
                'exception_receipt_hash': exception['receipt_hash'],
                'command': verification['command'],
                'exit_code': None,
            })
            print(f"{cid}: {exception['action'].upper()} — command not executed")
            continue

        result = run_cached(
            verification['command'],
            f'criterion-{cid}',
        )
        result.update({
            'criterion_id': cid,
            'type': verification['type'],
            'scope': 'criterion',
            'required': True,
            'passed': result['exit_code'] == 0,
            'skipped': False,
        })
        results.append(result)
        print(
            f"{cid}: exit {result['exit_code']} "
            f"({result['duration_seconds']}s) — "
            f"{redact_secrets(verification['command'])}"
        )

    for check in config.get('checks', []):
        command = str(check.get('command', '')).strip()
        if not command:
            continue
        minimum = check.get('minimum_level', 'standard')
        if minimum not in LEVEL_ORDER:
            minimum = 'standard'
        check_id = str(check.get('id', 'unnamed'))

        if LEVEL_ORDER[minimum] > LEVEL_ORDER[level]:
            skipped_project_checks.append({
                'check_id': check_id,
                'minimum_level': minimum,
                'reason': f'current verification level is {level}',
            })
            print(
                f"{check_id}: skipped "
                f"(requires {minimum}, current {level})"
            )
            continue

        result = run_cached(
            command,
            f'project-{check_id}',
        )
        result.update({
            'check_id': check_id,
            'type': 'project-check',
            'scope': 'project',
            'minimum_level': minimum,
            'required': bool(check.get('required', True)),
            'passed': result['exit_code'] == 0,
            'skipped': False,
        })
        results.append(result)
        print(
            f"{check_id}: exit {result['exit_code']} "
            f"({result['duration_seconds']}s) — {redact_secrets(command)}"
        )

    source = workspace_fingerprint(ROOT)
    overall = 'passed' if all(
        (not result.get('required', True))
        or result.get('passed') is True
        for result in results
    ) else 'failed'
    payload = {
        'schema_version': 6,
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'task_id': contract['task_id'],
        'brief_sha256': brief_hash(task),
        'contract_sha256': contract_hash(task),
        'source': source,
        'verification_level': level,
        'unique_commands_executed': len(cache),
        'full_logs_persisted': bool(
            reporting.get('persist_full_command_logs', True)
        ),
        'skipped_project_checks': skipped_project_checks,
        'quality_exceptions': {
            cid: {
                'action': data['action'],
                'receipt_hash': data['receipt_hash'],
            }
            for cid, data in sorted(exceptions.items())
        },
        'results': results,
        'overall': overall,
    }
    payload = redact_value(payload)
    payload['receipt_hash'] = receipt_hash(payload)
    out = task / 'evidence/machine/check-receipt.json'
    write_json(out, payload)
    update_state(
        task,
        'checks_passed' if overall == 'passed' else 'checks_failed',
        verification_level=level,
        last_error=None if overall == 'passed' else 'machine checks failed',
    )
    print(f'Saved {out}')
    return 0 if overall == 'passed' else 1


if __name__ == '__main__':
    raise SystemExit(main())
