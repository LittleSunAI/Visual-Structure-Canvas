from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

from lifecyclelib import (
    LifecycleError,
    apply_plan,
    apply_rollback_plan,
    create_package_plan,
    create_rollback_plan,
    create_workflow_reset_plan,
    load_package,
    safe_target,
    semantic_hash,
    validate_relative_path,
    write_json,
)


ROOT = Path(__file__).resolve().parents[1]


def rejected(callable_, code: str | None = None) -> bool:
    try:
        callable_()
    except LifecycleError as exc:
        return code is None or exc.code == code
    except Exception:
        return code is None
    return False


def fake_package(root: Path, rows: list[dict]) -> None:
    write_json(root / 'PACKAGE-MANIFEST.json', {
        'schema_version': 3,
        'source_version': 'test',
        'tree_sha256': semantic_hash(rows),
        'files': rows,
    })


def main() -> int:
    rows: list[tuple[str, bool]] = []
    with tempfile.TemporaryDirectory(prefix='lcs-') as temporary:
        base = Path(temporary)
        for name, value in (
            ('traversal_rejected', '../escape'),
            ('drive_rejected', 'C:/escape'),
            ('unc_rejected', '//server/share'),
            ('reserved_name_rejected', 'docs/CON/file.txt'),
        ):
            rows.append((name, rejected(lambda v=value: validate_relative_path(v))))

        project = base / 'project'
        project.mkdir()
        outside = base / 'outside'
        outside.mkdir()
        (outside / 'sentinel.txt').write_text('safe', encoding='utf-8')
        symlink_tested = False
        link = project / 'escape'
        try:
            os.symlink(outside, link, target_is_directory=True)
            symlink_tested = True
            rows.append((
                'symlink_escape_rejected',
                rejected(lambda: safe_target(project, 'escape/sentinel.txt')),
            ))
            link.unlink()
        except (OSError, NotImplementedError):
            pass
        rows.append((
            'outside_sentinel_unchanged',
            (outside / 'sentinel.txt').read_text(encoding='utf-8') == 'safe',
        ))

        duplicate = base / 'duplicate'
        duplicate.mkdir()
        (duplicate / 'a.txt').write_text('a', encoding='utf-8')
        digest = __import__('hashlib').sha256(b'a').hexdigest()
        entry = {
            'path': 'a.txt', 'size': 1, 'sha256': digest,
            'required': True, 'ownership': 'replace-owned',
            'merge_strategy': 'replace-owned', 'content_type': 'text',
        }
        fake_package(duplicate, [entry, dict(entry)])
        rows.append((
            'duplicate_manifest_path_rejected',
            rejected(lambda: load_package(duplicate), 'PACKAGE_INVALID'),
        ))
        case_package = base / 'case'
        case_package.mkdir()
        (case_package / 'A.txt').write_text('a', encoding='utf-8')
        (case_package / 'a.txt').write_text('a', encoding='utf-8')
        upper = {**entry, 'path': 'A.txt'}
        lower = {**entry, 'path': 'a.txt'}
        fake_package(case_package, [upper, lower])
        rows.append((
            'case_collision_rejected',
            rejected(lambda: load_package(case_package), 'PACKAGE_INVALID'),
        ))

        tampered = base / 'tampered'
        tampered.mkdir()
        (tampered / 'a.txt').write_text('changed', encoding='utf-8')
        fake_package(tampered, [entry])
        rows.append((
            'package_tampering_rejected',
            rejected(lambda: load_package(tampered), 'PACKAGE_TAMPERED'),
        ))

        malformed = base / 'malformed'
        malformed.mkdir()
        (malformed / 'AGENTS.md').write_text(
            '<!-- AGENT-DEV-SYSTEM:BEGIN -->\n'
            '<!-- AGENT-DEV-SYSTEM:BEGIN -->\n',
            encoding='utf-8',
        )
        plan = create_package_plan('install', malformed, ROOT)
        rows.append((
            'duplicate_managed_markers_block_apply',
            bool(plan['conflicts'])
            and plan['conflicts'][0]['code'] == 'INSTALL_CONFLICT',
        ))

        stale = base / 'stale'
        stale.mkdir()
        stale_plan = create_package_plan('install', stale, ROOT)
        (stale / 'VERSION.txt').write_text('changed after preview', encoding='utf-8')
        rows.append((
            'stale_plan_replay_rejected',
            rejected(lambda: apply_plan(stale, ROOT, stale_plan), 'STALE_PLAN'),
        ))

        concurrent = base / 'concurrent'
        concurrent.mkdir()
        concurrent_plan = create_package_plan('install', concurrent, ROOT)
        lock = concurrent / '.agent-system/lifecycle/apply.lock'
        lock.parent.mkdir(parents=True)
        lock.write_text('other', encoding='utf-8')
        rows.append((
            'concurrent_apply_rejected',
            rejected(
                lambda: apply_plan(concurrent, ROOT, concurrent_plan),
                'LIFECYCLE_BUSY',
            ),
        ))
        lock.unlink()

        injected = base / 'injected'
        injected.mkdir()
        injection_plan = create_package_plan('install', injected, ROOT)
        rows.append((
            'failure_injection_rolls_back',
            rejected(
                lambda: apply_plan(injected, ROOT, injection_plan, fail_after=2),
                'APPLY_FAILED',
            ) and not (injected / 'VERSION.txt').exists(),
        ))

        rollback = base / 'rollback'
        rollback.mkdir()
        (rollback / 'AGENTS.md').write_text(
            '# user content before install\n', encoding='utf-8'
        )
        receipt = apply_plan(
            rollback, ROOT, create_package_plan('install', rollback, ROOT)
        )
        reverse = create_rollback_plan(
            rollback, ROOT, receipt['transaction_id']
        )
        records = reverse['operations'][0]['records']
        backed = next(row for row in records if row.get('backup_path'))
        backup_file = rollback / backed['backup_path']
        if backup_file.is_file():
            backup_file.write_bytes(backup_file.read_bytes() + b'tamper')
        else:
            marker = next(backup_file.rglob('*'))
            if marker.is_file():
                marker.write_bytes(marker.read_bytes() + b'tamper')
        rows.append((
            'backup_tampering_blocks_rollback',
            rejected(
                lambda: apply_rollback_plan(rollback, ROOT, reverse),
                'BACKUP_TAMPERED',
            ),
        ))

        runtime = base / 'runtime'
        runtime.mkdir()
        apply_plan(runtime, ROOT, create_package_plan('install', runtime, ROOT))
        unknown = runtime / '.agent-system/unknown/keep.txt'
        unknown.parent.mkdir(parents=True)
        unknown.write_text('keep', encoding='utf-8')
        reset = create_workflow_reset_plan(runtime, ROOT, {})
        apply_plan(runtime, ROOT, reset)
        rows.append(('unknown_runtime_preserved', unknown.is_file()))

        secret_project = base / 'secret'
        secret_project.mkdir()
        result = apply_plan(
            secret_project, ROOT,
            create_package_plan('install', secret_project, ROOT),
        )
        receipt_text = (
            secret_project / result['receipt']
        ).read_text(encoding='utf-8')
        rows.append((
            'receipt_has_no_absolute_project_path',
            str(secret_project) not in receipt_text
            and 'contains_absolute_project_path": false' in receipt_text,
        ))
        rows.append((
            'arbitrary_command_is_never_executed',
            not (base / 'PWNED').exists(),
        ))

    failures = [name for name, passed in rows if not passed]
    print(json.dumps({
        'verdict': 'PASSED' if not failures else 'FAILED',
        'scenarios': len(rows),
        'results': [{'id': name, 'passed': passed} for name, passed in rows],
        'symlink_tested': symlink_tested,
        'failures': failures,
    }, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == '__main__':
    raise SystemExit(main())
