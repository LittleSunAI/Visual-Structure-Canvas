from __future__ import annotations

import argparse
import ast
import json
import re
import sys
import tomllib
from pathlib import Path

from agentlib import read_json
from prepare_codex_migration import verify_backup
from model_execution import (
    CAPABILITIES,
    MODEL_IDS,
    MODELS,
    REASONING_LEVELS,
    ROLE_IDS,
    role_contract,
    slot_name,
    validate_model_execution,
)


ROOT = Path(__file__).resolve().parents[1]
VERSION = '2.1.0-codex'
AGENT_NAMES = {
    'spec_architect', 'decision_architect', 'system_analyst', 'planner',
    'implementer_luna', 'implementer_terra', 'implementer_sol',
    'technical_reviewer', 'adversarial_reviewer', 'visual_reviewer',
}
SKILL_NAMES = {
    'agent-dev-resume', 'agent-dev-spec', 'agent-dev-prebuild',
    'agent-dev-build-smart', 'agent-dev-build-full', 'agent-dev-quality',
    'agent-dev-control', 'agent-dev-audit', 'agent-dev-help',
}
MODEL_BY_AGENT = {
    'spec_architect': 'gpt-5.6-sol',
    'decision_architect': 'gpt-5.6-sol',
    'system_analyst': 'gpt-5.6-terra',
    'planner': 'gpt-5.6-sol',
    'implementer_luna': 'gpt-5.6-luna',
    'implementer_terra': 'gpt-5.6-terra',
    'implementer_sol': 'gpt-5.6-sol',
    'technical_reviewer': 'gpt-5.6-sol',
    'adversarial_reviewer': 'gpt-5.6-sol',
    'visual_reviewer': 'gpt-5.6-sol',
}
LEGACY = (
    '.github/agents', '.github/prompts', '.github/instructions',
    '.github/skills', '.github/copilot-instructions.md', '.opencode',
    'opencode.json',
)
REQUIRED_SCRIPTS = {
    'system_audit.py', 'self_test.py', 'optimization_self_test.py',
    'model_routing_self_test.py', 'migration_self_test.py',
    'codex_native_self_test.py', 'skill_manifest_audit.py',
    'security_self_test.py', 'prepare_codex_migration.py',
    'adoption_self_test.py',
    'record_agent_run.py',
    'spec_self_test.py',
    'codex_cli_self_test.py',
    'model_execution.py',
    'model_profile.py',
    'generate_execution_slots.py',
    'model_execution_self_test.py',
    'model_execution_migration_test.py',
    'lifecyclelib.py',
    'project_lifecycle.py',
    'install_control_plane.py',
    'verify_installation.py',
    'archive_work.py',
    'prepare_new_task.py',
    'reset_workflow.py',
    'create_task_baseline.py',
    'restore_task_baseline.py',
    'lifecycle_self_test.py',
    'lifecycle_security_self_test.py',
}


def frontmatter(path: Path) -> dict[str, str]:
    text = path.read_text(encoding='utf-8')
    if not text.startswith('---\n'):
        raise ValueError('frontmatter opening delimiter is missing')
    end = text.find('\n---\n', 4)
    if end < 0:
        raise ValueError('frontmatter closing delimiter is missing')
    result = {}
    for line in text[4:end].splitlines():
        if not line.strip():
            continue
        if ':' not in line:
            raise ValueError(f'invalid frontmatter line: {line}')
        key, value = line.split(':', 1)
        result[key.strip()] = value.strip().strip('"\'')
    return result


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--strict', action='store_true')
    args = parser.parse_args()
    errors: list[str] = []
    warnings: list[str] = []

    agents_md = ROOT / 'AGENTS.md'
    if not agents_md.is_file():
        errors.append('AGENTS.md is missing')
    elif agents_md.stat().st_size > 20 * 1024:
        errors.append('AGENTS.md exceeds 20 KiB')
    elif VERSION not in agents_md.read_text(encoding='utf-8'):
        errors.append('AGENTS.md version is stale')

    version = (ROOT / 'VERSION.txt').read_text(encoding='utf-8').strip()
    if version != VERSION:
        errors.append(f'wrong VERSION.txt: {version}')

    try:
        config = json.loads(
            (ROOT / 'agent-system.config.json').read_text(encoding='utf-8')
        )
        if config.get('version') != 13:
            errors.append('agent-system config version must be 13')
        if config.get('platform') != 'codex':
            errors.append('agent-system platform must be codex')
        if config.get('model') != 'gpt-5.6-sol':
            errors.append('agent-system root model must be gpt-5.6-sol')
        validate_model_execution(config.get('model_execution'))
        lifecycle = config.get('lifecycle')
        if not isinstance(lifecycle, dict) or lifecycle.get('schema_version') != 1:
            errors.append('lifecycle config schema must be 1')
        elif (
            not lifecycle.get('require_preview')
            or not lifecycle.get('require_verified_backup')
            or lifecycle.get('blind_extract_allowed') is not False
        ):
            errors.append('lifecycle safety defaults are invalid')
    except Exception as exc:
        errors.append(f'agent-system.config.json is invalid: {exc}')
        config = {}

    codex_config_path = ROOT / '.codex/config.toml'
    try:
        codex_config = tomllib.loads(codex_config_path.read_text(encoding='utf-8'))
        if codex_config.get('model') != 'gpt-5.6-sol':
            errors.append('.codex config root model is wrong')
        if codex_config.get('model_reasoning_effort') != 'high':
            errors.append('.codex root reasoning must be high')
        if codex_config.get('project_root_markers') != []:
            errors.append('non-Git package must set project_root_markers=[]')
        if codex_config.get('agents', {}).get('max_depth') != 1:
            errors.append('agents.max_depth must be 1')
        if codex_config.get('agents', {}).get('max_threads') != 4:
            errors.append('agents.max_threads must be 4')
    except Exception as exc:
        errors.append(f'.codex/config.toml is invalid: {exc}')

    agent_paths = sorted((ROOT / '.codex/agents').glob('*.toml'))
    observed_agents = set()
    for path in agent_paths:
        try:
            data = tomllib.loads(path.read_text(encoding='utf-8'))
            name = data.get('name')
            if not all(str(data.get(key, '')).strip() for key in (
                'name', 'description', 'developer_instructions'
            )):
                errors.append(f'{path.name}: required field is empty')
            if name in observed_agents:
                errors.append(f'duplicate custom agent name: {name}')
            observed_agents.add(name)
            if path.stem != name:
                errors.append(f'{path.name}: filename/name mismatch')
            if data.get('model') != MODEL_BY_AGENT.get(str(name)):
                errors.append(f'{path.name}: model does not match role')
            expected_sandbox = (
                'workspace-write' if str(name).startswith('implementer_')
                else 'read-only'
            )
            if data.get('sandbox_mode') != expected_sandbox:
                errors.append(f'{path.name}: sandbox_mode is wrong')
        except Exception as exc:
            errors.append(f'{path.name}: invalid TOML: {exc}')
    if observed_agents != AGENT_NAMES:
        errors.append(f'custom agent set mismatch: {sorted(observed_agents)}')

    generated_paths = sorted(
        (ROOT / '.codex/agents/generated').glob('*.toml')
    )
    expected_slots = {
        slot_name(capability, model, reasoning)
        for capability in CAPABILITIES
        for model in MODELS
        for reasoning in REASONING_LEVELS
    }
    observed_slots = set()
    for path in generated_paths:
        try:
            data = tomllib.loads(path.read_text(encoding='utf-8'))
            name = str(data.get('name', ''))
            observed_slots.add(name)
            parts = name.split('_')
            if len(parts) != 3:
                errors.append(f'{path.name}: invalid generated slot name')
                continue
            capability, model, reasoning = parts
            if path.stem != name:
                errors.append(f'{path.name}: filename/name mismatch')
            if data.get('model') != MODEL_IDS.get(model):
                errors.append(f'{path.name}: generated model mismatch')
            if data.get('model_reasoning_effort') != reasoning:
                errors.append(f'{path.name}: generated reasoning mismatch')
            expected_sandbox = (
                'read-only'
                if capability == 'readonly' else 'workspace-write'
            )
            if data.get('sandbox_mode') != expected_sandbox:
                errors.append(f'{path.name}: generated sandbox mismatch')
        except Exception as exc:
            errors.append(f'{path.name}: invalid generated TOML: {exc}')
    if observed_slots != expected_slots:
        errors.append(
            f'generated execution slot set mismatch: {sorted(observed_slots)}'
        )

    for rel in (
        'docs/tasks/archived',
        'docs/specs/archived',
        'docs/control-center/requests',
        'docs/control-center/pending-changes',
        'docs/control-center/logs',
    ):
        if not (ROOT / rel).is_dir():
            errors.append(f'missing lifecycle namespace: {rel}')
    try:
        install_state = read_json(ROOT / 'docs/agent-system/install-state.json')
        if install_state.get('schema_version') != 1:
            errors.append('install-state schema must be 1')
        session = read_json(ROOT / 'docs/agent-system/current-session.json')
        if session.get('schema_version') != 1:
            errors.append('current-session schema must be 1')
        ownership = read_json(ROOT / 'docs/agent-system/runtime-ownership.json')
        if ownership.get('schema_version') != 1:
            errors.append('runtime ownership schema must be 1')
        for entry in ownership.get('entries', []):
            pattern = str(entry.get('path_pattern', ''))
            if any(token in pattern for token in ('*', '?', '..')):
                errors.append(f'unsafe runtime ownership pattern: {pattern}')
            if entry.get('cleanup') not in {'delete-after-backup', 'preserve'}:
                errors.append(f'invalid runtime cleanup policy: {pattern}')
    except Exception as exc:
        errors.append(f'lifecycle state/manifest is invalid: {exc}')

    for role_id in ROLE_IDS:
        role_path = ROOT / 'docs/agent-system/roles' / f'{role_id}.json'
        try:
            if read_json(role_path) != role_contract(role_id):
                errors.append(f'{role_id}: role contract is stale')
        except Exception as exc:
            errors.append(f'{role_id}: invalid role contract: {exc}')

    observed_skills = set()
    for path in sorted((ROOT / '.agents/skills').glob('*/SKILL.md')):
        try:
            data = frontmatter(path)
            name = data.get('name', '')
            if not name or not data.get('description', '').strip():
                errors.append(f'{path}: name/description is empty')
            if name in observed_skills:
                errors.append(f'duplicate skill name: {name}')
            observed_skills.add(name)
            if path.parent.name != name:
                errors.append(f'{path}: folder/name mismatch')
        except Exception as exc:
            errors.append(f'{path}: {exc}')
    if observed_skills != SKILL_NAMES:
        errors.append(f'skill set mismatch: {sorted(observed_skills)}')

    for rel in LEGACY:
        if (ROOT / rel).exists():
            errors.append(f'active legacy dependency/artifact remains: {rel}')

    for path in sorted((ROOT / 'scripts').glob('*.py')):
        try:
            ast.parse(path.read_text(encoding='utf-8'))
        except Exception as exc:
            errors.append(f'{path.name}: syntax error: {exc}')
    missing_scripts = sorted(
        name for name in REQUIRED_SCRIPTS
        if not (ROOT / 'scripts' / name).is_file()
    )
    if missing_scripts:
        errors.append(f'missing required scripts: {missing_scripts}')

    native_files = [
        codex_config_path, *agent_paths, *generated_paths,
    ]
    native_files += sorted(
        path for path in (ROOT / '.agents/skills').rglob('*')
        if path.is_file()
    )
    native_files += sorted(
        path for path in (ROOT / 'docs/codex-migration').rglob('*')
        if path.is_file()
        and 'source-evidence' not in path.parts
        and 'audits' not in path.parts
    )
    secret_re = re.compile(
        r'(?i)(sk-[A-Za-z0-9_-]{16,}|gh[opusr]_[A-Za-z0-9]{20,}|'
        r'AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.'
        r'[A-Za-z0-9_-]{10,}|BEGIN [^-]*PRIVATE KEY|'
        r'(?:TOKEN|SECRET|PASSWORD|API_KEY|COOKIE|CONNECTION_STRING)'
        r'\s*[=:]\s*\S+|(?:postgres|mysql|mongodb(?:\+srv)?)://[^\s]+@)'
    )
    for path in native_files:
        if path.exists() and secret_re.search(path.read_text(encoding='utf-8')):
            errors.append(f'possible secret in native file: {path.relative_to(ROOT)}')

    if args.strict:
        backups = sorted((ROOT / 'docs/migration-backups').glob('codex-native-*'))
        if not backups:
            clean_package = False
            try:
                package = read_json(ROOT / 'PACKAGE-MANIFEST.json')
                excludes_backup = (
                    'docs/migration-backups/' in package.get('excluded', [])
                )
                lists_no_backup = not any(
                    row.get('path', '').startswith('docs/migration-backups/')
                    for row in package.get('files', [])
                )
                if excludes_backup and lists_no_backup:
                    from package_manifest import check_manifest
                    clean_package, _ = check_manifest()
            except Exception:
                clean_package = False
            if not clean_package:
                errors.append('verified native migration backup is missing')
        elif not (backups[-1] / 'MANIFEST.json').is_file():
            errors.append('verified native migration backup manifest is missing')
        elif not (backups[-1] / 'full-control-plane').is_dir():
            errors.append('complete control-plane backup snapshot is missing')
        else:
            try:
                verify_backup(backups[-1])
            except Exception as exc:
                errors.append(f'native migration backup verification failed: {exc}')

    payload = {
        'verdict': 'PASSED' if not errors else 'FAILED',
        'strict': args.strict,
        'platform': 'codex',
        'version': version,
        'errors': errors,
        'warnings': warnings,
        'custom_agents': len(agent_paths),
        'generated_execution_slots': len(generated_paths),
        'role_contracts': len(ROLE_IDS),
        'skills': len(observed_skills),
        'python_scripts': len(list((ROOT / 'scripts').glob('*.py'))),
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


if __name__ == '__main__':
    raise SystemExit(main())
