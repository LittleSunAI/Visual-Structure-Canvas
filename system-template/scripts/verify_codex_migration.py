from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

from agentlib import ROOT, atomic_write_text, redact_value


RESULTS = ROOT / 'docs/codex-migration/test-results'
SUITES = (
    ('system_audit', ['scripts/system_audit.py', '--strict']),
    ('codex_cli_self_test', ['scripts/codex_cli_self_test.py']),
    ('skill_manifest_audit', ['scripts/skill_manifest_audit.py', '--strict']),
    ('codex_native_self_test', ['scripts/codex_native_self_test.py']),
    ('spec_self_test', ['scripts/spec_self_test.py']),
    ('security_self_test', ['scripts/security_self_test.py']),
    ('model_routing_self_test', ['scripts/model_routing_self_test.py']),
    ('migration_self_test', ['scripts/migration_self_test.py']),
    ('adoption_self_test', ['scripts/adoption_self_test.py']),
    ('optimization_self_test', ['scripts/optimization_self_test.py']),
    ('workflow_self_test', ['scripts/self_test.py']),
    ('package_manifest', ['scripts/package_manifest.py']),
)


def sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode('utf-8')).hexdigest()


def main() -> int:
    RESULTS.mkdir(parents=True, exist_ok=True)
    rows = []
    for suite, args in SUITES:
        completed = subprocess.run(
            [sys.executable, '-B', *args],
            cwd=ROOT,
            check=False,
            capture_output=True,
            text=True,
            encoding='utf-8',
            errors='replace',
            shell=False,
        )
        stdout = str(redact_value(completed.stdout))
        stderr = str(redact_value(completed.stderr))
        stdout_path = RESULTS / f'{suite}.stdout.log'
        stderr_path = RESULTS / f'{suite}.stderr.log'
        atomic_write_text(stdout_path, stdout)
        atomic_write_text(stderr_path, stderr)
        rows.append({
            'suite': suite,
            'exit_code': completed.returncode,
            'passed': completed.returncode == 0,
            'stdout': stdout_path.relative_to(ROOT).as_posix(),
            'stdout_sha256': sha256_text(stdout),
            'stderr': stderr_path.relative_to(ROOT).as_posix(),
            'stderr_sha256': sha256_text(stderr),
        })

    payload = {
        'schema_version': 1,
        'completed_at': datetime.now(timezone.utc).isoformat(),
        'verdict': 'PASSED' if all(row['passed'] for row in rows) else 'FAILED',
        'suite_count': len(rows),
        'suites': rows,
    }
    atomic_write_text(
        RESULTS / 'summary.json',
        json.dumps(payload, ensure_ascii=False, indent=2) + '\n',
    )
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0 if payload['verdict'] == 'PASSED' else 1


if __name__ == '__main__':
    raise SystemExit(main())
