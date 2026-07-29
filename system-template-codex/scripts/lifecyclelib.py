from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import tempfile
import tomllib
import uuid
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Iterable


PACKAGE_MANIFEST = 'PACKAGE-MANIFEST.json'
INSTALL_STATE = 'docs/agent-system/install-state.json'
CURRENT_SESSION = 'docs/agent-system/current-session.json'
RUNTIME_OWNERSHIP = 'docs/agent-system/runtime-ownership.json'
LIFECYCLE_RUNTIME = '.agent-system/lifecycle'
MANAGED_BEGIN = {
    'AGENTS.md': '<!-- AGENT-DEV-SYSTEM:BEGIN -->',
    '.gitignore': '# AGENT-DEV-SYSTEM:BEGIN',
}
MANAGED_END = {
    'AGENTS.md': '<!-- AGENT-DEV-SYSTEM:END -->',
    '.gitignore': '# AGENT-DEV-SYSTEM:END',
}
RESERVED_WINDOWS = {
    'CON', 'PRN', 'AUX', 'NUL',
    *(f'COM{i}' for i in range(1, 10)),
    *(f'LPT{i}' for i in range(1, 10)),
}
ARCHIVE_REASONS = {
    'abandoned', 'superseded', 'cancelled', 'invalid',
    'workflow-reset', 'user-request',
}
TERMINAL_REQUEST_STATUS = {
    'task-cleanup': 'cancelled_by_task_cleanup',
    'workflow-reset': 'cancelled_by_workflow_reset',
}


class LifecycleError(RuntimeError):
    def __init__(self, code: str, message: str, *, path: str | None = None):
        super().__init__(message)
        self.code = code
        self.safe_path = path

    def as_dict(self) -> dict[str, Any]:
        return {
            'code': self.code,
            'message': str(self),
            'path': self.safe_path,
        }


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def canonical_json(value: Any) -> bytes:
    return json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(',', ':'),
    ).encode('utf-8')


def semantic_hash(value: Any) -> str:
    return hashlib.sha256(canonical_json(value)).hexdigest()


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _io_path(path: Path) -> Path:
    candidate = Path(path)
    if os.name != 'nt':
        return candidate
    raw = os.path.abspath(os.fspath(candidate))
    if raw.startswith('\\\\?\\'):
        return Path(raw)
    if raw.startswith('\\\\'):
        return Path('\\\\?\\UNC\\' + raw.lstrip('\\'))
    return Path('\\\\?\\' + raw)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with _io_path(path).open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def atomic_write(path: Path, payload: bytes) -> None:
    io_path = _io_path(path)
    io_path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(
        prefix=f'.{io_path.name}.',
        suffix='.tmp',
        dir=io_path.parent,
    )
    try:
        with os.fdopen(fd, 'wb') as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, io_path)
    except Exception:
        try:
            Path(temporary).unlink(missing_ok=True)
        except OSError:
            pass
        raise


def write_json(path: Path, value: dict) -> None:
    atomic_write(
        path,
        (json.dumps(value, ensure_ascii=False, indent=2) + '\n').encode('utf-8'),
    )


def read_json(path: Path) -> dict:
    value = json.loads(_io_path(path).read_text(encoding='utf-8-sig'))
    if not isinstance(value, dict):
        raise LifecycleError('INVALID_FORMAT', 'JSON root must be an object')
    return value


def validate_relative_path(value: str) -> str:
    if not isinstance(value, str) or not value or '\x00' in value:
        raise LifecycleError('UNSAFE_PATH', 'Invalid empty or NUL path')
    normalized = value.replace('\\', '/')
    if normalized.startswith('/') or re.match(r'^[A-Za-z]:', normalized):
        raise LifecycleError('UNSAFE_PATH', 'Absolute path is forbidden')
    if normalized.startswith('//'):
        raise LifecycleError('UNSAFE_PATH', 'UNC path is forbidden')
    pure = PurePosixPath(normalized)
    if any(part in {'', '.', '..'} for part in pure.parts):
        raise LifecycleError('UNSAFE_PATH', 'Traversal path is forbidden')
    for part in pure.parts:
        stem = part.rstrip(' .').split('.', 1)[0].upper()
        if stem in RESERVED_WINDOWS or part.endswith((' ', '.')) or ':' in part:
            raise LifecycleError(
                'UNSAFE_PATH',
                f'Reserved path component: {part}',
                path=normalized,
            )
    return pure.as_posix()


def _has_reparse_attribute(path: Path) -> bool:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    flag = getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0x400)
    attrs = getattr(info, 'st_file_attributes', 0)
    return path.is_symlink() or bool(attrs & flag)


def canonical_project(path: Path | str, *, require_write: bool = False) -> Path:
    raw = Path(path)
    if str(raw).startswith(('\\\\', '//')):
        raise LifecycleError('UNSAFE_PATH', 'UNC/remote projects are disabled')
    try:
        resolved = raw.resolve(strict=True)
    except Exception as exc:
        raise LifecycleError('UNSAFE_PATH', f'Project path is unavailable: {exc}')
    if not resolved.is_dir():
        raise LifecycleError('UNSAFE_PATH', 'Project path must be a directory')
    current = resolved
    while True:
        if _has_reparse_attribute(current):
            raise LifecycleError(
                'UNSAFE_PATH',
                'Project path contains a symlink or reparse point',
            )
        if current.parent == current:
            break
        current = current.parent
    if require_write and not os.access(resolved, os.W_OK):
        raise LifecycleError('READ_ONLY', 'Project root is not writable')
    return resolved


def safe_target(
    root: Path,
    relative: str,
    *,
    allow_missing: bool = True,
    reject_leaf_reparse: bool = True,
) -> Path:
    rel = validate_relative_path(relative)
    root = root.resolve(strict=True)
    candidate = root.joinpath(*PurePosixPath(rel).parts)
    probe = candidate if candidate.exists() else candidate.parent
    while not probe.exists() and probe != root:
        probe = probe.parent
    resolved_parent = probe.resolve(strict=True)
    try:
        resolved_parent.relative_to(root)
    except ValueError:
        raise LifecycleError('UNSAFE_PATH', 'Target escapes project root', path=rel)
    walk = root
    for part in PurePosixPath(rel).parts:
        walk = walk / part
        if walk.exists() and _has_reparse_attribute(walk):
            if walk != candidate or reject_leaf_reparse:
                raise LifecycleError(
                    'UNSAFE_PATH',
                    'Target crosses a symlink or reparse point',
                    path=rel,
                )
    if not allow_missing and not candidate.exists():
        raise LifecycleError('MISSING_PATH', 'Required path is missing', path=rel)
    return candidate


def resolve_product_root(
    control_root: Path | str,
    requested: Path | str | None = None,
    *,
    require_write: bool = False,
) -> Path:
    control = canonical_project(control_root, require_write=require_write)
    if requested is None:
        configured = '.'
        integration = control / 'capsule-app.integration.json'
        if integration.is_file():
            configured = str(
                read_json(integration)
                .get('project_layout', {})
                .get('project_root', '.')
            )
        candidate = control / configured
    else:
        raw = Path(requested)
        candidate = raw if raw.is_absolute() else control / raw
    product = canonical_project(candidate, require_write=require_write)
    if product != control and product != control.parent:
        raise LifecycleError(
            'UNSAFE_PRODUCT_ROOT',
            'Product root must be the control-plane root or its direct parent',
            path=str(product),
        )
    return product


def baseline_product_root(control_root: Path, receipt: dict) -> Path:
    return resolve_product_root(
        control_root,
        str(receipt.get('product_root') or '.'),
    )


def tree_sha256(path: Path) -> str | None:
    io_root = _io_path(path)
    if not io_root.exists():
        return None
    if io_root.is_file():
        return sha256_file(io_root)
    digest = hashlib.sha256()
    for item in sorted(
        io_root.rglob('*'),
        key=lambda p: p.relative_to(io_root).as_posix(),
    ):
        rel = item.relative_to(io_root).as_posix()
        if _has_reparse_attribute(item):
            raise LifecycleError('UNSAFE_PATH', 'Reparse item in tree', path=rel)
        digest.update(rel.encode('utf-8'))
        digest.update(b'\0')
        if item.is_file():
            digest.update(sha256_file(item).encode('ascii'))
        else:
            digest.update(b'DIR')
        digest.update(b'\n')
    return digest.hexdigest()


def path_snapshot(root: Path, relative: str) -> dict[str, Any]:
    path = safe_target(root, relative)
    if not path.exists():
        return {'path': relative, 'kind': 'missing', 'sha256': None}
    return {
        'path': relative,
        'kind': 'directory' if path.is_dir() else 'file',
        'sha256': tree_sha256(path),
    }


def _case_collision(paths: Iterable[str]) -> list[str]:
    seen: dict[str, str] = {}
    collisions = []
    for path in paths:
        folded = path.casefold()
        if folded in seen and seen[folded] != path:
            collisions.extend((seen[folded], path))
        seen[folded] = path
    return sorted(set(collisions))


def load_package(package_root: Path | str) -> tuple[Path, dict]:
    root = canonical_project(package_root)
    manifest_path = root / PACKAGE_MANIFEST
    if not manifest_path.is_file():
        raise LifecycleError('PACKAGE_INVALID', 'Package manifest is missing')
    manifest = read_json(manifest_path)
    rows = manifest.get('files')
    if not isinstance(rows, list):
        raise LifecycleError('PACKAGE_INVALID', 'Package file list is invalid')
    paths: list[str] = []
    for row in rows:
        if not isinstance(row, dict):
            raise LifecycleError('PACKAGE_INVALID', 'Package entry is invalid')
        rel = validate_relative_path(str(row.get('path', '')))
        paths.append(rel)
        source = safe_target(root, rel, allow_missing=False)
        if not source.is_file():
            raise LifecycleError(
                'PACKAGE_INVALID', 'Package entry is not a file', path=rel
            )
        if source.stat().st_size != int(row.get('size', -1)):
            raise LifecycleError(
                'PACKAGE_TAMPERED', 'Package size mismatch', path=rel
            )
        if sha256_file(source) != row.get('sha256'):
            raise LifecycleError(
                'PACKAGE_TAMPERED', 'Package hash mismatch', path=rel
            )
        ownership = row.get('ownership', 'replace-owned')
        strategy = row.get('merge_strategy', ownership)
        if ownership not in {
            'replace-owned', 'managed-block', 'structured',
            'namespace-add', 'generated', 'preserve-user',
        }:
            raise LifecycleError(
                'PACKAGE_INVALID', 'Unknown ownership', path=rel
            )
        if strategy not in {
            'replace-owned', 'managed-block', 'structured-merge',
            'namespace-add', 'generated', 'preserve-user',
        }:
            raise LifecycleError(
                'PACKAGE_INVALID', 'Unknown merge strategy', path=rel
            )
    duplicates = sorted({p for p in paths if paths.count(p) > 1})
    collisions = _case_collision(paths)
    if duplicates or collisions:
        raise LifecycleError(
            'PACKAGE_INVALID',
            f'Duplicate package paths: {duplicates or collisions}',
        )
    return root, manifest


def package_tree_hash(manifest: dict) -> str:
    return str(manifest.get('tree_sha256') or semantic_hash(manifest.get('files', [])))


def _managed_block(source: str, path: str) -> str:
    begin, end = MANAGED_BEGIN[path], MANAGED_END[path]
    if source.count(begin) == 1 and source.count(end) == 1:
        return source[source.index(begin):source.index(end) + len(end)]
    body = source.rstrip()
    return f'{begin}\n{body}\n{end}'


def merge_managed_block(existing: str, source: str, path: str) -> str:
    begin, end = MANAGED_BEGIN[path], MANAGED_END[path]
    if existing.count(begin) != existing.count(end) or existing.count(begin) > 1:
        raise LifecycleError(
            'INSTALL_CONFLICT', 'Malformed or duplicate managed markers', path=path
        )
    block = _managed_block(source, path)
    if begin not in existing:
        newline = '\r\n' if '\r\n' in existing else '\n'
        prefix = existing.rstrip('\r\n')
        return prefix + (newline * 2 if prefix else '') + block.replace('\n', newline) + newline
    start = existing.index(begin)
    finish = existing.index(end, start) + len(end)
    return existing[:start] + block + existing[finish:]


def _deep_fill(current: dict, defaults: dict) -> dict:
    result = deepcopy(current)
    for key, value in defaults.items():
        if key not in result:
            result[key] = deepcopy(value)
        elif isinstance(value, dict) and isinstance(result[key], dict):
            result[key] = _deep_fill(result[key], value)
    return result


def _toml_literal(value: Any) -> str:
    if isinstance(value, bool):
        return 'true' if value else 'false'
    if isinstance(value, int):
        return str(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return '[' + ', '.join(_toml_literal(item) for item in value) + ']'
    raise ValueError(f'Unsupported owned TOML value: {type(value).__name__}')


def _merge_toml_owned(existing: str, source: str) -> str:
    defaults = tomllib.loads(source)
    newline = '\r\n' if '\r\n' in existing else '\n'
    lines = existing.splitlines()

    first_section = next(
        (index for index, line in enumerate(lines)
         if re.match(r'^\s*\[', line)),
        len(lines),
    )
    insert_at = first_section
    for key in ('model', 'model_reasoning_effort', 'project_root_markers'):
        if key not in defaults:
            continue
        replacement = f'{key} = {_toml_literal(defaults[key])}'
        match = next(
            (index for index, line in enumerate(lines[:first_section])
             if re.match(rf'^\s*{re.escape(key)}\s*=', line)),
            None,
        )
        if match is None:
            lines.insert(insert_at, replacement)
            insert_at += 1
            first_section += 1
        else:
            lines[match] = replacement

    agent_defaults = defaults.get('agents', {})
    agent_start = next(
        (index for index, line in enumerate(lines)
         if re.match(r'^\s*\[agents\]\s*(?:#.*)?$', line)),
        None,
    )
    if agent_start is None:
        if lines and lines[-1].strip():
            lines.append('')
        lines.append('[agents]')
        agent_start = len(lines) - 1
    agent_end = next(
        (index for index in range(agent_start + 1, len(lines))
         if re.match(r'^\s*\[', lines[index])),
        len(lines),
    )
    for key in ('max_depth', 'max_threads'):
        if key not in agent_defaults:
            continue
        replacement = f'{key} = {_toml_literal(agent_defaults[key])}'
        match = next(
            (index for index in range(agent_start + 1, agent_end)
             if re.match(rf'^\s*{re.escape(key)}\s*=', lines[index])),
            None,
        )
        if match is None:
            lines.insert(agent_end, replacement)
            agent_end += 1
        else:
            lines[match] = replacement
    merged = newline.join(lines) + newline
    tomllib.loads(merged)
    return merged


def merge_structured(existing: bytes, source: bytes, path: str) -> bytes:
    if path == 'agent-system.config.json':
        try:
            current = json.loads(existing.decode('utf-8-sig'))
            defaults = json.loads(source.decode('utf-8-sig'))
        except Exception as exc:
            raise LifecycleError(
                'INSTALL_CONFLICT', f'Invalid JSON config: {exc}', path=path
            )
        if not isinstance(current, dict) or not isinstance(defaults, dict):
            raise LifecycleError('INSTALL_CONFLICT', 'Config root must be object')
        merged = _deep_fill(current, defaults)
        for key in ('version', 'platform', 'lifecycle'):
            if key in defaults:
                merged[key] = deepcopy(defaults[key])
        protected = list(current.get('protected_paths', []))
        for item in defaults.get('protected_paths', []):
            if item not in protected:
                protected.append(item)
        merged['protected_paths'] = protected
        try:
            from model_execution import migrate_config
            migrated, _ = migrate_config(merged)
            merged = migrated
        except (ImportError, TypeError, ValueError, KeyError):
            # A host may contain a legacy or partial custom profile which the
            # current validator cannot normalize. Lifecycle installation must
            # preserve that user-owned data; later explicit configuration
            # migration can report and resolve it without blocking the safe
            # package overlay.
            pass
        return (
            json.dumps(merged, ensure_ascii=False, indent=2) + '\n'
        ).encode('utf-8')
    if path == '.codex/config.toml':
        try:
            existing_text = existing.decode('utf-8-sig')
            source_text = source.decode('utf-8-sig')
            tomllib.loads(existing_text)
            tomllib.loads(source_text)
            merged = _merge_toml_owned(existing_text, source_text)
        except Exception as exc:
            raise LifecycleError(
                'INSTALL_CONFLICT', f'Invalid TOML config: {exc}', path=path
            )
        return merged.encode('utf-8')
    raise LifecycleError(
        'PACKAGE_INVALID', 'Unsupported structured merge target', path=path
    )


def materialized_bytes(
    package_root: Path,
    row: dict,
    target: Path | None,
) -> bytes:
    rel = str(row['path'])
    source = safe_target(package_root, rel, allow_missing=False).read_bytes()
    strategy = row.get('merge_strategy', row.get('ownership', 'replace-owned'))
    if target is None or not target.exists():
        return source
    if not target.is_file():
        raise LifecycleError(
            'INSTALL_CONFLICT', 'Expected file but found directory', path=rel
        )
    existing = target.read_bytes()
    if strategy == 'managed-block':
        try:
            return merge_managed_block(
                existing.decode('utf-8-sig'),
                source.decode('utf-8-sig'),
                rel,
            ).encode('utf-8')
        except UnicodeDecodeError:
            raise LifecycleError(
                'INSTALL_CONFLICT', 'Managed block target is binary', path=rel
            )
    if strategy == 'structured-merge':
        return merge_structured(existing, source, rel)
    return source


def _relevant_fingerprint_paths(manifest: dict) -> list[str]:
    paths = [str(row['path']) for row in manifest.get('files', [])]
    paths.extend([
        PACKAGE_MANIFEST,
        INSTALL_STATE,
        CURRENT_SESSION,
        'docs/tasks/active',
        'docs/specs/active',
        'docs/control-center/requests',
        'docs/control-center/pending-changes',
    ])
    return sorted(set(paths))


def project_fingerprint(root: Path, manifest: dict) -> str:
    payload = {
        'root_identity': sha256_bytes(str(root.resolve()).casefold().encode('utf-8')),
        'items': [
            path_snapshot(root, rel)
            for rel in _relevant_fingerprint_paths(manifest)
        ],
    }
    return semantic_hash(payload)


def _git_root(root: Path) -> str | None:
    current = root
    while True:
        if (current / '.git').exists():
            return str(current)
        if current.parent == current:
            return None
        current = current.parent


def inspect_project(project_root: Path | str, package_root: Path | str) -> dict:
    try:
        project = canonical_project(project_root)
    except LifecycleError as exc:
        return {
            'schema_version': 1,
            'status': exc.code,
            'findings': [exc.as_dict()],
        }
    try:
        package, manifest = load_package(package_root)
    except LifecycleError as exc:
        return {
            'schema_version': 1,
            'status': 'INSTALL_CONFLICT',
            'findings': [exc.as_dict()],
        }
    findings = []
    system_hits = 0
    strong_markers = {
        'VERSION.txt',
        'docs/agent-system/runtime-ownership.json',
        'scripts/project_lifecycle.py',
        '.agents/skills/agent-dev-audit/SKILL.md',
    }
    modified = 0
    damaged = 0
    conflicts = 0
    installed = {}
    install_path = project / INSTALL_STATE
    if install_path.is_file():
        try:
            installed = read_json(install_path)
            system_hits += 1
        except Exception as exc:
            findings.append({'code': 'INVALID_INSTALL_STATE', 'message': str(exc)})
            damaged += 1
    installed_rows = {
        row.get('path'): row for row in installed.get('managed_entries', [])
        if isinstance(row, dict)
    }
    for row in manifest.get('files', []):
        rel = str(row['path'])
        target = safe_target(project, rel)
        if not target.exists():
            if row.get('required', True) and installed:
                damaged += 1
                findings.append({'code': 'MISSING_MANAGED', 'path': rel})
            continue
        if rel in strong_markers:
            system_hits += 1
        if not target.is_file():
            conflicts += 1
            findings.append({'code': 'TYPE_COLLISION', 'path': rel})
            continue
        if sha256_file(target) == row.get('sha256'):
            continue
        if row.get('ownership') == 'generated':
            # Generated state is validated by its own schema/session gates, not
            # compared byte-for-byte with the portable template.
            continue
        installed_hash = installed_rows.get(rel, {}).get('installed_sha256')
        strategy = row.get('merge_strategy', row.get('ownership'))
        if strategy in {'managed-block', 'structured-merge'}:
            try:
                materialized_bytes(package, row, target)
            except LifecycleError as exc:
                conflicts += 1
                findings.append(exc.as_dict())
            continue
        if installed_hash and installed_hash == sha256_file(target):
            continue
        modified += 1
        findings.append({'code': 'MODIFIED_MANAGED', 'path': rel})
    visible = [
        item for item in project.iterdir()
        if item.name not in {'.git', '.agent-system'}
    ]
    writable = os.access(project, os.W_OK)
    if not writable:
        status = 'READ_ONLY'
    elif conflicts:
        status = 'INSTALL_CONFLICT'
    elif damaged:
        status = 'INSTALLED_DAMAGED'
    elif installed and modified:
        status = 'INSTALLED_MODIFIED'
    elif installed:
        old_version = str(installed.get('installed_package_version') or '')
        new_version = str(manifest.get('source_version') or '')
        status = (
            'INSTALLED_UPDATE_AVAILABLE'
            if old_version and old_version != new_version
            and not installed.get('portable_template')
            else 'INSTALLED_HEALTHY'
        )
    elif system_hits:
        status = 'PARTIAL_CONTROL_PLANE'
    elif visible:
        status = 'PRODUCT_ONLY'
    else:
        status = 'EMPTY_PROJECT'
    active_tasks = _directory_ids(project / 'docs/tasks/active', 'TASK-')
    active_specs = _directory_ids(project / 'docs/specs/active', 'SPEC-')
    session = _read_session(project)
    active_task_details = []
    for task_id in active_tasks:
        task_path = safe_target(project, f'docs/tasks/active/{task_id}')
        detail = {
            'task_id': task_id,
            'task_incarnation_id': None,
            'source_spec_id': None,
            'phase': None,
            'locked': (task_path / 'plan-lock.json').is_file(),
            'evidence_files': 0,
            'baseline_valid': False,
            'restore_ready': False,
        }
        try:
            contract = read_json(task_path / 'contract.json')
            state = read_json(task_path / 'state.json')
            detail.update({
                'task_incarnation_id': contract.get('task_incarnation_id'),
                'source_spec_id': contract.get('source_spec_id'),
                'phase': state.get('phase'),
                'evidence_files': sum(
                    1 for item in (task_path / 'evidence').rglob('*')
                    if item.is_file()
                ) if (task_path / 'evidence').is_dir() else 0,
            })
            incarnation = contract.get('task_incarnation_id')
            baseline_path = safe_target(
                project,
                f'.agent-system/task-baselines/{incarnation}/receipt.json',
            )
            if baseline_path.is_file():
                baseline = read_json(baseline_path)
                detail['baseline_valid'] = (
                    baseline.get('verified') is True
                    and baseline.get('task_incarnation_id') == incarnation
                    and all(
                        not row.get('backup_path')
                        or tree_sha256(safe_target(
                            project,
                            str(row['backup_path']),
                            allow_missing=False,
                        )) == row.get('original_sha256')
                        for row in baseline.get('records', [])
                    )
                )
                result_path = (
                    task_path / 'evidence/machine/task-result-manifest.json'
                )
                if result_path.is_file():
                    result = read_json(result_path)
                    detail['restore_ready'] = (
                        detail['baseline_valid']
                        and _valid_receipt_hash(result)
                        and result.get('verified') is True
                        and result.get('task_incarnation_id') == incarnation
                        and result.get('baseline_receipt_sha256')
                        == sha256_file(baseline_path)
                    )
        except (LifecycleError, OSError, ValueError, KeyError, TypeError):
            pass
        active_task_details.append(detail)
    return {
        'schema_version': 1,
        'status': status,
        'project_display_name': project.name,
        'canonical_path': str(project),
        'git_root': _git_root(project),
        'writable': writable,
        'installed_version': installed.get('installed_package_version'),
        'package_version': manifest.get('source_version'),
        'package_tree_sha256': package_tree_hash(manifest),
        'active_tasks': active_tasks,
        'active_task_details': active_task_details,
        'active_specs': active_specs,
        'session': session,
        'findings': findings,
        'scan_is_read_only': True,
    }


def _plan_hash(plan: dict) -> str:
    value = deepcopy(plan)
    value.pop('plan_sha256', None)
    return semantic_hash(value)


def _finish_plan(plan: dict) -> dict:
    def order(item: dict) -> tuple[int, str, str]:
        priority = {
            'copy-package-manifest': 80,
            'write-install-state': 90,
        }.get(str(item.get('op')), 10)
        return (
            priority,
            str(item.get('path') or item.get('source') or ''),
            str(item.get('op') or ''),
        )
    plan['operations'] = sorted(
        plan.get('operations', []),
        key=order,
    )
    identity = {
        key: plan.get(key)
        for key in (
            'schema_version', 'action', 'request', 'source_project_fingerprint',
            'package_tree_sha256', 'operations', 'conflicts',
        )
    }
    plan['plan_id'] = semantic_hash(identity)[:32]
    plan['apply_allowed'] = not plan.get('conflicts')
    plan['plan_sha256'] = _plan_hash(plan)
    return plan


def create_package_plan(
    action: str,
    project_root: Path | str,
    package_root: Path | str,
) -> dict:
    if action not in {'install', 'repair', 'update'}:
        raise LifecycleError('INVALID_REQUEST', 'Unknown package action')
    project = canonical_project(project_root)
    package, manifest = load_package(package_root)
    inspection = inspect_project(project, package)
    operations = []
    conflicts = []
    installed = {}
    install_path = project / INSTALL_STATE
    if install_path.is_file():
        try:
            installed = read_json(install_path)
        except Exception as exc:
            conflicts.append({
                'code': 'INVALID_INSTALL_STATE',
                'message': str(exc),
                'path': INSTALL_STATE,
            })
    installed_rows = {
        row.get('path'): row for row in installed.get('managed_entries', [])
        if isinstance(row, dict)
    }
    for row in manifest.get('files', []):
        rel = str(row['path'])
        if rel in {INSTALL_STATE, CURRENT_SESSION}:
            continue
        target = safe_target(project, rel)
        if target.exists() and not target.is_file():
            conflicts.append({
                'code': 'TYPE_COLLISION', 'path': rel,
                'expected': 'file', 'actual': 'directory',
            })
            continue
        strategy = row.get('merge_strategy', row.get('ownership', 'replace-owned'))
        if strategy == 'preserve-user' and target.exists():
            continue
        try:
            desired = materialized_bytes(package, row, target)
        except LifecycleError as exc:
            conflicts.append(exc.as_dict())
            continue
        actual_hash = sha256_file(target) if target.is_file() else None
        desired_hash = sha256_bytes(desired)
        if actual_hash == desired_hash:
            continue
        if (
            target.exists()
            and strategy == 'replace-owned'
            and actual_hash != row.get('sha256')
        ):
            old_hash = installed_rows.get(rel, {}).get('installed_sha256')
            if not old_hash or old_hash != actual_hash:
                conflicts.append({
                    'code': 'MODIFIED_MANAGED',
                    'path': rel,
                    'message': 'User-modified managed file requires resolution',
                })
                continue
        operations.append({
            'op': 'materialize-package-file',
            'path': rel,
            'source_sha256': row.get('sha256'),
            'desired_sha256': desired_hash,
            'merge_strategy': strategy,
            'backup': bool(target.exists()),
        })
    manifest_target = project / PACKAGE_MANIFEST
    if (
        not manifest_target.is_file()
        or sha256_file(manifest_target) != sha256_file(package / PACKAGE_MANIFEST)
    ):
        operations.append({
            'op': 'copy-package-manifest',
            'path': PACKAGE_MANIFEST,
            'source_sha256': sha256_file(package / PACKAGE_MANIFEST),
            'backup': manifest_target.exists(),
        })
    state_current = (
        installed.get('installed_package_version') == manifest.get('source_version')
        and installed.get('installed_package_tree_sha256')
        == package_tree_hash(manifest)
        and not installed.get('portable_template')
    )
    if operations or not state_current:
        operations.append({
            'op': 'write-install-state',
            'path': INSTALL_STATE,
            'backup': install_path.exists(),
        })
    session_path = project / CURRENT_SESSION
    if not session_path.exists():
        operations.append({
            'op': 'write-json',
            'path': CURRENT_SESSION,
            'data': empty_session(),
            'backup': False,
        })
    plan = {
        'schema_version': 1,
        'action': action,
        'request': {},
        'source_project_fingerprint': project_fingerprint(project, manifest),
        'package_tree_sha256': package_tree_hash(manifest),
        'source_revision': package_tree_hash(manifest),
        'inspection': inspection,
        'operations': operations,
        'conflicts': conflicts,
        'backup_paths': sorted({
            str(item['path']) for item in operations if item.get('backup')
        }),
        'post_checks': [
            'package-manifest', 'install-state', 'system-audit',
        ],
        'restart_required': action == 'update',
    }
    return _finish_plan(plan)


def _directory_ids(root: Path, prefix: str) -> list[str]:
    if not root.is_dir():
        return []
    return sorted(
        path.name for path in root.iterdir()
        if path.is_dir() and path.name.startswith(prefix)
    )


def empty_session() -> dict:
    return {
        'schema_version': 1,
        'session_id': None,
        'generation': 0,
        'created_at': None,
        'active_spec_id': None,
        'active_task_id': None,
        'lifecycle_transaction_id': None,
    }


def _read_session(root: Path) -> dict:
    path = root / CURRENT_SESSION
    if not path.is_file():
        return empty_session()
    try:
        data = read_json(path)
    except Exception:
        return {**empty_session(), 'invalid': True}
    return {**empty_session(), **data}


def _all_ids(root: Path, kind: str) -> list[int]:
    prefix = f'{kind}-'
    values = []
    plural = 'tasks' if kind == 'TASK' else 'specs'
    for state in ('active', 'completed', 'archived'):
        base = root / f'docs/{plural}/{state}'
        if not base.is_dir():
            continue
        for item in base.iterdir():
            if not item.is_dir() or not item.name.startswith(prefix):
                continue
            try:
                values.append(int(item.name.split('-', 1)[1]))
            except ValueError:
                continue
    return values


def next_work_id(root: Path, kind: str) -> str:
    return f'{kind}-{max(_all_ids(root, kind), default=0) + 1:03d}'


def _task_contract(root: Path, task_id: str) -> tuple[Path, dict]:
    if not re.fullmatch(r'TASK-\d{3,}', task_id):
        raise LifecycleError('INVALID_REQUEST', 'Invalid TASK id')
    path = safe_target(root, f'docs/tasks/active/{task_id}', allow_missing=False)
    if not path.is_dir():
        raise LifecycleError('INVALID_REQUEST', 'TASK is not active', path=task_id)
    contract = read_json(path / 'contract.json')
    return path, contract


def _valid_final_verdict(task: Path) -> bool:
    path = task / 'final-verdict.json'
    if not path.is_file():
        return False
    try:
        data = read_json(path)
    except Exception:
        return False
    return data.get('verdict') in {'PASSED', 'PASSED_WITH_DEBT'}


def _runtime_operations(
    root: Path,
    *,
    scope: str,
    session_id: str | None,
    task_incarnation_id: str | None,
) -> tuple[list[dict], list[dict]]:
    manifest_path = root / RUNTIME_OWNERSHIP
    if not manifest_path.is_file():
        return [], [{
            'code': 'RUNTIME_MANIFEST_MISSING',
            'path': RUNTIME_OWNERSHIP,
        }]
    data = read_json(manifest_path)
    operations = []
    findings = []
    variables = {
        'session_id': session_id,
        'task_incarnation_id': task_incarnation_id,
    }
    for entry in data.get('entries', []):
        if entry.get('scope') not in {scope, 'both'}:
            continue
        pattern = str(entry.get('path_pattern', ''))
        if '**' in pattern or '*' in pattern or '?' in pattern:
            findings.append({
                'code': 'UNSAFE_RUNTIME_PATTERN',
                'path': pattern,
            })
            continue
        expanded = pattern
        missing = False
        for key, value in variables.items():
            token = '{' + key + '}'
            if token in expanded:
                if not value or not re.fullmatch(r'[A-Za-z0-9._-]+', str(value)):
                    missing = True
                    break
                expanded = expanded.replace(token, str(value))
        if missing or '{' in expanded:
            continue
        rel = validate_relative_path(expanded.rstrip('/'))
        path = safe_target(root, rel)
        if path.exists():
            operations.append({
                'op': 'delete',
                'path': rel,
                'backup': entry.get('cleanup') == 'delete-after-backup',
                'contains_evidence': bool(entry.get('contains_evidence')),
            })
    return operations, findings


def _cancel_request_operations(
    root: Path,
    *,
    task_id: str | None,
    action: str,
) -> list[dict]:
    result = []
    for namespace in ('requests', 'pending-changes'):
        base = root / f'docs/control-center/{namespace}'
        if not base.is_dir():
            continue
        for path in sorted(base.glob('*.json')):
            try:
                data = read_json(path)
            except Exception:
                continue
            scope = data.get('scope')
            related = (
                action == 'workflow-reset'
                or data.get('task_id') == task_id
                or scope == f'task:{task_id}'
            )
            if not related:
                continue
            data['status'] = TERMINAL_REQUEST_STATUS[action]
            data['closed_at'] = None
            result.append({
                'op': 'write-json',
                'path': path.relative_to(root).as_posix(),
                'data': data,
                'backup': True,
            })
    return result


def create_task_cleanup_plan(
    project_root: Path | str,
    package_root: Path | str,
    request: dict,
) -> dict:
    root = canonical_project(project_root)
    _, manifest = load_package(package_root)
    task_id = str(request.get('task_id') or '')
    task, contract = _task_contract(root, task_id)
    incarnation = str(contract.get('task_incarnation_id') or '')
    if request.get('task_incarnation_id') != incarnation:
        raise LifecycleError(
            'STALE_TASK_INCARNATION',
            'Selected TASK incarnation does not match current contract',
            path=task_id,
        )
    reason = str(request.get('reason') or 'user-request')
    completed = reason == 'completed-confirmed'
    if completed and not _valid_final_verdict(task):
        raise LifecycleError(
            'FINAL_VERDICT_REQUIRED',
            'Completed TASK requires a valid final verdict',
            path=task_id,
        )
    if not completed and reason not in ARCHIVE_REASONS:
        raise LifecycleError('INVALID_REQUEST', 'Unsupported close reason')
    destination_state = 'completed' if completed else 'archived'
    destination = f'docs/tasks/{destination_state}/{task_id}'
    conflicts = []
    if safe_target(root, destination).exists():
        conflicts.append({'code': 'DESTINATION_EXISTS', 'path': destination})
    session = _read_session(root)
    active_tasks = _directory_ids(root / 'docs/tasks/active', 'TASK-')
    if len(active_tasks) > 1 and task_id not in active_tasks:
        conflicts.append({'code': 'TASK_SELECTION_REQUIRED'})
    operations = [{
        'op': 'move',
        'source': f'docs/tasks/active/{task_id}',
        'path': destination,
        'backup': True,
        'archive_reason': reason,
        'source_tree_sha256': tree_sha256(task),
    }]
    runtime, runtime_findings = _runtime_operations(
        root,
        scope='task',
        session_id=session.get('session_id'),
        task_incarnation_id=incarnation,
    )
    operations.extend(runtime)
    operations.extend(_cancel_request_operations(
        root, task_id=task_id, action='task-cleanup'
    ))
    source_spec_id = contract.get('source_spec_id')
    if source_spec_id and request.get('keep_linked_spec_active') is False:
        linked = []
        for active_id in active_tasks:
            if active_id == task_id:
                continue
            try:
                _, other = _task_contract(root, active_id)
            except Exception:
                continue
            if other.get('source_spec_id') == source_spec_id:
                linked.append(active_id)
        spec_source = f'docs/specs/active/{source_spec_id}'
        spec_destination = f'docs/specs/archived/{source_spec_id}'
        source_path = safe_target(root, spec_source)
        if linked:
            conflicts.append({
                'code': 'SPEC_STILL_REFERENCED',
                'path': spec_source,
                'tasks': linked,
            })
        elif source_path.is_dir():
            if safe_target(root, spec_destination).exists():
                conflicts.append({
                    'code': 'DESTINATION_EXISTS',
                    'path': spec_destination,
                })
            else:
                operations.append({
                    'op': 'move',
                    'source': spec_source,
                    'path': spec_destination,
                    'backup': True,
                    'archive_reason': reason,
                    'source_tree_sha256': tree_sha256(source_path),
                })
    if request.get('restore_product_baseline'):
        try:
            restore_operations, restore_conflicts, _ = (
                _baseline_restore_details(root, task_id)
            )
            operations.extend(restore_operations)
            conflicts.extend(restore_conflicts)
        except LifecycleError as exc:
            if exc.code != 'MISSING_PATH':
                raise
            conflicts.append({
                'code': 'BASELINE_UNAVAILABLE',
                'path': task_id,
            })
    new_task_id = None
    if bool(request.get('create_new_task')):
        new_task_id = next_work_id(root, 'TASK')
        operations.append({
            'op': 'create-task',
            'path': f'docs/tasks/active/{new_task_id}',
            'task_id': new_task_id,
            'title': str(request.get('new_task_title') or 'Новая TASK').strip(),
            'task_incarnation_id': str(uuid.uuid4()),
            'source_spec_id': request.get('source_spec_id'),
            'session_id': session.get('session_id'),
            'session_generation': int(session.get('generation') or 0),
            'backup': False,
        })
    new_session = deepcopy(session)
    if session.get('active_task_id') == task_id:
        new_session['active_task_id'] = new_task_id
        operations.append({
            'op': 'write-json',
            'path': CURRENT_SESSION,
            'data': new_session,
            'backup': (root / CURRENT_SESSION).exists(),
        })
    plan = {
        'schema_version': 1,
        'action': 'task-cleanup',
        'request': {
            **deepcopy(request),
            'task_id': task_id,
            'task_incarnation_id': incarnation,
        },
        'source_project_fingerprint': project_fingerprint(root, manifest),
        'package_tree_sha256': package_tree_hash(manifest),
        'source_revision': semantic_hash({
            'task': tree_sha256(task),
            'session': session,
        }),
        'operations': operations,
        'conflicts': conflicts,
        'findings': runtime_findings,
        'affected_work': [task_id],
        'new_task_id': new_task_id,
        'product_restore': False,
        'post_checks': ['session-isolation', 'task-gate', 'system-audit'],
    }
    return _finish_plan(plan)


def create_workflow_reset_plan(
    project_root: Path | str,
    package_root: Path | str,
    request: dict,
) -> dict:
    root = canonical_project(project_root)
    _, manifest = load_package(package_root)
    old_session = _read_session(root)
    tasks = _directory_ids(root / 'docs/tasks/active', 'TASK-')
    specs = _directory_ids(root / 'docs/specs/active', 'SPEC-')
    conflicts = []
    if request.get('preserve_settings') is False and not request.get(
        'reset_sections'
    ):
        conflicts.append({
            'code': 'RESET_BREAKDOWN_REQUIRED',
            'message': 'Explicit reset_sections are required',
        })
    operations = []
    for task_id in tasks:
        destination = f'docs/tasks/archived/{task_id}'
        if safe_target(root, destination).exists():
            conflicts.append({'code': 'DESTINATION_EXISTS', 'path': destination})
        operations.append({
            'op': 'move',
            'source': f'docs/tasks/active/{task_id}',
            'path': destination,
            'backup': True,
            'archive_reason': 'workflow-reset',
            'source_tree_sha256': tree_sha256(
                root / f'docs/tasks/active/{task_id}'
            ),
        })
    for spec_id in specs:
        destination = f'docs/specs/archived/{spec_id}'
        if safe_target(root, destination).exists():
            conflicts.append({'code': 'DESTINATION_EXISTS', 'path': destination})
        operations.append({
            'op': 'move',
            'source': f'docs/specs/active/{spec_id}',
            'path': destination,
            'backup': True,
            'archive_reason': 'workflow-reset',
            'source_tree_sha256': tree_sha256(
                root / f'docs/specs/active/{spec_id}'
            ),
        })
    runtime, runtime_findings = _runtime_operations(
        root,
        scope='session',
        session_id=old_session.get('session_id'),
        task_incarnation_id=None,
    )
    operations.extend(runtime)
    operations.extend(_cancel_request_operations(
        root, task_id=None, action='workflow-reset'
    ))
    new_session = {
        **empty_session(),
        'session_id': str(uuid.uuid4()),
        'generation': int(old_session.get('generation') or 0) + 1,
        'created_at': None,
    }
    new_spec_id = None
    if request.get('create_new_spec'):
        new_spec_id = next_work_id(root, 'SPEC')
        operations.append({
            'op': 'create-spec',
            'path': f'docs/specs/active/{new_spec_id}',
            'spec_id': new_spec_id,
            'title': str(request.get('new_spec_title') or 'Новый SPEC').strip(),
            'session_id': new_session['session_id'],
            'session_generation': new_session['generation'],
            'backup': False,
        })
        new_session['active_spec_id'] = new_spec_id
    new_task_id = None
    if request.get('create_new_task'):
        new_task_id = next_work_id(root, 'TASK')
        link = (
            new_spec_id if request.get('link_new_task_to_new_spec')
            else request.get('source_spec_id')
        )
        operations.append({
            'op': 'create-task',
            'path': f'docs/tasks/active/{new_task_id}',
            'task_id': new_task_id,
            'title': str(request.get('new_task_title') or 'Новая TASK').strip(),
            'task_incarnation_id': str(uuid.uuid4()),
            'source_spec_id': link,
            'session_id': new_session['session_id'],
            'session_generation': new_session['generation'],
            'backup': False,
        })
        new_session['active_task_id'] = new_task_id
    operations.append({
        'op': 'write-json',
        'path': CURRENT_SESSION,
        'data': new_session,
        'backup': (root / CURRENT_SESSION).exists(),
    })
    plan = {
        'schema_version': 1,
        'action': 'workflow-reset',
        'request': deepcopy(request),
        'source_project_fingerprint': project_fingerprint(root, manifest),
        'package_tree_sha256': package_tree_hash(manifest),
        'source_revision': semantic_hash({
            'session': old_session,
            'tasks': [tree_sha256(root / f'docs/tasks/active/{x}') for x in tasks],
            'specs': [tree_sha256(root / f'docs/specs/active/{x}') for x in specs],
        }),
        'operations': operations,
        'conflicts': conflicts,
        'findings': runtime_findings,
        'affected_work': {'tasks': tasks, 'specs': specs},
        'new_session': new_session,
        'new_task_id': new_task_id,
        'new_spec_id': new_spec_id,
        'settings_preserved': bool(request.get('preserve_settings', True)),
        'post_checks': ['session-isolation', 'system-audit'],
    }
    return _finish_plan(plan)


def _remove_path(path: Path) -> None:
    io_path = _io_path(path)
    if not io_path.exists() and not io_path.is_symlink():
        return
    if io_path.is_symlink():
        io_path.unlink()
    elif io_path.is_dir():
        shutil.rmtree(io_path)
    else:
        io_path.unlink()


def _prune_empty_parents(path: Path, root: Path) -> None:
    root = root.resolve()
    current = path
    while current != root:
        try:
            current.relative_to(root)
        except ValueError:
            return
        if current.name == '.agent-system':
            return
        try:
            current.rmdir()
        except OSError:
            return
        current = current.parent


def _copy_path(source: Path, destination: Path) -> None:
    io_source = _io_path(source)
    io_destination = _io_path(destination)
    io_destination.parent.mkdir(parents=True, exist_ok=True)
    if io_source.is_dir():
        shutil.copytree(io_source, io_destination)
    else:
        shutil.copy2(io_source, io_destination)


def _backup_paths(
    root: Path,
    relatives: list[str],
    backup_root: Path,
    *,
    backup_reference_root: Path | None = None,
    target_root_kind: str = 'control',
) -> list[dict]:
    reference_root = backup_reference_root or root
    records = []
    for rel in sorted(set(relatives)):
        target = safe_target(root, rel)
        record = {
            'path': rel,
            'target_root': target_root_kind,
            'original_kind': (
                'directory' if target.is_dir()
                else ('file' if target.is_file() else 'missing')
            ),
            'original_sha256': tree_sha256(target),
            'backup_path': None,
            'permissions': (
                stat.S_IMODE(target.stat().st_mode) if target.exists() else None
            ),
        }
        if target.exists():
            backup_key = hashlib.sha256(
                f'{target_root_kind}:{rel}'.encode('utf-8')
            ).hexdigest()[:20]
            saved = backup_root / backup_key
            _copy_path(target, saved)
            if tree_sha256(saved) != record['original_sha256']:
                raise LifecycleError(
                    'BACKUP_FAILED', 'Backup hash mismatch', path=rel
                )
            record['backup_path'] = saved.relative_to(
                reference_root
            ).as_posix()
        records.append(record)
    write_json(backup_root / 'MANIFEST.json', {
        'schema_version': 1,
        'records': records,
    })
    # Verify the persisted manifest and every copied item before first write.
    persisted = read_json(backup_root / 'MANIFEST.json')
    for record in persisted['records']:
        if record['backup_path']:
            saved = safe_target(
                reference_root,
                record['backup_path'],
                allow_missing=False,
            )
            if tree_sha256(saved) != record['original_sha256']:
                raise LifecycleError(
                    'BACKUP_FAILED', 'Persisted backup mismatch',
                    path=record['path'],
                )
    return records


def _rollback_records(
    root: Path,
    records: list[dict],
    product_root: Path | None = None,
) -> tuple[bool, list[str]]:
    errors = []
    for record in reversed(records):
        rel = str(record['path'])
        try:
            target_root = (
                product_root
                if record.get('target_root') == 'product' and product_root
                else root
            )
            target = safe_target(target_root, rel)
            _remove_path(target)
            if record.get('backup_path'):
                saved = safe_target(
                    root, str(record['backup_path']), allow_missing=False
                )
                _copy_path(saved, target)
                if tree_sha256(target) != record.get('original_sha256'):
                    raise LifecycleError(
                        'ROLLBACK_FAILED', 'Rollback hash mismatch', path=rel
                    )
            elif target.exists():
                raise LifecycleError(
                    'ROLLBACK_FAILED', 'New target still exists', path=rel
                )
            if record.get('original_kind') == 'missing':
                _prune_empty_parents(target.parent, target_root)
        except Exception as exc:
            errors.append(f'{rel}: {exc}')
    return not errors, errors


def _operation_paths(operation: dict) -> list[str]:
    result = [str(operation['path'])] if operation.get('path') else []
    if operation.get('source'):
        result.append(str(operation['source']))
    return result


def _copy_template_tree(
    root: Path,
    source_rel: str,
    destination_rel: str,
) -> Path:
    source = safe_target(root, source_rel, allow_missing=False)
    destination = safe_target(root, destination_rel)
    if destination.exists():
        raise LifecycleError(
            'DESTINATION_EXISTS', 'Generated destination exists',
            path=destination_rel,
        )
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(source, destination)
    return destination


def _run_post_checks(
    root: Path,
    package_root: Path,
    manifest: dict,
    plan: dict,
    product_root: Path | None = None,
) -> list[dict]:
    results: list[dict] = []
    action = str(plan.get('action'))
    if action in {'install', 'repair', 'update'}:
        target_manifest = safe_target(
            root, PACKAGE_MANIFEST, allow_missing=False
        )
        if sha256_file(target_manifest) != sha256_file(
            package_root / PACKAGE_MANIFEST
        ):
            raise LifecycleError(
                'POST_CHECK_FAILED', 'Installed package manifest is stale'
            )
        state = read_json(safe_target(
            root, INSTALL_STATE, allow_missing=False
        ))
        if (
            state.get('portable_template') is not False
            or state.get('installed_package_tree_sha256')
            != package_tree_hash(manifest)
        ):
            raise LifecycleError(
                'POST_CHECK_FAILED', 'Installed state binding is invalid'
            )
        for row in state.get('managed_entries', []):
            rel = validate_relative_path(str(row.get('path') or ''))
            target = safe_target(root, rel, allow_missing=False)
            if not target.is_file() or sha256_file(target) != row.get(
                'installed_sha256'
            ):
                raise LifecycleError(
                    'POST_CHECK_FAILED',
                    'Managed entry does not match install state',
                    path=rel,
                )
        inspection = inspect_project(root, package_root)
        if inspection.get('status') != 'INSTALLED_HEALTHY':
            raise LifecycleError(
                'POST_CHECK_FAILED',
                f"Unexpected installed status: {inspection.get('status')}",
            )
        results.extend([
            {'id': 'package-manifest', 'status': 'PASSED'},
            {'id': 'install-state', 'status': 'PASSED'},
            {'id': 'managed-files', 'status': 'PASSED'},
        ])

    session_path = safe_target(root, CURRENT_SESSION)
    if session_path.is_file():
        session = read_json(session_path)
        if (
            session.get('schema_version') != 1
            or not isinstance(session.get('generation'), int)
        ):
            raise LifecycleError(
                'POST_CHECK_FAILED', 'Current session schema is invalid'
            )
        results.append({'id': 'session-schema', 'status': 'PASSED'})

    config_path = safe_target(root, 'agent-system.config.json')
    codex_path = safe_target(root, '.codex/config.toml')
    if config_path.is_file():
        if not isinstance(read_json(config_path), dict):
            raise LifecycleError(
                'POST_CHECK_FAILED', 'System config root is invalid'
            )
        results.append({'id': 'system-config', 'status': 'PASSED'})
    if codex_path.is_file():
        tomllib.loads(codex_path.read_text(encoding='utf-8-sig'))
        results.append({'id': 'codex-config', 'status': 'PASSED'})

    for operation in plan.get('operations', []):
        if not operation.get('product_restore'):
            continue
        rel = str(operation['path'])
        target_root = product_root or root
        if tree_sha256(safe_target(target_root, rel)) != operation.get(
            'baseline_sha256'
        ):
            raise LifecycleError(
                'POST_CHECK_FAILED',
                'Product restore hash verification failed',
                path=rel,
            )
    if any(op.get('product_restore') for op in plan.get('operations', [])):
        results.append({'id': 'baseline-hashes', 'status': 'PASSED'})
    return results


def _apply_operation(
    root: Path,
    package_root: Path,
    manifest: dict,
    operation: dict,
    transaction_id: str,
    product_root: Path | None = None,
) -> None:
    op = operation['op']
    rel = str(operation.get('path') or '')
    target_root = (
        product_root
        if operation.get('product_restore') and product_root
        else root
    )
    target = safe_target(target_root, rel) if rel else None
    if op == 'materialize-package-file':
        row = next(
            item for item in manifest['files'] if item['path'] == rel
        )
        payload = materialized_bytes(package_root, row, target)
        if sha256_bytes(payload) != operation['desired_sha256']:
            raise LifecycleError(
                'STALE_PLAN', 'Materialized content changed', path=rel
            )
        atomic_write(target, payload)
    elif op == 'copy-package-manifest':
        source = package_root / PACKAGE_MANIFEST
        if sha256_file(source) != operation['source_sha256']:
            raise LifecycleError('PACKAGE_TAMPERED', 'Manifest changed')
        atomic_write(target, source.read_bytes())
    elif op == 'write-install-state':
        managed = []
        for row in manifest['files']:
            if row.get('ownership') == 'generated':
                continue
            item = safe_target(root, str(row['path']))
            if item.is_file():
                managed.append({
                    'path': row['path'],
                    'ownership': row.get('ownership', 'replace-owned'),
                    'merge_strategy': row.get(
                        'merge_strategy',
                        row.get('ownership', 'replace-owned'),
                    ),
                    'installed_sha256': sha256_file(item),
                })
        previous = {}
        if target.is_file():
            try:
                previous = read_json(target)
            except Exception:
                previous = {}
        data = {
            'schema_version': 1,
            'installation_id': (
                previous.get('installation_id')
                if previous.get('installation_id')
                and not previous.get('portable_template')
                else str(uuid.uuid4())
            ),
            'portable_template': False,
            'installed_package_version': manifest.get('source_version'),
            'installed_package_tree_sha256': package_tree_hash(manifest),
            'installed_at': utc_now(),
            'managed_entries': managed,
        }
        write_json(target, data)
    elif op == 'write-json':
        data = deepcopy(operation['data'])
        if rel == CURRENT_SESSION:
            data['created_at'] = data.get('created_at') or utc_now()
            data['lifecycle_transaction_id'] = transaction_id
        if data.get('closed_at') is None and data.get('status', '').startswith(
            'cancelled_by_'
        ):
            data['closed_at'] = utc_now()
            data['lifecycle_transaction_id'] = transaction_id
        write_json(target, data)
    elif op == 'move':
        source = safe_target(
            root, str(operation['source']), allow_missing=False
        )
        if target.exists():
            raise LifecycleError(
                'DESTINATION_EXISTS', 'Archive destination exists', path=rel
            )
        source_hash = tree_sha256(source)
        if (
            operation.get('source_tree_sha256')
            and operation.get('source_tree_sha256') != source_hash
        ):
            raise LifecycleError(
                'STALE_PLAN', 'Archive source changed',
                path=str(operation['source']),
            )
        target.parent.mkdir(parents=True, exist_ok=True)
        os.replace(source, target)
        destination_hash = tree_sha256(target)
        receipt = {
            'schema_version': 1,
            'transaction_id': transaction_id,
            'source': operation['source'],
            'destination': rel,
            'reason': operation.get('archive_reason'),
            'source_tree_sha256': source_hash,
            'destination_tree_sha256': destination_hash,
            'archived_at': utc_now(),
        }
        write_json(target / 'archive-receipt.json', receipt)
    elif op == 'delete':
        _remove_path(target)
    elif op == 'restore-baseline-record':
        backup_rel = validate_relative_path(
            str(operation.get('baseline_backup_path') or '')
        )
        saved = safe_target(root, backup_rel, allow_missing=False)
        if tree_sha256(saved) != operation.get('baseline_sha256'):
            raise LifecycleError(
                'BASELINE_TAMPERED',
                'Baseline backup hash mismatch',
                path=rel,
            )
        _remove_path(target)
        _copy_path(saved, target)
        if tree_sha256(target) != operation.get('baseline_sha256'):
            raise LifecycleError(
                'RESTORE_FAILED',
                'Restored product hash does not match baseline',
                path=rel,
            )
    elif op == 'create-task':
        destination = _copy_template_tree(
            root, 'docs/templates/TASK', rel
        )
        for sub in (
            'context', 'evidence/reference', 'evidence/actual',
            'evidence/machine/logs', 'evidence/visual', 'evidence/review',
            'evidence/manual', 'evidence/exceptions',
        ):
            (destination / sub).mkdir(parents=True, exist_ok=True)
        brief = destination / 'brief.md'
        text = brief.read_text(encoding='utf-8')
        atomic_write(
            brief,
            text.replace(
                'TASK-000 — Title',
                f"{operation['task_id']} — {operation['title']}",
            ).encode('utf-8'),
        )
        contract = read_json(destination / 'contract.json')
        contract.update({
            'task_id': operation['task_id'],
            'title': operation['title'],
            'task_incarnation_id': operation['task_incarnation_id'],
            'session_id': operation.get('session_id'),
            'session_generation': operation.get('session_generation'),
            'source_spec_id': operation.get('source_spec_id'),
            'source_spec_lock_sha256': None,
            'task_map_entry_sha256': None,
            'source_spec_generation': None,
        })
        write_json(destination / 'contract.json', contract)
    elif op == 'create-spec':
        destination = _copy_template_tree(
            root, 'docs/templates/SPEC', rel
        )
        overview = destination / 'overview.md'
        text = overview.read_text(encoding='utf-8')
        atomic_write(
            overview,
            text.replace(
                'SPEC-000 — Title',
                f"{operation['spec_id']} — {operation['title']}",
            ).encode('utf-8'),
        )
        for name in ('requirements.json', 'gaps.json', 'task-map.json'):
            path = destination / name
            data = read_json(path)
            data['spec_id'] = operation['spec_id']
            if name == 'requirements.json':
                data['title'] = operation['title']
            data['session_id'] = operation.get('session_id')
            data['session_generation'] = operation.get('session_generation')
            write_json(path, data)
    else:
        raise LifecycleError('INVALID_PLAN', f'Unknown operation: {op}')


def validate_plan(plan: dict) -> None:
    if not isinstance(plan, dict) or plan.get('schema_version') != 1:
        raise LifecycleError('INVALID_PLAN', 'Unsupported plan schema')
    if plan.get('plan_sha256') != _plan_hash(plan):
        raise LifecycleError('INVALID_PLAN', 'Plan hash mismatch')
    if plan.get('conflicts'):
        raise LifecycleError('PLAN_BLOCKED', 'Plan contains conflicts')
    paths = []
    for operation in plan.get('operations', []):
        if operation.get('path'):
            paths.append(validate_relative_path(str(operation['path'])))
        if operation.get('source'):
            paths.append(validate_relative_path(str(operation['source'])))
        if operation.get('baseline_backup_path'):
            validate_relative_path(str(operation['baseline_backup_path']))
    collisions = _case_collision(paths)
    if collisions:
        raise LifecycleError(
            'INVALID_PLAN', f'Case-insensitive operation collision: {collisions}'
        )


def apply_plan(
    project_root: Path | str,
    package_root: Path | str,
    plan: dict,
    *,
    fail_after: int | None = None,
) -> dict:
    root = canonical_project(project_root, require_write=True)
    package, manifest = load_package(package_root)
    validate_plan(plan)
    has_product_operations = any(
        operation.get('product_restore')
        for operation in plan.get('operations', [])
    )
    product_root = (
        resolve_product_root(root, plan.get('product_root'))
        if has_product_operations
        else root
    )
    if plan.get('package_tree_sha256') != package_tree_hash(manifest):
        raise LifecycleError('PACKAGE_TAMPERED', 'Package revision changed')
    current = project_fingerprint(root, manifest)
    if current != plan.get('source_project_fingerprint'):
        raise LifecycleError('STALE_PLAN', 'Project changed after Preview')
    for operation in plan.get('operations', []):
        expected = operation.get('expected_current_sha256')
        if expected is None:
            continue
        rel = str(operation.get('path') or '')
        target_root = (
            product_root if operation.get('product_restore') else root
        )
        if tree_sha256(safe_target(target_root, rel)) != expected:
            raise LifecycleError(
                'STALE_PLAN',
                'Restore target changed after Preview',
                path=rel,
            )
    runtime_root = safe_target(root, LIFECYCLE_RUNTIME)
    runtime_root.mkdir(parents=True, exist_ok=True)
    lock_path = runtime_root / 'apply.lock'
    try:
        fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.write(fd, plan['plan_id'].encode('ascii'))
        os.close(fd)
    except FileExistsError:
        raise LifecycleError(
            'LIFECYCLE_BUSY', 'Another lifecycle operation is active'
        )
    transaction_id = str(uuid.uuid4())
    transaction_key = uuid.UUID(transaction_id).hex[:12]
    transaction_root = root / '.agent-system' / 't' / transaction_key
    backup_root = transaction_root / 'b'
    staging = transaction_root / 's'
    staging.mkdir(parents=True, exist_ok=True)
    affected = []
    control_affected = []
    product_affected = []
    for operation in plan['operations']:
        operation_paths = _operation_paths(operation)
        affected.extend(operation_paths)
        if operation.get('product_restore'):
            product_affected.extend(operation_paths)
        else:
            control_affected.extend(operation_paths)
    records: list[dict] = []
    rollback_verified = None
    rollback_errors: list[str] = []
    try:
        if not has_product_operations:
            records = _backup_paths(root, affected, backup_root)
        else:
            if control_affected:
                records.extend(_backup_paths(
                    root,
                    control_affected,
                    backup_root / 'control',
                ))
            if product_affected:
                records.extend(_backup_paths(
                    product_root,
                    product_affected,
                    backup_root / 'product',
                    backup_reference_root=root,
                    target_root_kind='product',
                ))
            write_json(backup_root / 'MANIFEST.json', {
                'schema_version': 2,
                'records': records,
            })
        applied = 0
        for operation in plan['operations']:
            # Revalidate every target immediately before mutation.
            for rel in _operation_paths(operation):
                safe_target(
                    product_root
                    if operation.get('product_restore')
                    else root,
                    rel,
                )
            _apply_operation(
                root,
                package,
                manifest,
                operation,
                transaction_id,
                product_root,
            )
            applied += 1
            if fail_after and applied >= fail_after:
                raise RuntimeError('injected lifecycle transaction failure')
        post_checks = _run_post_checks(
            root, package, manifest, plan, product_root
        )
        post_state = {
            **{
                rel: path_snapshot(root, rel)
                for rel in sorted(set(control_affected))
            },
            **{
                f'product:{rel}': path_snapshot(product_root, rel)
                for rel in sorted(set(product_affected))
            },
        }
        receipt = {
            'schema_version': 1,
            'transaction_id': transaction_id,
            'action': plan['action'],
            'status': 'committed',
            'committed_at': utc_now(),
            'plan_id': plan['plan_id'],
            'plan_sha256': plan['plan_sha256'],
            'package_tree_sha256': package_tree_hash(manifest),
            'backup_manifest': (
                backup_root / 'MANIFEST.json'
            ).relative_to(root).as_posix(),
            'affected_paths': sorted({
                *control_affected,
                *(f'product:{rel}' for rel in product_affected),
            }),
            'post_state': post_state,
            'post_checks': post_checks,
            'rollback_available': True,
            'contains_absolute_project_path': False,
        }
        receipt_path = (
            root / 'docs/agent-system/receipts/lifecycle'
            / f'{transaction_id}.json'
        )
        write_json(receipt_path, receipt)
        shutil.rmtree(staging, ignore_errors=True)
        return {
            'verdict': 'APPLIED',
            'transaction_id': transaction_id,
            'action': plan['action'],
            'receipt': receipt_path.relative_to(root).as_posix(),
            'backup': backup_root.relative_to(root).as_posix(),
            'operations_applied': len(plan['operations']),
            'rollback_available': True,
        }
    except Exception as exc:
        rollback_verified, rollback_errors = _rollback_records(
            root, records, product_root
        )
        if not rollback_verified:
            emergency = transaction_root / 'EMERGENCY.json'
            write_json(emergency, {
                'schema_version': 1,
                'transaction_id': transaction_id,
                'status': 'rollback-incomplete',
                'errors': rollback_errors,
            })
        raise LifecycleError(
            'APPLY_FAILED' if rollback_verified else 'EMERGENCY',
            f'{exc}; rollback_verified={rollback_verified}',
        )
    finally:
        try:
            lock_path.unlink(missing_ok=True)
        except OSError:
            pass


def create_rollback_plan(
    project_root: Path | str,
    package_root: Path | str,
    transaction_id: str,
) -> dict:
    root = canonical_project(project_root)
    _, manifest = load_package(package_root)
    if not re.fullmatch(r'[0-9a-fA-F-]{36}', transaction_id):
        raise LifecycleError('INVALID_REQUEST', 'Invalid transaction id')
    receipt_path = safe_target(
        root,
        f'docs/agent-system/receipts/lifecycle/{transaction_id}.json',
        allow_missing=False,
    )
    receipt = read_json(receipt_path)
    conflicts = []
    for rel, expected in receipt.get('post_state', {}).items():
        actual = path_snapshot(root, rel)
        if actual != expected:
            conflicts.append({
                'code': 'ROLLBACK_CONFLICT',
                'path': rel,
                'expected': expected,
                'actual': actual,
            })
    backup_manifest = safe_target(
        root, str(receipt.get('backup_manifest')), allow_missing=False
    )
    backup = read_json(backup_manifest)
    plan = {
        'schema_version': 1,
        'action': 'rollback',
        'request': {'transaction_id': transaction_id},
        'source_project_fingerprint': project_fingerprint(root, manifest),
        'package_tree_sha256': package_tree_hash(manifest),
        'source_revision': semantic_hash(receipt),
        'operations': [{
            'op': 'restore-backup-records',
            'path': receipt.get('backup_manifest'),
            'records': backup.get('records', []),
            'backup': False,
        }],
        'conflicts': conflicts,
        'post_checks': ['backup-hashes', 'system-audit'],
    }
    return _finish_plan(plan)


def apply_rollback_plan(
    project_root: Path | str,
    package_root: Path | str,
    plan: dict,
) -> dict:
    root = canonical_project(project_root, require_write=True)
    _, manifest = load_package(package_root)
    validate_plan(plan)
    if plan.get('action') != 'rollback':
        raise LifecycleError('INVALID_PLAN', 'Expected rollback plan')
    if project_fingerprint(root, manifest) != plan['source_project_fingerprint']:
        raise LifecycleError('STALE_PLAN', 'Project changed after rollback preview')
    records = plan['operations'][0].get('records', [])
    for record in records:
        if record.get('backup_path'):
            saved = safe_target(
                root, str(record['backup_path']), allow_missing=False
            )
            if tree_sha256(saved) != record.get('original_sha256'):
                raise LifecycleError(
                    'BACKUP_TAMPERED',
                    'Rollback backup hash mismatch',
                    path=str(record.get('path')),
                )
    passed, errors = _rollback_records(root, records)
    if not passed:
        raise LifecycleError('ROLLBACK_FAILED', '; '.join(errors))
    return {
        'verdict': 'ROLLED_BACK',
        'transaction_id': plan['request']['transaction_id'],
        'restored_paths': len(records),
        'verified': True,
    }


def create_task_baseline(
    project_root: Path | str,
    task_id: str,
    planned_paths: list[str],
    product_root: Path | str | None = None,
) -> dict:
    root = canonical_project(project_root, require_write=True)
    product = resolve_product_root(
        root, product_root, require_write=True
    )
    task, contract = _task_contract(root, task_id)
    incarnation = contract.get('task_incarnation_id')
    if not incarnation:
        raise LifecycleError(
            'TASK_INCARNATION_REQUIRED', 'TASK has no incarnation', path=task_id
        )
    unique = sorted({validate_relative_path(item) for item in planned_paths})
    baseline_root = safe_target(
        root, f'.agent-system/task-baselines/{incarnation}'
    )
    if baseline_root.exists():
        receipt = read_json(baseline_root / 'receipt.json')
        if baseline_product_root(root, receipt) != product:
            raise LifecycleError(
                'BASELINE_ROOT_MISMATCH',
                'Existing baseline belongs to another product root',
                path=task_id,
            )
        return {**receipt, 'idempotent': True}
    baseline_root.mkdir(parents=True)
    records = _backup_paths(
        product,
        unique,
        baseline_root / 'backup',
        backup_reference_root=root,
        target_root_kind='product',
    )
    product_reference = '.' if product == root else '..'
    receipt = {
        'schema_version': 2,
        'task_id': task_id,
        'task_incarnation_id': incarnation,
        'created_at': utc_now(),
        'control_plane_root': '.',
        'product_root': product_reference,
        'workspace_fingerprint': semantic_hash([
            path_snapshot(product, rel) for rel in unique
        ]),
        'planned_paths': unique,
        'records': records,
        'verified': True,
    }
    write_json(baseline_root / 'receipt.json', receipt)
    evidence = task / 'evidence/machine/task-baseline-receipt.json'
    write_json(evidence, {
        key: value for key, value in receipt.items() if key != 'records'
    })
    return receipt


def _valid_receipt_hash(data: dict) -> bool:
    expected = data.get('receipt_hash')
    clean = dict(data)
    clean.pop('receipt_hash', None)
    return bool(expected) and expected == semantic_hash(clean)


def _baseline_restore_details(
    root: Path,
    task_id: str,
) -> tuple[list[dict], list[dict], dict]:
    task, contract = _task_contract(root, task_id)
    incarnation = contract.get('task_incarnation_id')
    session = _read_session(root)
    conflicts: list[dict] = []
    if (
        session.get('active_task_id') != task_id
        or session.get('session_id') != contract.get('session_id')
        or session.get('generation') != contract.get('session_generation')
        or _directory_ids(root / 'docs/tasks/active', 'TASK-') != [task_id]
    ):
        conflicts.append({
            'code': 'RESTORE_CONFLICT',
            'path': task_id,
            'message': 'TASK is not the sole current-session active work',
        })

    receipt_path = safe_target(
        root,
        f'.agent-system/task-baselines/{incarnation}/receipt.json',
        allow_missing=False,
    )
    receipt = read_json(receipt_path)
    if (
        receipt.get('verified') is not True
        or receipt.get('task_id') != task_id
        or receipt.get('task_incarnation_id') != incarnation
    ):
        raise LifecycleError(
            'BASELINE_TAMPERED', 'Baseline identity is invalid', path=task_id
        )
    product = baseline_product_root(root, receipt)
    for record in receipt.get('records', []):
        backup_rel = record.get('backup_path')
        if backup_rel:
            saved = safe_target(root, str(backup_rel), allow_missing=False)
            if tree_sha256(saved) != record.get('original_sha256'):
                raise LifecycleError(
                    'BASELINE_TAMPERED',
                    'Baseline item hash mismatch',
                    path=str(record.get('path')),
                )

    result_path = task / 'evidence/machine/task-result-manifest.json'
    verdict_path = task / 'final-verdict.json'
    if not result_path.is_file() or not verdict_path.is_file():
        conflicts.append({
            'code': 'RESTORE_CONFLICT',
            'path': task_id,
            'message': 'Verified current-task result manifest is unavailable',
        })
        return [], conflicts, receipt
    result = read_json(result_path)
    verdict = read_json(verdict_path)
    if (
        not _valid_receipt_hash(result)
        or not _valid_receipt_hash(verdict)
        or verdict.get('verdict') not in {
            'PASSED', 'PASSED_WITH_DEBT', 'ACCEPTED_WITH_WAIVER'
        }
        or result.get('verified') is not True
        or result.get('task_id') != task_id
        or result.get('task_incarnation_id') != incarnation
        or result.get('session_id') != contract.get('session_id')
        or result.get('session_generation') != contract.get(
            'session_generation'
        )
        or result.get('contract_sha256') != verdict.get('contract_sha256')
        or result.get('source_fingerprint') != verdict.get(
            'source_fingerprint'
        )
        or result.get('baseline_receipt_sha256') != sha256_file(receipt_path)
    ):
        conflicts.append({
            'code': 'RESTORE_CONFLICT',
            'path': task_id,
            'message': 'Task result proof is stale or invalid',
        })
        return [], conflicts, receipt

    result_by_path = {
        str(row.get('path')): row for row in result.get('records', [])
    }
    operations: list[dict] = []
    for record in receipt.get('records', []):
        rel = validate_relative_path(str(record['path']))
        current_sha = tree_sha256(safe_target(product, rel))
        baseline_sha = record.get('original_sha256')
        if current_sha == baseline_sha:
            continue
        result_row = result_by_path.get(rel)
        if (
            not result_row
            or result_row.get('baseline_sha256') != baseline_sha
            or result_row.get('result_sha256') != current_sha
        ):
            conflicts.append({
                'code': 'RESTORE_CONFLICT',
                'path': rel,
                'message': 'Current file is not the verified TASK result',
            })
            continue
        if record.get('original_kind') == 'missing':
            operations.append({
                'op': 'delete',
                'path': rel,
                'expected_current_sha256': current_sha,
                'baseline_sha256': baseline_sha,
                'backup': True,
                'product_restore': True,
            })
        else:
            operations.append({
                'op': 'restore-baseline-record',
                'path': rel,
                'baseline_backup_path': record.get('backup_path'),
                'expected_current_sha256': current_sha,
                'baseline_sha256': baseline_sha,
                'backup': True,
                'product_restore': True,
            })
    return operations, conflicts, receipt


def create_baseline_restore_plan(
    project_root: Path | str,
    package_root: Path | str,
    task_id: str,
) -> dict:
    root = canonical_project(project_root)
    _, manifest = load_package(package_root)
    _, contract = _task_contract(root, task_id)
    incarnation = contract.get('task_incarnation_id')
    operations, conflicts, receipt = _baseline_restore_details(root, task_id)
    plan = {
        'schema_version': 1,
        'action': 'baseline-restore',
        'request': {'task_id': task_id, 'task_incarnation_id': incarnation},
        'product_root': str(receipt.get('product_root') or '.'),
        'source_project_fingerprint': project_fingerprint(root, manifest),
        'package_tree_sha256': package_tree_hash(manifest),
        'source_revision': semantic_hash({
            'baseline': receipt,
            'operations': operations,
        }),
        'operations': operations,
        'conflicts': conflicts,
        'post_checks': ['baseline-hashes'],
    }
    return _finish_plan(plan)


def context_identity(root: Path, task: Path, contract: dict) -> dict:
    session = _read_session(root)
    return {
        'session_id': session.get('session_id'),
        'generation': session.get('generation'),
        'task_incarnation_id': contract.get('task_incarnation_id'),
        'task_id': contract.get('task_id', task.name),
        'source_spec_id': contract.get('source_spec_id'),
    }


def validate_context_identity(
    root: Path,
    task: Path,
    pack: dict,
) -> tuple[bool, list[str]]:
    contract = read_json(task / 'contract.json')
    expected = context_identity(root, task, contract)
    failures = []
    for key, value in expected.items():
        if pack.get(key) != value:
            failures.append(f'{key} mismatch')
    if task.parent.name != 'active':
        failures.append('TASK is historical, not active')
    return not failures, failures
