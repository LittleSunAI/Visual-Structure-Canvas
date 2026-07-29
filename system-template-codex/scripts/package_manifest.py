from __future__ import annotations

import argparse
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / 'PACKAGE-MANIFEST.json'
EXCLUDED_PREFIXES = (
    '.git/',
    '.agent-system/',
    '.visual-structure-canvas/',
    'artifacts/test-runs/',
    'artifacts/.runtime-test-runs/',
    'artifacts/model-execution/',
    'artifacts/upgrade-backups/',
    'docs/codex-migration/test-results/',
    'docs/codex-migration/source-evidence/',
    'docs/migration-backups/',
    'docs/codex-migration/system-hashes.json',
    'docs/model-policy/history.jsonl',
    'docs/verification-policy/history.jsonl',
    'docs/agent-system/lifecycle-',
    'docs/agent-system/install-state.json',
    'docs/agent-system/current-session.json',
    'docs/agent-system/receipts/lifecycle/',
)
WORK_STATE_PREFIXES = (
    'docs/tasks/active/',
    'docs/tasks/completed/',
    'docs/tasks/archived/',
    'docs/specs/active/',
    'docs/specs/completed/',
    'docs/specs/archived/',
    'docs/control-center/requests/',
    'docs/control-center/pending-changes/',
    'docs/control-center/logs/',
)


def included_files() -> list[Path]:
    files: list[Path] = []
    for current, directories, filenames in os.walk(ROOT):
        current_path = Path(current)
        kept_directories = []
        for name in directories:
            candidate = (current_path / name).relative_to(ROOT).as_posix() + '/'
            if name == '__pycache__' or candidate.startswith(EXCLUDED_PREFIXES):
                continue
            kept_directories.append(name)
        directories[:] = kept_directories
        for name in filenames:
            path = current_path / name
            if path == MANIFEST:
                continue
            rel = path.relative_to(ROOT).as_posix()
            if rel.startswith(EXCLUDED_PREFIXES):
                continue
            if path.name == '.gitkeep':
                continue
            if '__pycache__/' in rel or rel.endswith(('.pyc', '.pyo')):
                continue
            if rel.startswith(WORK_STATE_PREFIXES):
                continue
            files.append(path)
    return sorted(files, key=lambda item: item.relative_to(ROOT).as_posix())


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def ownership_for(rel: str) -> tuple[str, str]:
    if rel in {'AGENTS.md', '.gitignore'}:
        return 'managed-block', 'managed-block'
    if rel in {'agent-system.config.json', '.codex/config.toml'}:
        return 'structured', 'structured-merge'
    if rel in {
        'docs/agent-system/install-state.json',
        'docs/agent-system/current-session.json',
    }:
        return 'generated', 'generated'
    return 'replace-owned', 'replace-owned'


def entries() -> list[dict]:
    return [
        {
            'path': (rel := path.relative_to(ROOT).as_posix()),
            'size': path.stat().st_size,
            'sha256': sha256(path),
            'required': path.name != '.gitkeep',
            'ownership': ownership_for(rel)[0],
            'merge_strategy': ownership_for(rel)[1],
            'content_type': (
                'text'
                if path.suffix.lower() in {
                    '.md', '.json', '.toml', '.py', '.mjs', '.txt',
                    '.cmd', '.sh', '.yaml', '.yml',
                } or path.name in {'.gitignore', 'AGENTS.md'}
                else 'binary'
            ),
        }
        for path in included_files()
    ]


def tree_sha256(rows: list[dict]) -> str:
    digest = hashlib.sha256()
    for row in rows:
        digest.update(row['path'].encode('utf-8'))
        digest.update(b'\0')
        digest.update(row['sha256'].encode('ascii'))
        digest.update(b'\0')
        digest.update(str(row['size']).encode('ascii'))
        digest.update(b'\n')
    return digest.hexdigest()


def write_manifest() -> dict:
    rows = entries()
    payload = {
        'schema_version': 3,
        'package': 'AGENT_DEV_SYSTEM_CODEX_NATIVE_RU',
        'source_version': (ROOT / 'VERSION.txt').read_text(
            encoding='utf-8-sig'
        ).strip(),
        'created_at': datetime.now(timezone.utc).isoformat(),
        'purpose': 'Codex-native managed-agent control plane',
        'contains_product_code': False,
        'contains_active_specs_or_tasks': any(
            path.is_file() and path.name != '.gitkeep'
            for rel in ('docs/specs/active', 'docs/tasks/active')
            for path in (
                (ROOT / rel).rglob('*') if (ROOT / rel).exists() else ()
            )
        ),
        'excluded': list(EXCLUDED_PREFIXES),
        'file_count': len(rows),
        'tree_sha256': tree_sha256(rows),
        'files': rows,
    }
    temp = MANIFEST.with_suffix('.json.tmp')
    temp.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
    )
    os.replace(temp, MANIFEST)
    return payload


def check_manifest() -> tuple[bool, list[str]]:
    try:
        saved = json.loads(MANIFEST.read_text(encoding='utf-8-sig'))
    except Exception as exc:
        return False, [f'manifest unreadable: {exc}']
    current = entries()
    errors = []
    if saved.get('excluded') != list(EXCLUDED_PREFIXES):
        errors.append('excluded-prefix metadata mismatch')
    if any(row.get('path', '').startswith('.git/') for row in saved.get('files', [])):
        errors.append('.git internals must not be packaged')
    if any(
        row.get('path', '').startswith(WORK_STATE_PREFIXES)
        and Path(row.get('path', '')).name != '.gitkeep'
        for row in saved.get('files', [])
    ):
        errors.append('active/historical work must not be packaged')
    if saved.get('source_version') != (
        ROOT / 'VERSION.txt'
    ).read_text(encoding='utf-8-sig').strip():
        errors.append('source_version mismatch')
    if saved.get('files') != current:
        errors.append('file list, size, or sha256 mismatch')
    if saved.get('file_count') != len(current):
        errors.append('file_count mismatch')
    if saved.get('tree_sha256') != tree_sha256(current):
        errors.append('tree_sha256 mismatch')
    return not errors, errors


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--write', action='store_true')
    args = parser.parse_args()
    if args.write:
        payload = write_manifest()
        print(json.dumps({
            'verdict': 'WRITTEN',
            'file_count': payload['file_count'],
        }, indent=2))
        return 0
    passed, errors = check_manifest()
    print(json.dumps({
        'verdict': 'PASSED' if passed else 'FAILED',
        'errors': errors,
    }, ensure_ascii=False, indent=2))
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
