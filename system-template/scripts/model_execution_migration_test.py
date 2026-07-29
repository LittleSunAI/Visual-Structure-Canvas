from __future__ import annotations

import json
from copy import deepcopy

from model_execution import migrate_config, semantic_hash


def legacy_config(*, single_model: bool, full_sol: bool) -> dict:
    return {
        'version': 11,
        'platform': 'codex',
        'project_name': 'PRESERVE_ME',
        'single_model': single_model,
        'execution_profile': 'full-sol' if full_sol else 'smart',
        'checks': [{'id': 'project-test', 'command': 'python -m test'}],
        'verification': {'custom_future_verification': {'keep': True}},
        'project_verification_policy': {
            'mode': 'full',
            'task_overrides': {'TASK-900': {'mode': 'quick'}},
        },
        'model_policy': {
            'future_policy_field': {'keep': True},
            'tiers': {
                'luna': {'availability_verified': True},
                'terra': {'availability_verified': True},
                'sol': {'availability_verified': True},
            },
        },
        'unknown_future_root': {'keep': True},
    }


def main() -> int:
    rows: list[tuple[str, bool]] = []
    legacy = legacy_config(single_model=True, full_sol=False)
    migrated, receipt = migrate_config(legacy)
    rows.append((
        'single_model_maps_to_current_chat_only',
        migrated['model_execution']['execution_mode']
        == 'current-chat-only',
    ))
    rows.append((
        'project_fields_preserved',
        migrated['project_name'] == 'PRESERVE_ME'
        and migrated['checks'] == legacy['checks']
        and migrated['verification'] == legacy['verification']
        and migrated['project_verification_policy']
        == legacy['project_verification_policy']
        and migrated['unknown_future_root'] == {'keep': True},
    ))
    rows.append((
        'unknown_model_policy_fields_preserved',
        migrated['model_policy']['future_policy_field'] == {'keep': True},
    ))
    again, _ = migrate_config(deepcopy(migrated))
    rows.append((
        'migration_is_idempotent',
        semantic_hash(again) == semantic_hash(migrated),
    ))
    rows.append((
        'receipt_binds_old_and_new_hash',
        receipt['old_config_sha256'] == semantic_hash(legacy)
        and receipt['new_config_sha256'] == semantic_hash(migrated),
    ))

    full_sol, _ = migrate_config(
        legacy_config(single_model=False, full_sol=True)
    )
    profile = full_sol['model_execution']['custom_profiles'].get(
        'legacy-full-sol'
    )
    rows.append((
        'full_sol_becomes_explicit_profile',
        profile is not None
        and full_sol['model_execution']['active_profile_id']
        == 'legacy-full-sol'
        and all(
            pair['model'] == 'sol'
            for pair in profile['roles'].values()
        ),
    ))
    full_again, _ = migrate_config(deepcopy(full_sol))
    rows.append((
        'full_sol_profile_not_duplicated',
        list(
            full_again['model_execution']['custom_profiles']
        ).count('legacy-full-sol') == 1,
    ))

    failures = [name for name, passed in rows if not passed]
    print(json.dumps({
        'verdict': 'PASSED' if not failures else 'FAILED',
        'scenarios': len(rows),
        'results': [
            {'id': name, 'passed': passed} for name, passed in rows
        ],
        'failures': failures,
    }, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == '__main__':
    raise SystemExit(main())
