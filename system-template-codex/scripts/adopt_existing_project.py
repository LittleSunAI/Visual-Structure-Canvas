from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

from agentlib import (
    ROOT,
    atomic_write_bytes,
    brief_hash,
    contract_hash,
    read_json,
    redact_secrets,
    resolve_active_spec,
    resolve_active_task,
    safe_project_path,
    safe_task_path,
    sha256_file,
    update_state,
    write_json,
)


SPEC_CONTENT_FILES = [
    'source.md',
    'overview.md',
    'requirements.json',
    'gaps.json',
    'task-map.json',
    'system-impact.md',
    'test-strategy.md',
    'decisions.md',
]


def run(script: str, *args: object) -> subprocess.CompletedProcess:
    return subprocess.run(
        [
            sys.executable,
            '-B',
            str(ROOT / 'scripts' / script),
            *map(str, args),
        ],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=90,
    )


def backup(paths: list[Path], destination: Path) -> list[dict]:
    records = []
    for path in paths:
        path = safe_project_path(path, allow_missing=not path.exists())
        record = {
            'target': path.relative_to(ROOT).as_posix(),
            'original_exists': path.exists(),
            'original_sha256': sha256_file(path) if path.exists() else None,
            'backup': None,
        }
        if path.exists():
            target = destination / path.name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, target)
            if sha256_file(path) != sha256_file(target):
                raise RuntimeError(f'backup verification failed: {path}')
            record['backup'] = target.relative_to(ROOT).as_posix()
        records.append(record)
    return records


def rollback(records: list[dict]) -> tuple[bool, list[str]]:
    errors = []
    for record in reversed(records):
        try:
            target = safe_project_path(record['target'], allow_missing=True)
            if record['original_exists']:
                saved = safe_project_path(record['backup'])
                atomic_write_bytes(target, saved.read_bytes())
                if sha256_file(target) != record['original_sha256']:
                    raise RuntimeError(f'rollback hash mismatch: {target}')
            elif target.exists():
                target.unlink()
                if target.exists():
                    raise RuntimeError(f'rollback could not remove: {target}')
        except Exception as exc:
            errors.append(str(exc))
    return not errors, errors


def spec_status(spec: Path) -> dict:
    try:
        lock_path = safe_project_path(
            spec / 'spec-lock.json', base=spec, allow_missing=True
        )
    except ValueError as exc:
        return {
            'id': spec.name, 'status': 'INVALID_LOCK',
            'safe_metadata_relock': False, 'error': str(exc),
            'changed_content': [],
        }
    if not lock_path.exists():
        return {
            'id': spec.name,
            'status': 'UNLOCKED',
            'safe_metadata_relock': False,
            'changed_content': [],
        }

    try:
        lock = read_json(lock_path)
    except Exception as exc:
        return {
            'id': spec.name,
            'status': 'INVALID_LOCK',
            'safe_metadata_relock': False,
            'error': str(exc),
            'changed_content': [],
        }

    changed = []
    missing = []
    invalid_paths = []
    for name in SPEC_CONTENT_FILES:
        try:
            path = safe_project_path(
                spec / name, base=spec, allow_missing=True
            )
        except ValueError:
            invalid_paths.append(name)
            continue
        expected = lock.get('files', {}).get(name)
        if not path.exists():
            missing.append(name)
        elif expected != sha256_file(path):
            changed.append(name)

    try:
        routing = safe_project_path(
            spec / 'routing.json', base=spec, allow_missing=True
        )
    except ValueError:
        invalid_paths.append('routing.json')
        routing = spec / '__invalid-routing__'
    routing_stale = (
        not routing.exists()
        or lock.get('files', {}).get('routing.json')
        != sha256_file(routing)
    )

    safe = not changed and not missing and not invalid_paths and routing_stale
    return {
        'id': spec.name,
        'status': (
            'SAFE_METADATA_RELOCK_REQUIRED'
            if safe
            else (
                'LOCK_VALID'
                if not changed and not missing and not routing_stale
                else ('INVALID_LOCK' if invalid_paths else 'CONTENT_CHANGED')
            )
        ),
        'safe_metadata_relock': safe,
        'changed_content': changed,
        'missing_content': missing,
        'invalid_paths': invalid_paths,
        'routing_stale': routing_stale,
    }


def task_status(task: Path) -> dict:
    try:
        lock_path = safe_project_path(
            task / 'plan-lock.json', base=task, allow_missing=True
        )
    except ValueError as exc:
        return {
            'id': task.name, 'status': 'INVALID_LOCK',
            'safe_control_plane_relock': False, 'error': str(exc),
        }
    if not lock_path.exists():
        return {
            'id': task.name,
            'status': 'UNLOCKED',
            'safe_control_plane_relock': False,
        }

    try:
        lock = read_json(lock_path)
        contract_path = safe_project_path(
            task / 'contract.json', base=task
        )
        safe_project_path(task / 'brief.md', base=task)
        contract = read_json(contract_path)
    except Exception as exc:
        return {
            'id': task.name,
            'status': 'INVALID_LOCK',
            'safe_control_plane_relock': False,
            'error': str(exc),
        }

    brief_changed = lock.get('brief_sha256') != brief_hash(task)
    contract_changed = (
        lock.get('contract_sha256') != contract_hash(task)
    )
    reference_changes = []
    invalid_reference_paths = []
    for rel, expected in lock.get('reference_files', {}).items():
        try:
            path = safe_task_path(task, str(rel))
        except ValueError:
            path = None
        if path is None:
            invalid_reference_paths.append(rel)
        elif not path.exists() or sha256_file(path) != expected:
            reference_changes.append(rel)

    control_changes = []
    invalid_control_paths = []
    for rel, expected in lock.get('control_files', {}).items():
        try:
            path = safe_project_path(str(rel))
        except ValueError:
            path = None
        if path is None:
            invalid_control_paths.append(rel)
        elif not path.exists() or sha256_file(path) != expected:
            control_changes.append(rel)

    safe = (
        not brief_changed
        and not contract_changed
        and not reference_changes
        and not invalid_reference_paths
        and not invalid_control_paths
        and bool(control_changes)
    )
    valid = (
        not brief_changed
        and not contract_changed
        and not reference_changes
        and not invalid_reference_paths
        and not invalid_control_paths
        and not control_changes
    )
    evidence_exists = (
        (task / 'final-verdict.json').exists()
        or (
            (task / 'evidence').exists()
            and any(
                path.is_file()
                for path in (task / 'evidence').rglob('*')
            )
        )
    )

    return {
        'id': task.name,
        'status': (
            'SAFE_CONTROL_PLANE_RELOCK_REQUIRED'
            if safe
            else (
                'LOCK_VALID' if valid
                else (
                    'INVALID_LOCK'
                    if invalid_reference_paths or invalid_control_paths
                    else 'CONTENT_CHANGED'
                )
            )
        ),
        'safe_control_plane_relock': safe,
        'brief_changed': brief_changed,
        'contract_changed': contract_changed,
        'reference_changes': reference_changes,
        'invalid_reference_paths': invalid_reference_paths,
        'invalid_control_paths': invalid_control_paths,
        'control_changes_count': len(control_changes),
        'evidence_exists': evidence_exists,
        'contract': contract,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--report', type=Path)
    parser.add_argument('--fail-after', type=int, help=argparse.SUPPRESS)
    args = parser.parse_args()

    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    backup_root = ROOT / 'docs/migration-backups' / stamp
    spec_rows = []
    task_rows = []
    errors = []
    transaction_records: list[dict] = []
    rollback_verified = None
    rollback_errors: list[str] = []

    specs_root = ROOT / 'docs/specs/active'
    if specs_root.exists():
        for spec in sorted(specs_root.iterdir()):
            if not spec.is_dir():
                continue
            spec = resolve_active_spec(spec)
            row = spec_status(spec)
            row['backup_files'] = []
            row['applied'] = False
            row['_path'] = spec
            spec_rows.append(row)

    tasks_root = ROOT / 'docs/tasks/active'
    if tasks_root.exists():
        for task in sorted(tasks_root.iterdir()):
            if not task.is_dir():
                continue
            task = resolve_active_task(task)
            row = task_status(task)
            contract = row.pop('contract', {})
            row['backup_files'] = []
            row['applied'] = False
            row['_path'] = task
            row['_contract'] = contract
            if row.get('status') == 'UNLOCKED' and contract:
                row['note'] = (
                    'The TASK remains unlocked and must pass the normal '
                    'planning gate before implementation.'
                )
            task_rows.append(row)

    unsafe_specs = [
        row['id'] for row in spec_rows
        if row.get('status') in {'CONTENT_CHANGED', 'INVALID_LOCK'}
    ]
    unsafe_tasks = [
        row['id'] for row in task_rows
        if row.get('status') in {'CONTENT_CHANGED', 'INVALID_LOCK'}
    ]

    candidates = [
        ('spec', row) for row in spec_rows
        if row.get('safe_metadata_relock')
    ] + [
        ('task', row) for row in task_rows
        if row.get('safe_control_plane_relock')
    ]

    if args.apply and not unsafe_specs and not unsafe_tasks:
        try:
            applied_count = 0
            for kind, row in candidates:
                folder = row['_path']
                names = (
                    ('spec-lock.json', 'routing.json', 'state.json')
                    if kind == 'spec'
                    else ('plan-lock.json', 'routing.json', 'state.json')
                )
                records = backup(
                    [folder / name for name in names],
                    backup_root / f'{kind}s' / folder.name,
                )
                row['backup_files'] = records
                transaction_records.extend(records)

            for kind, row in candidates:
                folder = row['_path']
                if kind == 'spec':
                    routed = run('route_work.py', '--spec', folder)
                    gated = run('spec_gate.py', folder, '--phase', 'ready')
                    locked = run('lock_spec.py', folder, '--force')
                    commands = {
                        'routing': routed,
                        'gate': gated,
                        'lock': locked,
                    }
                else:
                    gated = run('task_gate.py', folder, '--phase', 'plan')
                    locked = run('lock_task.py', folder, '--force')
                    commands = {'gate': gated, 'lock': locked}

                failed = {
                    name: redact_secrets(result.stderr or result.stdout)
                    for name, result in commands.items()
                    if result.returncode != 0
                }
                if failed:
                    errors.append({'object': row['id'], **failed})
                    raise RuntimeError(f'{row["id"]} relock failed')

                row['applied'] = True
                applied_count += 1
                if kind == 'task' and row.get('evidence_exists'):
                    update_state(
                        folder,
                        'verification_revalidation_required',
                        verification_level_previous=read_json(
                            folder / 'routing.json'
                        ).get('verification_level'),
                        last_error=(
                            'control plane changed; fresh evidence and '
                            'reviews are required'
                        ),
                    )
                if args.fail_after and applied_count >= args.fail_after:
                    raise RuntimeError('injected adoption transaction failure')
        except Exception as exc:
            if not errors:
                errors.append({'transaction': redact_secrets(str(exc))})
            rollback_verified, rollback_errors = rollback(transaction_records)
            for _, row in candidates:
                row['applied'] = False
            if not rollback_verified:
                errors.append({'rollback_errors': rollback_errors})
    elif args.apply and (unsafe_specs or unsafe_tasks):
        errors.append({
            'transaction': 'batch not started because unsafe active locks exist'
        })

    for row in (*spec_rows, *task_rows):
        row.pop('_path', None)
        row.pop('_contract', None)

    verdict = (
        'MIGRATION_CHANGES_REQUIRED'
        if errors or unsafe_specs or unsafe_tasks
        else 'MIGRATION_READY'
    )

    report = {
        'schema_version': 2,
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'mode': 'apply' if args.apply else 'dry-run',
        'verdict': verdict,
        'transactional_batch': True,
        'rollback_verified': rollback_verified,
        'rollback_errors': rollback_errors,
        'specs': spec_rows,
        'tasks': task_rows,
        'unsafe_specs': unsafe_specs,
        'unsafe_tasks': unsafe_tasks,
        'errors': errors,
        'backup_root': (
            backup_root.relative_to(ROOT).as_posix()
            if backup_root.exists()
            else None
        ),
        'invariants': [
            'No product source file is deleted.',
            'Completed SPEC/TASK are untouched.',
            'Brief, contract and visual references must match the old lock.',
            'Only routing and control-plane lock metadata may be reissued.',
            'Existing evidence requires fresh revalidation.',
            'The active relock batch commits entirely or rolls back entirely.',
        ],
    }
    if args.report:
        out = safe_project_path(args.report, allow_missing=True)
        write_json(out, report)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if verdict == 'MIGRATION_READY' else 1

if __name__ == '__main__':
    raise SystemExit(main())
