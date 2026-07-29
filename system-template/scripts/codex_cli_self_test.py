from __future__ import annotations

import json
import hashlib
import shutil
import subprocess

from agentlib import ROOT, atomic_write_text, read_json, redact_value


MODELS = {'gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol'}
RESULTS = ROOT / 'docs/codex-migration/test-results'


def preserve(name: str, value: str) -> dict:
    clean = str(redact_value(value))
    path = RESULTS / f'codex-cli-{name}.log'
    atomic_write_text(path, clean)
    return {
        'path': path.relative_to(ROOT).as_posix(),
        'sha256': hashlib.sha256(clean.encode('utf-8')).hexdigest(),
    }


def run(*args: str, timeout: int = 120) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ['codex', *args], cwd=ROOT, capture_output=True, text=True,
        encoding='utf-8', errors='replace', timeout=timeout, shell=False,
    )


def main() -> int:
    rows: list[tuple[str, bool]] = []
    RESULTS.mkdir(parents=True, exist_ok=True)
    if not shutil.which('codex'):
        print(json.dumps({
            'verdict': 'BLOCKED', 'failures': ['Codex CLI is not installed'],
        }, indent=2))
        return 2

    version = run('--version', timeout=20)
    rows.append((
        'codex_cli_version',
        version.returncode == 0 and 'codex-cli' in version.stdout,
    ))
    catalog = run('debug', 'models', timeout=30)
    try:
        slugs = {
            item.get('slug')
            for item in json.loads(catalog.stdout).get('models', [])
        }
    except Exception:
        slugs = set()
    rows.append((
        'required_model_catalog',
        catalog.returncode == 0 and MODELS <= slugs,
    ))

    strict = run(
        'exec', '--ephemeral', '--skip-git-repo-check', '--strict-config',
        '--sandbox', 'read-only', '--model', 'gpt-5.6-sol', '--json',
        'Do not call tools. Reply with exactly STRICT_CONFIG_OK and nothing else.',
    )
    messages = []
    turn_completed = False
    for line in strict.stdout.splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if event.get('type') == 'turn.completed':
            turn_completed = True
        item = event.get('item', {})
        if item.get('type') == 'agent_message':
            messages.append(item.get('text'))
    rows.append((
        'strict_project_config_runtime',
        strict.returncode == 0
        and turn_completed
        and messages == ['STRICT_CONFIG_OK'],
    ))
    raw_logs = {
        'version_stdout': preserve('version.stdout', version.stdout),
        'version_stderr': preserve('version.stderr', version.stderr),
        'catalog_stdout': preserve('catalog.stdout', catalog.stdout),
        'catalog_stderr': preserve('catalog.stderr', catalog.stderr),
        'strict_stdout': preserve('strict.stdout', strict.stdout),
        'strict_stderr': preserve('strict.stderr', strict.stderr),
    }

    compatibility = read_json(
        ROOT / 'docs/model-routing/codex-cli-compatibility.json'
    )
    smoke = compatibility.get('custom_agent_child_smoke', {})
    truthful_unverified = (
        smoke.get('result') == 'UNVERIFIED'
        and smoke.get('receiver_thread_ids') == []
        and smoke.get('child_completion_observed') is False
        and smoke.get('root_text_accepted_as_evidence') is False
        and compatibility.get('overall') == 'PARTIAL'
    )
    rows.append(('custom_agent_smoke_truthful_unverified', truthful_unverified))

    failures = [name for name, passed in rows if not passed]
    print(json.dumps({
        'verdict': 'PASSED' if not failures else 'FAILED',
        'scenarios': len(rows),
        'results': [{'id': name, 'passed': passed} for name, passed in rows],
        'failures': failures,
        'cli_version': version.stdout.strip(),
        'custom_agent_child_smoke': 'UNVERIFIED_SEPARATE_EVIDENCE',
        'raw_logs': raw_logs,
    }, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == '__main__':
    raise SystemExit(main())
