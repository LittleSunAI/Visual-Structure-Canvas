from __future__ import annotations

import argparse
import json
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path

from agentlib import (
    ROOT,
    canonical_json,
    read_json,
    safe_project_path,
    sha256_bytes,
    sha256_file,
    write_json,
)


ROOT_ONLY = ('.opencode', 'opencode.json')
LEGACY = (
    '.github/agents',
    '.github/prompts',
    '.github/instructions',
    '.github/skills',
    '.github/copilot-instructions.md',
)
CACHE_DIRS = {'.pytest_cache', '.mypy_cache', '.ruff_cache', '__pycache__'}
CACHE_SUFFIXES = {'.pyc', '.pyo'}


def tree_hash(path: Path) -> tuple[str, int]:
    if path.is_file():
        return sha256_file(path), path.stat().st_size
    rows = []
    total = 0
    for base, dirs, files in os.walk(path, followlinks=False):
        base_path = Path(base)
        for name in list(dirs):
            safe_project_path(base_path / name)
        for name in sorted(files):
            item = safe_project_path(base_path / name)
            rel = item.relative_to(path).as_posix()
            size = item.stat().st_size
            total += size
            rows.append((rel, sha256_file(item), size))
    return sha256_bytes(canonical_json(rows)), total


def candidates() -> list[dict]:
    paths: set[Path] = set()
    for rel in (*ROOT_ONLY, *LEGACY):
        path = ROOT / rel
        if path.exists():
            paths.add(safe_project_path(path))
    for base, dirs, files in os.walk(ROOT, topdown=True, followlinks=False):
        base_path = Path(base)
        try:
            base_path.relative_to(ROOT / 'docs' / 'migration-backups')
            inside_backups = True
        except ValueError:
            inside_backups = False
        if inside_backups:
            dirs[:] = []
            continue
        for name in list(dirs):
            path = base_path / name
            if name in CACHE_DIRS:
                paths.add(safe_project_path(path))
                dirs.remove(name)
        for name in files:
            path = base_path / name
            if path.suffix.lower() in CACHE_SUFFIXES:
                paths.add(safe_project_path(path))
    rows = []
    for path in sorted(paths, key=lambda item: item.as_posix()):
        digest, size = tree_hash(path)
        rows.append({
            'path': path.relative_to(ROOT).as_posix(),
            'type': 'directory' if path.is_dir() else 'file',
            'sha256': digest,
            'size': size,
            'reparse': False,
        })
    return rows


def latest_backup() -> Path | None:
    base = ROOT / 'docs' / 'migration-backups'
    items = sorted(base.glob('codex-native-*'), reverse=True) if base.exists() else []
    return items[0] if items else None


def verify_backup(path: Path) -> dict:
    path = safe_project_path(path)
    manifest_path = path / 'MANIFEST.json'
    manifest = read_json(manifest_path)
    if Path(manifest.get('project_root', '')).resolve() != ROOT.resolve():
        raise ValueError('backup belongs to another project root')
    snapshot = manifest.get('complete_control_plane_snapshot', {})
    if snapshot.get('verified') is not True:
        raise ValueError('complete control-plane snapshot is not verified')
    rows = manifest.get('saved_files', [])
    if not isinstance(rows, list) or not rows:
        raise ValueError('backup manifest has no saved_files')
    expected_paths = set()
    for row in rows:
        rel = Path(str(row.get('path', '')))
        if rel.is_absolute() or '..' in rel.parts:
            raise ValueError(f'unsafe backup manifest path: {rel}')
        item = safe_project_path(path / rel)
        try:
            item.relative_to(path)
        except ValueError as exc:
            raise ValueError(f'backup entry escapes backup root: {rel}') from exc
        normalized = rel.as_posix()
        if normalized in expected_paths:
            raise ValueError(f'duplicate backup manifest path: {normalized}')
        expected_paths.add(normalized)
        if (
            not item.is_file()
            or item.stat().st_size != row.get('size')
            or sha256_file(item) != row.get('sha256')
        ):
            raise ValueError(f'backup entry is missing or tampered: {row.get("path")}')
    actual_paths = {
        item.relative_to(path).as_posix()
        for item in path.rglob('*')
        if item.is_file() and item.name != 'MANIFEST.json'
    }
    if actual_paths != expected_paths:
        missing = sorted(expected_paths - actual_paths)
        unexpected = sorted(actual_paths - expected_paths)
        raise ValueError(
            f'backup inventory mismatch: missing={missing[:3]}, '
            f'unexpected={unexpected[:3]}'
        )
    snapshot_root = path / str(snapshot.get('path', ''))
    if not snapshot_root.is_dir():
        raise ValueError('complete control-plane snapshot directory is missing')
    snapshot_count = sum(1 for item in snapshot_root.rglob('*') if item.is_file())
    if snapshot_count != snapshot.get('file_count'):
        raise ValueError('complete snapshot file_count mismatch')
    if not manifest.get('rollback_instructions'):
        raise ValueError('rollback instructions are missing')
    return manifest


def build_plan() -> dict:
    rows = candidates()
    body = {
        'schema_version': 1,
        'project_root': str(ROOT),
        'targets': rows,
    }
    return {
        **body,
        'plan_digest': sha256_bytes(canonical_json(body)),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply-plan')
    parser.add_argument('--backup', type=Path)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--fail-after', type=int, help=argparse.SUPPRESS)
    parser.add_argument('--fail-rollback-after', type=int, help=argparse.SUPPRESS)
    args = parser.parse_args()

    plan = build_plan()
    removed = []
    attempted = []
    restored = []
    rollback_errors = []
    rollback_verified = None
    staging_cleanup_warning = None
    errors = []
    backup = args.backup.resolve() if args.backup else latest_backup()

    if args.apply_plan:
        if args.apply_plan != plan['plan_digest']:
            errors.append('apply-plan digest does not match the current target set')
        elif backup is None:
            errors.append('verified backup is required before cleanup')
        else:
            staging = safe_project_path(
                ROOT / 'artifacts' / 'migration-rollback' / plan['plan_digest'],
                allow_missing=True,
            )
            try:
                verify_backup(backup)
                if staging.exists():
                    raise ValueError('migration rollback staging already exists')
                staging.mkdir(parents=True)
                for row in plan['targets']:
                    target = safe_project_path(row['path'])
                    backup_candidate = (
                        backup / 'full-control-plane' / row['path']
                    )
                    direct_candidate = backup / row['path']
                    is_cache = (
                        target.name in CACHE_DIRS
                        or target.suffix.lower() in CACHE_SUFFIXES
                    )
                    if (
                        not is_cache
                        and not backup_candidate.exists()
                        and not direct_candidate.exists()
                    ):
                        raise ValueError(
                            f'target is not recoverable from backup: {row["path"]}'
                        )
                    current_hash, _ = tree_hash(target)
                    if current_hash != row['sha256']:
                        raise ValueError(f'target changed after planning: {row["path"]}')
                    target = safe_project_path(row['path'])
                    current_hash, _ = tree_hash(target)
                    if current_hash != row['sha256']:
                        raise ValueError(
                            f'target identity changed before removal: {row["path"]}'
                        )
                    staged = safe_project_path(
                        staging / row['path'],
                        base=staging,
                        allow_missing=True,
                    )
                    staged.parent.mkdir(parents=True, exist_ok=True)
                    os.replace(target, staged)
                    attempted.append(row['path'])
                    removed.append(row['path'])
                    if args.fail_after and len(removed) >= args.fail_after:
                        raise RuntimeError('injected migration failure')
                try:
                    shutil.rmtree(staging)
                except Exception as cleanup_exc:
                    staging_cleanup_warning = (
                        'targets were removed, but rollback staging cleanup '
                        f'is incomplete: {cleanup_exc}'
                    )
            except Exception as exc:
                errors.append(str(exc))
                by_path = {row['path']: row for row in plan['targets']}
                for rel in reversed(attempted):
                    try:
                        staged = safe_project_path(
                            staging / rel,
                            base=staging,
                        )
                        target = safe_project_path(rel, allow_missing=True)
                        if target.exists():
                            raise RuntimeError(
                                f'rollback target unexpectedly exists: {rel}'
                            )
                        target.parent.mkdir(parents=True, exist_ok=True)
                        os.replace(staged, target)
                        digest, _ = tree_hash(target)
                        if digest != by_path[rel]['sha256']:
                            raise RuntimeError(
                                f'rollback hash mismatch: {rel}'
                            )
                        restored.append(rel)
                        if (
                            args.fail_rollback_after
                            and len(restored) >= args.fail_rollback_after
                        ):
                            raise RuntimeError('injected rollback failure')
                    except Exception as rollback_exc:
                        rollback_errors.append(str(rollback_exc))
                rollback_verified = (
                    not rollback_errors
                    and set(restored) == set(attempted)
                )
                removed = [
                    rel for rel in attempted
                    if not (ROOT / rel).exists()
                ]
                if restored:
                    errors.append(
                        'automatic rollback restored: ' + ', '.join(restored)
                    )
                if rollback_verified and staging.exists():
                    shutil.rmtree(staging)

    result = {
        **plan,
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'mode': 'apply' if args.apply_plan else 'dry-run',
        'backup': (
            backup.relative_to(ROOT).as_posix()
            if backup and backup.is_relative_to(ROOT)
            else None
        ),
        'removed': removed,
        'attempted': attempted,
        'restored': restored,
        'rollback_verified': rollback_verified,
        'rollback_errors': rollback_errors,
        'staging_cleanup_warning': staging_cleanup_warning,
        'errors': errors,
    }
    if args.report:
        report = safe_project_path(args.report, allow_missing=True)
        write_json(report, result)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


if __name__ == '__main__':
    raise SystemExit(main())
