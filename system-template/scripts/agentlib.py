from __future__ import annotations

import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]

EXCLUDED_DIRS = {
    '.git', '.agent-system', '__pycache__', '.pytest_cache', '.mypy_cache',
    'node_modules', 'dist', 'build', 'Library', 'Temp', 'Logs', '.venv', 'venv',
    '.next', '.nuxt', 'coverage', 'target', 'bin', 'obj'
}
EXCLUDED_PREFIXES = {
    'docs/tasks/active', 'docs/tasks/completed',
    'docs/specs/active', 'docs/specs/completed',
    'artifacts'
}


def canonical_json(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding='utf-8-sig'))


def write_json(path: Path, data: dict) -> None:
    path = safe_project_path(path, allow_missing=True)
    payload = (
        json.dumps(data, ensure_ascii=False, indent=2) + '\n'
    ).encode('utf-8')
    atomic_write_bytes(path, payload)


def atomic_write_bytes(path: Path, payload: bytes) -> None:
    path = safe_project_path(path, allow_missing=True)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        prefix=f'.{path.name}.',
        suffix='.tmp',
        dir=path.parent,
    )
    try:
        with os.fdopen(fd, 'wb') as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, path)
    except Exception:
        try:
            Path(tmp_name).unlink(missing_ok=True)
        except OSError:
            pass
        raise


def atomic_write_text(path: Path, value: str) -> None:
    atomic_write_bytes(path, value.encode('utf-8'))


def update_state(folder: Path, phase: str, **extra: Any) -> None:
    path = folder / 'state.json'
    data = read_json(path) if path.exists() else {'schema_version': 2}
    data['phase'] = phase
    data.update(extra)
    write_json(path, data)


def load_config() -> dict:
    path = ROOT / 'agent-system.config.json'
    return read_json(path) if path.exists() else {}


def contract_hash(task_dir: Path) -> str:
    return sha256_file(task_dir / 'contract.json')


def brief_hash(task_dir: Path) -> str:
    return sha256_file(task_dir / 'brief.md')


def is_excluded(rel: str) -> bool:
    rel = rel.replace('\\', '/').lstrip('./')
    parts = rel.split('/')
    if any(part in EXCLUDED_DIRS for part in parts):
        return True
    return any(rel == prefix or rel.startswith(prefix + '/') for prefix in EXCLUDED_PREFIXES)


def git_state(root: Path = ROOT) -> dict | None:
    try:
        inside = subprocess.run(['git', 'rev-parse', '--is-inside-work-tree'], cwd=root, text=True, capture_output=True)
        if inside.returncode != 0 or inside.stdout.strip() != 'true':
            return None
        head = subprocess.run(['git', 'rev-parse', '--verify', 'HEAD'], cwd=root, text=True, capture_output=True)
        if head.returncode != 0:
            return None  # Unborn repositories are fingerprinted by file scan.
        diff = subprocess.run([
            'git', 'diff', '--binary', 'HEAD', '--', '.',
            ':(exclude)docs/tasks/active/**', ':(exclude)docs/tasks/completed/**',
            ':(exclude)docs/specs/active/**', ':(exclude)docs/specs/completed/**',
            ':(exclude)artifacts/**', ':(exclude).agent-system/**'
        ], cwd=root, capture_output=True)
        untracked = subprocess.run(['git', 'ls-files', '--others', '--exclude-standard'], cwd=root, text=True, capture_output=True)
        untracked_hashes = []
        for rel in sorted(x for x in untracked.stdout.splitlines() if x.strip()):
            p = root / rel
            if p.is_file() and not is_excluded(rel):
                untracked_hashes.append((rel.replace('\\', '/'), sha256_file(p)))
        payload = {
            'head': head.stdout.strip(),
            'diff_sha256': sha256_bytes(diff.stdout),
            'untracked': untracked_hashes,
        }
        payload['fingerprint'] = sha256_bytes(canonical_json(payload))
        return payload
    except OSError:
        return None


def workspace_fingerprint(root: Path = ROOT) -> dict:
    git = git_state(root)
    if git:
        return {'method': 'git', **git}
    entries = []
    for p in sorted(root.rglob('*')):
        if not p.is_file():
            continue
        rel = p.relative_to(root).as_posix()
        if is_excluded(rel):
            continue
        entries.append((rel, sha256_file(p)))
    return {
        'method': 'files',
        'fingerprint': sha256_bytes(canonical_json(entries)),
        'files': len(entries),
    }


def receipt_hash(payload: dict) -> str:
    clean = dict(payload)
    clean.pop('receipt_hash', None)
    return sha256_bytes(canonical_json(clean))


def valid_receipt(data: dict) -> bool:
    return bool(data.get('receipt_hash')) and data.get(
        'receipt_hash'
    ) == receipt_hash(data)


def evidence_manifest(task: Path) -> dict[str, str]:
    base = task / 'evidence'
    if not base.exists():
        return {}
    result = {}
    for candidate in sorted(base.rglob('*')):
        if not candidate.is_file():
            continue
        path = safe_project_path(candidate, base=task)
        result[path.relative_to(task).as_posix()] = sha256_file(path)
    return result


COLLABORATION_EVENT_TYPES = {
    'collab_tool_call',
    'collaboration_tool_call',
    'codex.collaboration.receiver',
}


def runtime_receiver_events(path: Path) -> list[dict[str, str]]:
    path = safe_project_path(path)
    events: list[dict[str, str]] = []

    def visit(value: Any) -> None:
        if isinstance(value, dict):
            if value.get('type') in COLLABORATION_EVENT_TYPES:
                ids: list[str] = []
                single = value.get('receiver_thread_id')
                many = value.get('receiver_thread_ids')
                if isinstance(single, str) and single:
                    ids.append(single)
                if isinstance(many, list):
                    ids.extend(str(item) for item in many if item)
                agent_name = value.get('agent_name', value.get('requested_agent'))
                status = value.get('status')
                if (
                    isinstance(agent_name, str)
                    and agent_name
                    and isinstance(status, str)
                    and status in {'completed', 'failed'}
                ):
                    events.extend({
                        'receiver_thread_id': receiver_id,
                        'agent_name': agent_name,
                        'status': status,
                        'event_type': str(value['type']),
                    } for receiver_id in ids)
            for key, item in value.items():
                visit(item)
        elif isinstance(value, list):
            for item in value:
                visit(item)

    for line in path.read_text(encoding='utf-8', errors='replace').splitlines():
        try:
            visit(json.loads(line))
        except json.JSONDecodeError:
            continue
    return events


def runtime_receiver_ids(path: Path) -> set[str]:
    return {
        item['receiver_thread_id']
        for item in runtime_receiver_events(path)
    }


def final_verdict_freshness(task: Path) -> list[str]:
    """Read-only validation used before presenting a final verdict as current."""
    errors: list[str] = []
    verdict_path = task / 'final-verdict.json'
    if not verdict_path.exists():
        return ['final verdict is missing']
    try:
        verdict = read_json(verdict_path)
    except Exception as exc:
        return [f'final verdict is unreadable: {exc}']
    if not valid_receipt(verdict):
        errors.append('final verdict receipt hash is invalid')
    contract = task / 'contract.json'
    brief = task / 'brief.md'
    route = task / 'routing.json'
    lock = task / 'plan-lock.json'
    expected_files = (
        ('contract_sha256', contract),
        ('brief_sha256', brief),
        ('routing_sha256', route),
        ('plan_lock_sha256', lock),
    )
    for field, path in expected_files:
        if not path.is_file() or verdict.get(field) != sha256_file(path):
            errors.append(f'{field} is missing or stale')
    if verdict.get('source_fingerprint') != workspace_fingerprint(
        ROOT
    ).get('fingerprint'):
        errors.append('source fingerprint is stale')
    try:
        if verdict.get('evidence_dependencies') != evidence_manifest(task):
            errors.append('evidence dependency manifest is stale')
    except ValueError as exc:
        errors.append(f'evidence dependency path is unsafe: {exc}')

    receipt_checks = (
        (
            'machine_check_receipt_hash',
            task / 'evidence/machine/check-receipt.json',
        ),
        (
            'technical_review_receipt_hash',
            task / 'evidence/review/review.json',
        ),
        (
            'adversarial_review_receipt_hash',
            task / 'evidence/review/adversarial.json',
        ),
    )
    for field, path in receipt_checks:
        expected = verdict.get(field)
        if expected is None:
            continue
        if not path.is_file():
            errors.append(f'{field} file is missing')
            continue
        try:
            receipt = read_json(path)
        except Exception as exc:
            errors.append(f'{field} file is unreadable: {exc}')
            continue
        if not valid_receipt(receipt) or receipt.get('receipt_hash') != expected:
            errors.append(f'{field} is invalid or stale')
        if field == 'machine_check_receipt_hash':
            for result in receipt.get('results', []):
                for stream in ('stdout', 'stderr'):
                    rel = result.get(f'{stream}_log')
                    digest = result.get(f'{stream}_log_sha256')
                    if not rel:
                        continue
                    try:
                        log = safe_project_path(str(rel))
                    except ValueError:
                        errors.append(f'{stream} log path is unsafe')
                        continue
                    if not log.is_file() or sha256_file(log) != digest:
                        errors.append(f'{stream} log is missing or stale')
    return errors


def _has_reparse_point(path: Path) -> bool:
    try:
        stat = path.lstat()
    except OSError:
        return False
    return bool(
        path.is_symlink()
        or getattr(stat, 'st_file_attributes', 0) & 0x400
    )


def safe_project_path(
    value: str | Path,
    *,
    base: Path = ROOT,
    allow_missing: bool = False,
    reject_reparse: bool = True,
) -> Path:
    """Resolve a path inside base and reject traversal/reparse escapes."""
    raw = str(value)
    candidate = Path(value)
    if not candidate.is_absolute():
        if any(part == '..' for part in candidate.parts):
            raise ValueError(f'path traversal is forbidden: {raw}')
        if re.match(r'^[A-Za-z]:', raw) or raw.startswith(('\\\\', '//')):
            raise ValueError(f'drive/UNC path is forbidden: {raw}')
        candidate = base / candidate
    base_resolved = base.resolve(strict=True)
    resolved = candidate.resolve(strict=not allow_missing)
    try:
        resolved.relative_to(base_resolved)
    except ValueError as exc:
        raise ValueError(f'path escapes allowed root: {raw}') from exc
    if reject_reparse:
        current = candidate.absolute()
        chain = []
        while True:
            chain.append(current)
            if current == base.absolute() or current.parent == current:
                break
            current = current.parent
        for part in reversed(chain):
            if part.exists() and _has_reparse_point(part):
                raise ValueError(f'reparse point is forbidden: {part}')
    if not allow_missing and not resolved.exists():
        raise ValueError(f'path does not exist: {raw}')
    return resolved


def resolve_active_task(value: str | Path) -> Path:
    raw = Path(value)
    if raw.is_absolute() or raw.parts[:3] == ('docs', 'tasks', 'active'):
        task = safe_project_path(raw)
    else:
        task = safe_project_path(raw, base=ROOT / 'docs' / 'tasks' / 'active')
    base = (ROOT / 'docs' / 'tasks' / 'active').resolve()
    try:
        task.relative_to(base)
    except ValueError as exc:
        raise ValueError('TASK must be under docs/tasks/active') from exc
    if not re.fullmatch(r'TASK-\d{3,}', task.name):
        raise ValueError(f'invalid active TASK directory: {task.name}')
    return task


def resolve_active_spec(value: str | Path) -> Path:
    raw = Path(value)
    if raw.is_absolute() or raw.parts[:3] == ('docs', 'specs', 'active'):
        spec = safe_project_path(raw)
    else:
        spec = safe_project_path(raw, base=ROOT / 'docs' / 'specs' / 'active')
    base = (ROOT / 'docs' / 'specs' / 'active').resolve()
    try:
        spec.relative_to(base)
    except ValueError as exc:
        raise ValueError('SPEC must be under docs/specs/active') from exc
    if not re.fullmatch(r'SPEC-\d{3,}', spec.name):
        raise ValueError(f'invalid active SPEC directory: {spec.name}')
    return spec


SECRET_PATTERNS = (
    re.compile(r'(?i)(authorization\s*:\s*bearer\s+)[^\s]+'),
    re.compile(r'(?i)\bsk-[A-Za-z0-9_-]{16,}\b'),
    re.compile(r'(?i)\bgh[opusr]_[A-Za-z0-9]{20,}\b'),
    re.compile(r'\bAKIA[0-9A-Z]{16}\b'),
    re.compile(
        r'\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.'
        r'[A-Za-z0-9_-]{10,}\b'
    ),
    re.compile(
        r'(?i)\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|COOKIE|'
        r'CONNECTION_STRING)'
        r'\s*[=:]\s*)[^\s]+',
    ),
    re.compile(
        r'(?i)((?:postgres|mysql|mongodb(?:\+srv)?)://)[^\s@]+@'
    ),
    re.compile(r'-----BEGIN [^-]*PRIVATE KEY-----.*?-----END [^-]*PRIVATE KEY-----', re.S),
)


def redact_secrets(value: str) -> str:
    redacted = value
    for pattern in SECRET_PATTERNS:
        if pattern.groups:
            redacted = pattern.sub(r'\1[REDACTED]', redacted)
        else:
            redacted = pattern.sub('[REDACTED PRIVATE KEY]', redacted)
    return redacted


def redact_value(value: Any) -> Any:
    if isinstance(value, str):
        return redact_secrets(value)
    if isinstance(value, list):
        return [redact_value(item) for item in value]
    if isinstance(value, dict):
        return {str(key): redact_value(item) for key, item in value.items()}
    return value


SHELL_META = re.compile(r'[;&|><`\r\n]|\$\(|\|\||&&')
SHELL_WRAPPERS = {
    'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe',
    'bash', 'bash.exe', 'sh', 'zsh', 'fish',
}
DESTRUCTIVE_EXECUTABLES = {
    'rm', 'del', 'erase', 'rd', 'rmdir', 'format', 'mkfs', 'diskpart',
    'shutdown', 'reboot',
}
SAFE_CHECK_EXECUTABLES = {
    'python', 'python.exe', 'py', 'py.exe', 'pytest', 'pytest.exe',
    'ruff', 'ruff.exe', 'mypy', 'mypy.exe', 'npm', 'npm.cmd', 'npx',
    'npx.cmd', 'pnpm', 'pnpm.cmd', 'yarn', 'yarn.cmd', 'node',
    'node.exe', 'dotnet', 'dotnet.exe', 'cargo', 'cargo.exe', 'go',
    'go.exe', 'gradle', 'gradle.bat', 'mvn', 'mvn.cmd', 'make',
    'cmake', 'cmake.exe',
}


def safe_command_argv(command: str | list[str]) -> list[str]:
    if isinstance(command, list):
        argv = [str(item) for item in command]
    else:
        if SHELL_META.search(command):
            raise ValueError('shell syntax is forbidden in check commands')
        argv = shlex.split(command, posix=True)
    if not argv:
        raise ValueError('check command is empty')
    exe = Path(argv[0]).name.lower()
    if Path(argv[0]).name != argv[0] or '/' in argv[0] or '\\' in argv[0]:
        raise ValueError('path-qualified check executable is forbidden')
    if exe in SHELL_WRAPPERS:
        raise ValueError(f'shell wrapper is forbidden: {argv[0]}')
    if exe in DESTRUCTIVE_EXECUTABLES:
        raise ValueError(f'destructive executable is forbidden: {argv[0]}')
    if exe not in SAFE_CHECK_EXECUTABLES:
        raise ValueError(f'check executable is not allowlisted: {argv[0]}')
    resolved_exe = shutil.which(argv[0])
    if not resolved_exe:
        raise ValueError(f'check executable is not resolvable: {argv[0]}')
    resolved_path = Path(resolved_exe).resolve()
    try:
        resolved_path.relative_to(ROOT.resolve())
    except ValueError:
        pass
    else:
        raise ValueError('workspace-local check executable is forbidden')
    if exe in {'python', 'python.exe', 'py', 'py.exe'} and '-c' in argv:
        raise ValueError('inline Python is forbidden in check commands')
    if exe in {'node', 'node.exe'} and any(
        flag in argv for flag in ('-e', '--eval', '-p', '--print')
    ):
        raise ValueError('inline Node.js is forbidden in check commands')
    if any('\x00' in part for part in argv):
        raise ValueError('NUL is forbidden in check commands')
    return argv


def project_tempdir(prefix: str) -> tempfile.TemporaryDirectory[str]:
    # Runtime sandboxes must never share names with historical tracked
    # test-runs that may exist in an imported package.
    base = ROOT / 'artifacts' / '.runtime-test-runs'
    base.mkdir(parents=True, exist_ok=True)
    return tempfile.TemporaryDirectory(prefix=prefix, dir=base)


def reissue_route_lock(folder: Path, *, kind: str, reason: str) -> dict | None:
    """Back up and reissue only route/control metadata after policy changes."""
    lock_name = 'plan-lock.json' if kind == 'task' else 'spec-lock.json'
    lock_path = folder / lock_name
    route_path = folder / 'routing.json'
    if not lock_path.exists() or not route_path.exists():
        return None
    old_bytes = lock_path.read_bytes()
    old_hash = sha256_bytes(old_bytes)
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    history = folder / 'migration' / 'lock-history' / f'{stamp}-{lock_name}'
    atomic_write_bytes(history, old_bytes)
    if sha256_file(history) != old_hash:
        raise RuntimeError('lock backup verification failed')
    lock = read_json(lock_path)
    if kind == 'task':
        lock['routing_sha256'] = sha256_file(route_path)
        refreshed = {}
        for rel in lock.get('control_files', {}):
            path = safe_project_path(rel)
            if not path.is_file():
                raise ValueError(f'locked control file is missing: {rel}')
            refreshed[rel] = sha256_file(path)
        lock['control_files'] = refreshed
        lock['control_plane_version'] = (
            ROOT / 'VERSION.txt'
        ).read_text(encoding='utf-8').strip()
    else:
        lock.setdefault('files', {})['routing.json'] = sha256_file(route_path)
    lock['reissued_at'] = datetime.now(timezone.utc).isoformat()
    lock['reissue_reason'] = reason
    write_json(lock_path, lock)
    receipt = {
        'schema_version': 1,
        'kind': f'{kind}-route-lock-reissue',
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'reason': reason,
        'old_lock_sha256': old_hash,
        'backup_path': history.relative_to(ROOT).as_posix(),
        'new_lock_sha256': sha256_file(lock_path),
        'product_content_changed': False,
    }
    receipt['receipt_hash'] = receipt_hash(receipt)
    write_json(
        folder / 'migration' / 'receipts' / f'{stamp}-route-lock.json',
        receipt,
    )
    return receipt


def ensure_exact_verdict(value: str, allowed: set[str], field: str = 'verdict') -> None:
    if value not in allowed:
        raise ValueError(f"{field} must be exactly one of {sorted(allowed)}, got {value!r}")


def image_dimensions(path: Path) -> tuple[int, int] | None:
    """Return dimensions for PNG/JPEG without external dependencies."""
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if len(data) >= 24 and data[:8] == b'\x89PNG\r\n\x1a\n':
        return (int.from_bytes(data[16:20], 'big'), int.from_bytes(data[20:24], 'big'))
    if len(data) >= 4 and data[:2] == b'\xff\xd8':
        i = 2
        while i + 9 < len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            i += 2
            if marker in (0xD8, 0xD9):
                continue
            if i + 2 > len(data):
                return None
            length = int.from_bytes(data[i:i+2], 'big')
            if length < 2 or i + length > len(data):
                return None
            if marker in {0xC0,0xC1,0xC2,0xC3,0xC5,0xC6,0xC7,0xC9,0xCA,0xCB,0xCD,0xCE,0xCF}:
                if length < 7:
                    return None
                return (int.from_bytes(data[i+5:i+7], 'big'), int.from_bytes(data[i+3:i+5], 'big'))
            i += length
    return None


def safe_task_path(task: Path, relative: str) -> Path | None:
    try:
        raw = Path(relative)
        if raw.is_absolute() or '..' in raw.parts:
            return None
        candidate = safe_project_path(
            task / raw,
            base=task,
            allow_missing=True,
        )
        return candidate
    except Exception:
        return None


def load_quality_exceptions(task_dir: Path, contract: dict | None = None) -> tuple[dict[str, dict], list[str]]:
    """Load and validate user-authorized defer/waive receipts keyed by criterion id."""
    contract = contract or read_json(task_dir / 'contract.json')
    criteria = {str(c.get('id')): c for c in contract.get('criteria', []) if isinstance(c, dict)}
    folder = task_dir / 'evidence' / 'exceptions'
    receipts: dict[str, dict] = {}
    errors: list[str] = []
    if not folder.exists():
        return receipts, errors

    expected_contract = contract_hash(task_dir)
    for path in sorted(folder.glob('*.json')):
        try:
            data = read_json(path)
        except Exception as exc:
            errors.append(f'invalid quality exception {path.name}: {exc}')
            continue
        if data.get('receipt_hash') != receipt_hash(data):
            errors.append(f'quality exception hash is invalid: {path.name}')
            continue
        cid = str(data.get('criterion_id', '')).strip()
        action = data.get('action')
        if cid not in criteria:
            errors.append(f'quality exception targets unknown criterion {cid!r}')
            continue
        if action not in {'defer', 'waive'}:
            errors.append(f'quality exception {path.name} has invalid action')
            continue
        if data.get('contract_sha256') != expected_contract:
            errors.append(f'quality exception {path.name} belongs to another contract')
            continue
        criterion = criteria[cid]
        critical = criterion.get('criticality', 'normal') == 'critical' or criterion.get('waivable', True) is False
        if critical:
            errors.append(f'{cid} is critical/non-waivable and cannot be {action}d')
            continue
        if not str(data.get('reason', '')).strip():
            errors.append(f'quality exception {path.name} has no reason')
            continue
        if action == 'defer':
            followup = str(data.get('followup_task', '')).strip()
            if not followup:
                errors.append(f'{cid} defer receipt has no follow-up task')
                continue
            followup_dir = ROOT / 'docs' / 'tasks' / 'active' / followup
            completed_dir = ROOT / 'docs' / 'tasks' / 'completed' / followup
            if not followup_dir.exists() and not completed_dir.exists():
                errors.append(f'{cid} follow-up task does not exist: {followup}')
                continue
        if cid in receipts:
            errors.append(f'multiple active quality exceptions target {cid}')
            continue
        receipts[cid] = data
    return receipts, errors
