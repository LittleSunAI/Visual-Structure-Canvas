from __future__ import annotations

import json
import hashlib
from copy import deepcopy

from agentlib import ROOT, atomic_write_bytes, read_json, write_json
from model_execution import migrate_config, semantic_hash, utc_now


CONFIG = ROOT / 'agent-system.config.json'

NEW_PROTECTED = [
    'SAFE-OPTIMIZATION-RU.md',
    'MODEL-PROFILES-RU.md',
    'CODEX-SETUP-RU.md',
    'CODEX-COMMANDS-RU.md',
    'CONTINUE-EXISTING-PROJECT-RU.md',
    '.codex/config.toml',
    '.codex/agents',
    '.agents/skills',
    '.vscode/settings.json',
    '.vscode/tasks.json',
    'scripts/record_quality_exception.py',
    'scripts/workflow_control.py',
    'scripts/upgrade_system.py',
    'scripts/set_verification_level.py',
    'scripts/set_project_verification_policy.py',
    'scripts/set_task_verification_override.py',
    'scripts/build_context_pack.py',
    'scripts/record_context_expansion.py',
    'scripts/task_report.py',
    'scripts/pre_build_audit.py',
    'scripts/optimization_self_test.py',
    'scripts/model_recommendation.py',
    'scripts/prepare_codex_migration.py',
    'scripts/model_routing_self_test.py',
    'scripts/model_execution.py',
    'scripts/model_profile.py',
    'scripts/generate_execution_slots.py',
    'scripts/model_execution_self_test.py',
    'scripts/model_execution_migration_test.py',
    'scripts/adopt_existing_project.py',
    'scripts/migration_self_test.py',
    'scripts/codex_native_self_test.py',
    'scripts/skill_manifest_audit.py',
    'scripts/security_self_test.py',
    'scripts/package_manifest.py',
    'scripts/verify_codex_migration.py',
    'scripts/adoption_self_test.py',
    'scripts/record_agent_run.py',
    'scripts/spec_self_test.py',
    'scripts/codex_cli_self_test.py',
    'docs/model-routing/codex-cli-compatibility.json',
    'PACKAGE-MANIFEST.json',
    'docs/verification-policy',
    'docs/model-policy',
    'docs/agent-system/roles',
    'backend/model_execution',
    'scripts/lifecyclelib.py',
    'scripts/project_lifecycle.py',
    'scripts/install_control_plane.py',
    'scripts/verify_installation.py',
    'scripts/archive_work.py',
    'scripts/prepare_new_task.py',
    'scripts/reset_workflow.py',
    'scripts/create_task_baseline.py',
    'scripts/restore_task_baseline.py',
    'scripts/lifecycle_self_test.py',
    'scripts/lifecycle_security_self_test.py',
    'docs/project-lifecycle',
    'docs/agent-system/install-state.json',
    'docs/agent-system/current-session.json',
    'docs/agent-system/runtime-ownership.json',
    'backend/project_lifecycle',
    'frontend/project-lifecycle',
]


def merge_missing(target: dict, defaults: dict) -> dict:
    for key, value in defaults.items():
        if key not in target:
            target[key] = deepcopy(value)
        elif isinstance(value, dict) and isinstance(target.get(key), dict):
            merge_missing(target[key], value)
    return target


def inferred_minimum_level(check: dict) -> str:
    current = check.get('minimum_level')
    if current in {'quick', 'standard', 'full'}:
        return current
    text = (
        str(check.get('id', '')) + ' '
        + str(check.get('name', '')) + ' '
        + str(check.get('command', ''))
    ).lower()
    if any(token in text for token in (
        'lint', 'typecheck', 'type-check', 'syntax', 'parse',
        'compile-only', 'format-check',
    )):
        return 'quick'
    if any(token in text for token in (
        'e2e', 'end-to-end', 'playwright', 'cypress', 'release',
        'visual-regression', 'full-suite',
    )):
        return 'full'
    return 'standard'


def model_defaults() -> dict:
    return {
        'models': {
            'smart_parent': 'gpt-5.6-sol',
            'full_parent': 'gpt-5.6-sol',
            'planning': 'gpt-5.6-sol',
            'specification': 'gpt-5.6-sol',
            'decision': 'gpt-5.6-sol',
            'system_analysis': ['gpt-5.6-terra', 'gpt-5.6-sol'],
            'implementation_light': [
                'gpt-5.6-luna',
                'gpt-5.6-terra',
                'gpt-5.6-sol',
            ],
            'implementation_default': [
                'gpt-5.6-terra',
                'gpt-5.6-sol',
            ],
            'implementation_high_risk': 'gpt-5.6-sol',
            'technical_review': 'gpt-5.6-sol',
            'adversarial_review': 'gpt-5.6-sol',
            'visual_review': 'gpt-5.6-sol',
        },
        'model_policy': {
            'selection': 'codex-custom-agent-routing',
            'hard_pin_model_names': True,
            'smart_parent': 'gpt-5.6-sol',
            'full_parent': 'gpt-5.6-sol',
            'fallback_direction': 'upward-only',
            'record_observed_model_when_available': True,
            'do_not_claim_cross_model_review_without_evidence': True,
            'tiers': {
                'luna': {
                    'model': 'gpt-5.6-luna',
                    'resolved_model': 'gpt-5.6-terra',
                    'reasoning_effort': 'medium',
                    'availability_verified': False,
                    'fallback': ['gpt-5.6-terra', 'gpt-5.6-sol'],
                    'use_for': (
                        'narrow mechanical low-risk implementation'
                    ),
                },
                'terra': {
                    'model': 'gpt-5.6-terra',
                    'resolved_model': 'gpt-5.6-terra',
                    'reasoning_effort': 'medium',
                    'availability_verified': False,
                    'fallback': ['gpt-5.6-sol'],
                    'use_for': (
                        'ordinary well-planned multi-file implementation'
                    ),
                },
                'sol': {
                    'model': 'gpt-5.6-sol',
                    'resolved_model': 'gpt-5.6-sol',
                    'reasoning_effort': 'high',
                    'availability_verified': False,
                    'fallback': [],
                    'use_for': (
                        'specification, planning, review, architecture, '
                        'security, migration and high-risk implementation'
                    ),
                },
            },
            'role_routing': {
                'spec_architect': 'sol',
                'decision_architect': 'sol',
                'system_analyst': 'terra',
                'planner': 'sol',
                'implementer': {
                    'direct': 'luna',
                    'standard': 'terra',
                    'strict': 'sol',
                },
                'technical_reviewer': 'sol',
                'adversarial_reviewer': 'sol',
                'visual_reviewer': 'sol',
            },
            'full_sol': {
                'force_all_roles_to_sol': True,
                'allow_luna_or_terra': False,
                'verification_level_default': 'full',
            },
        },
    }


def verification_defaults() -> dict:
    return {
        'default_level': 'auto',
        'levels': {
            'quick': {
                'description': (
                    'Small local reversible change with targeted evidence'
                ),
                'max_fix_cycles': 1,
                'require_independent_review': False,
                'require_adversarial_review': False,
                'run_project_checks_up_to': 'quick',
            },
            'standard': {
                'description': (
                    'Normal change with relevant project checks and '
                    'independent review'
                ),
                'max_fix_cycles': 2,
                'require_independent_review': True,
                'require_adversarial_review': False,
                'run_project_checks_up_to': 'standard',
            },
            'full': {
                'description': (
                    'Risky, cross-cutting or release-level change with all '
                    'checks and adversarial review'
                ),
                'max_fix_cycles': 3,
                'require_independent_review': True,
                'require_adversarial_review': True,
                'run_project_checks_up_to': 'full',
            },
        },
    }


def context_defaults() -> dict:
    return {
        'persist_large_specs_to_files': True,
        'require_source_anchors': True,
        'max_active_spec_sections_per_pass': 8,
        'whole_spec_read_requires_reason': True,
        'whole_repository_read_requires_reason': True,
        'source_excerpt_chars_per_requirement': 1400,
        'decision_excerpt_chars': 5000,
        'role_budgets_estimated_tokens': {
            'planner': 7000,
            'implementer': 9000,
            'reviewer': 7500,
            'adversarial': 6500,
            'visual': 4500,
        },
        'context_pack_directory': 'context',
        'expansion_log': 'context/expansions.jsonl',
    }


def reporting_defaults() -> dict:
    return {
        'default_mode': 'compact',
        'max_table_rows': 12,
        'max_failure_items': 8,
        'max_event_items': 10,
        'success_log_tail_chars': 0,
        'failure_log_tail_chars': 3500,
        'persist_full_command_logs': True,
        'include_full_logs_only_on_request': True,
        'always_include_receipt_paths': True,
        'show_process_distribution': True,
        'do_not_claim_exact_cost_savings': True,
    }


def project_policy(existing: dict | None) -> dict:
    existing = existing if isinstance(existing, dict) else {}
    overrides = existing.get('task_overrides', {})
    if not isinstance(overrides, dict):
        overrides = {}
    mode = existing.get('mode', 'auto')
    if mode not in {'auto', 'none', 'quick', 'standard', 'full'}:
        mode = 'auto'
    return {
        'mode': mode,
        'task_overrides': overrides,
        'risk_escalation': True,
        'updated_at': existing.get('updated_at'),
        'updated_reason': existing.get('updated_reason'),
        'history_file': existing.get(
            'history_file',
            'docs/verification-policy/history.jsonl',
        ),
        'clear_task_overrides_on_bulk_assignment': existing.get(
            'clear_task_overrides_on_bulk_assignment',
            True,
        ),
    }



def detect_obsolete_agents() -> list[str]:
    obsolete = [
        ROOT / '.github/agents/project-pilot.agent.md',
        ROOT / '.github/agents/implementer.agent.md',
    ]
    return [
        path.relative_to(ROOT).as_posix()
        for path in obsolete
        if path.exists()
    ]

def main() -> int:
    if not CONFIG.exists():
        print('agent-system.config.json is missing.')
        return 2

    legacy_agents_detected = detect_obsolete_agents()
    data = read_json(CONFIG)
    original = deepcopy(data)
    before_project = data.get('project_name')
    before_commands = {
        str(item.get('id')): str(item.get('command'))
        for item in data.get('checks', [])
    }
    before_context = deepcopy(data.get('context_policy', {}))
    before_reporting = deepcopy(data.get('reporting', {}))
    before_policy = data.get('project_verification_policy')

    data['version'] = max(int(data.get('version', 1)), 13)
    data['platform'] = 'codex'
    data['model'] = 'gpt-5.6-sol'
    data.setdefault('execution_profile', 'smart')

    defaults = model_defaults()
    merge_missing(data.setdefault('models', {}), defaults['models'])
    merge_missing(
        data.setdefault('model_policy', {}),
        defaults['model_policy'],
    )

    data['model_policy']['runtime_model_source'] = 'codex-custom-agent'

    verification = data.setdefault('verification', {})
    merge_missing(verification, verification_defaults())

    context = data.setdefault('context_policy', {})
    merge_missing(context, context_defaults())

    reporting = data.setdefault('reporting', {})
    merge_missing(reporting, reporting_defaults())

    data['project_verification_policy'] = project_policy(before_policy)
    merge_missing(data.setdefault('lifecycle', {}), {
        'schema_version': 1,
        'install_state': 'docs/agent-system/install-state.json',
        'current_session': 'docs/agent-system/current-session.json',
        'runtime_ownership': 'docs/agent-system/runtime-ownership.json',
        'transaction_runtime': '.agent-system/lifecycle',
        'task_baselines': '.agent-system/task-baselines',
        'archive_reasons': [
            'abandoned', 'superseded', 'cancelled', 'invalid',
            'workflow-reset', 'user-request',
        ],
        'preserve_model_execution': True,
        'preserve_verification_policy': True,
        'allow_unc_projects': False,
        'require_preview': True,
        'require_verified_backup': True,
        'blind_extract_allowed': False,
    })

    routing = data.setdefault('routing', {})
    merge_missing(routing, {
        'direct_max_score': 1,
        'standard_max_score': 6,
        'direct_requires_existing_tests': True,
        'direct_max_modules': 2,
        'direct_disallow_visual': True,
        'luna_max_score': 1,
        'terra_max_score': 6,
        'luna_requires_existing_tests': True,
        'luna_max_modules': 2,
        'luna_disallow_visual': True,
        'upward_fallback_only': True,
    })

    review = data.setdefault('review', {})
    review.setdefault('max_fix_cycles', 3)
    review.setdefault('allow_user_authorized_extra_retry', True)
    review.setdefault('require_independent_reviewer', True)
    review.setdefault('require_adversarial_pass_for_strict', True)

    checks = data.setdefault('checks', [])
    for check in checks:
        check['minimum_level'] = inferred_minimum_level(check)

    legacy_protected = {
        '.github/copilot-instructions.md', '.github/agents',
        '.github/prompts', '.github/instructions', '.github/skills',
        'VSCODE-SETUP-RU.md', 'scripts/prepare_vscode_migration.py',
    }
    data['protected_paths'] = [
        item for item in data.get('protected_paths', [])
        if item not in legacy_protected
        and not str(item).startswith('.github/agents/')
        and not str(item).startswith('.github/prompts/')
        and not str(item).startswith('.github/instructions/')
        and not str(item).startswith('.github/skills/')
    ]
    protected = data.setdefault('protected_paths', [])
    for rel in NEW_PROTECTED:
        if rel not in protected:
            protected.append(rel)

    data, model_execution_receipt = migrate_config(data)
    changed = semantic_hash(original) != semantic_hash(data)
    backup_path = None
    receipt_path = None
    if changed:
        original_bytes = (
            json.dumps(original, ensure_ascii=False, indent=2) + '\n'
        ).encode('utf-8')
        original_hash = hashlib.sha256(original_bytes).hexdigest()
        backup_path = (
            ROOT / 'artifacts' / 'upgrade-backups'
            / f'agent-system.config.{original_hash}.json'
        )
        atomic_write_bytes(backup_path, original_bytes)
        if hashlib.sha256(backup_path.read_bytes()).hexdigest() != original_hash:
            raise RuntimeError('upgrade backup verification failed')
        write_json(CONFIG, data)
        receipt_path = (
            ROOT / 'artifacts' / 'model-execution'
            / 'migration-receipt.json'
        )
        write_json(receipt_path, {
            **model_execution_receipt,
            'recorded_at': utc_now(),
            'backup': backup_path.relative_to(ROOT).as_posix(),
            'backup_sha256': original_hash,
        })
    (ROOT / 'docs/verification-policy').mkdir(
        parents=True,
        exist_ok=True,
    )

    after_commands = {
        str(item.get('id')): str(item.get('command'))
        for item in data.get('checks', [])
    }

    print(json.dumps({
        'upgraded_to': '2.1.0-codex',
        'project_name_preserved': data.get('project_name') == before_project,
        'project_check_commands_preserved': (
            after_commands == before_commands
        ),
        'project_verification_policy': (
            data['project_verification_policy']
        ),
        'task_overrides_preserved': (
            data['project_verification_policy']
            .get('task_overrides', {})
        ),
        'context_customizations_preserved': all(
            data.get('context_policy', {}).get(key) == value
            for key, value in before_context.items()
        ),
        'reporting_customizations_preserved': all(
            data.get('reporting', {}).get(key) == value
            for key, value in before_reporting.items()
        ),
        'visible_agents': [
            '$agent-dev-build-smart',
            '$agent-dev-build-full',
        ],
        'implementation_tiers': {
            'luna': 'gpt-5.6-luna',
            'terra': 'gpt-5.6-terra',
            'sol': 'gpt-5.6-sol',
        },
        'fallback_direction': 'upward-only',
        'model_execution_schema_version': 2,
        'model_execution_preserved': (
            data.get('model_execution', {}).get('custom_profiles', {})
            == original.get('model_execution', {}).get(
                'custom_profiles', {}
            )
        ),
        'upgrade_changed_config': changed,
        'backup': (
            backup_path.relative_to(ROOT).as_posix()
            if backup_path else None
        ),
        'migration_receipt': (
            receipt_path.relative_to(ROOT).as_posix()
            if receipt_path else None
        ),
        'legacy_agents_detected': legacy_agents_detected,
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
