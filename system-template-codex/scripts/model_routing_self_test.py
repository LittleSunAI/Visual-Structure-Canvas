from __future__ import annotations

import json
from copy import deepcopy

from agentlib import load_config
from route_work import (
    choose_process_profile,
    choose_task_process_profile,
    route_payload,
    score_risk,
)


def contract(**overrides: object) -> dict:
    value = {
        'task_id': 'TASK-TEST',
        'execution_profile': 'smart',
        'task_type': 'general',
        'verification_level': 'auto',
        'verification_level_source': 'auto',
        'control_plane_upgrade': False,
        'risk': {
            'architecture_change': False,
            'data_migration': False,
            'security_sensitive': False,
            'critical_visual': False,
            'unclear_requirements': False,
            'irreversible': False,
            'existing_tests': True,
            'cross_module_count': 1,
        },
        'criteria': [{
            'id': 'AC-01',
            'verification': {'type': 'automated'},
        }],
    }
    value.update(overrides)
    return value


def route(value: dict, config: dict | None = None) -> dict:
    risk = value['risk']
    score, reasons = score_risk(risk)
    profile = choose_process_profile(score, risk, value['criteria'])
    if value.get('control_plane_upgrade'):
        profile = 'strict'
    return route_payload(
        task_id='TASK-TEST',
        contract=value,
        process_profile=profile,
        score=score,
        risk_reasons=reasons,
        config=config or load_config(),
    )


def with_template(template: str) -> dict:
    config = deepcopy(load_config())
    config['model_execution']['active_template'] = template
    config['model_execution']['active_profile_id'] = f'builtin-{template}'
    from model_execution import BUILTIN_TEMPLATES
    config['model_execution']['escalation'] = deepcopy(
        BUILTIN_TEMPLATES[template]['escalation']
    )
    return config


def main() -> int:
    rows: list[tuple[str, bool]] = []

    rows.append((
        'execution_level_controls_process_depth_only',
        choose_task_process_profile(
            contract(execution_level='full', verification_level='none'),
            0,
        ) == 'strict',
    ))

    complex_route = route(contract())
    rows.append((
        'complex_route_exact_role_pair',
        complex_route['role_routes']['decision_owner'][
            'execution_slot'
        ] == 'readonly_sol_xhigh',
    ))
    rows.append((
        'complex_has_no_luna',
        all(
            item.get('model') != 'luna'
            for item in complex_route['role_routes'].values()
        ),
    ))
    rows.append((
        'complex_direct_implementation_is_terra',
        complex_route['recommended_model_tier'] == 'terra'
        and complex_route['requested_model_id'] == 'gpt-5.6-terra',
    ))

    ordinary = route(contract(), with_template('ordinary'))
    rows.append((
        'ordinary_mechanical_uses_luna',
        ordinary['process_profile'] == 'direct'
        and ordinary['recommended_model_tier'] == 'luna'
        and ordinary['role_routes']['mechanical_implementation']['model']
        == 'luna',
    ))

    risky = contract(risk={
        **contract()['risk'],
        'architecture_change': True,
        'cross_module_count': 8,
    })
    ordinary_risky = route(risky, with_template('ordinary'))
    rows.append((
        'risk_changes_verification_not_profile',
        ordinary_risky['verification_level'] == 'full'
        and ordinary_risky['process_profile'] == 'strict'
        and ordinary_risky['role_routes']['complex_implementation']['model']
        == 'terra',
    ))

    simple_risky = route(risky, with_template('simple'))
    rows.append((
        'simple_manual_choice_is_not_corrected',
        simple_risky['verification_level'] == 'full'
        and simple_risky['role_routes']['complex_implementation']['model']
        == 'luna'
        and simple_risky['role_routes']['complex_implementation']['reasoning']
        == 'xhigh',
    ))

    explicit_none_risky = route({
        **risky,
        'verification_level': 'none',
        'verification_level_source': 'explicit',
    })
    rows.append((
        'explicit_verification_stays_independent_from_execution_risk',
        explicit_none_risky['process_profile'] == 'strict'
        and explicit_none_risky['verification_level'] == 'none'
        and explicit_none_risky['verification_escalated'] is False,
    ))

    full_sol = route(contract(execution_profile='full-sol'))
    rows.append((
        'legacy_full_sol_is_explicit_all_sol_snapshot',
        full_sol['verification_level'] == 'full'
        and all(
            item.get('model') == 'sol'
            for item in full_sol['role_routes'].values()
        ),
    ))

    current_config = with_template('complex')
    current_config['model_execution']['execution_mode'] = 'current-chat-only'
    current = route(contract(), current_config)
    rows.append((
        'current_chat_only_has_null_slots',
        current['routing_status'] == 'READY'
        and current['effective_profile'] is None
        and current['recommended_model_tier'] is None
        and all(
            item['execution_slot'] is None
            and item['executor'] == 'root-session'
            for item in current['role_routes'].values()
        ),
    ))

    unavailable = with_template('complex')
    unavailable['model_policy']['tiers']['sol'][
        'availability_verified'
    ] = False
    blocked = route(contract(), unavailable)
    rows.append((
        'unavailable_required_role_blocks',
        blocked['routing_status'] == 'BLOCKED'
        and bool(blocked['unavailable_role_models']),
    ))

    required = {
        'execution_mode',
        'effective_profile',
        'role_routes',
        'escalation',
        'model_execution_snapshot_sha256',
        'verification_level',
        'recommended_model_tier',
        'routing_status',
        'actual_model_observed',
    }
    rows.append((
        'routing_schema_complete',
        required.issubset(complex_route),
    ))
    rows.append((
        'actual_model_not_invented',
        complex_route['actual_model_observed'] is None,
    ))
    rows.append((
        'reasoning_preserved_in_escalation',
        all(
            candidate['reasoning']
            == complex_route['role_routes']['context_inventory']['reasoning']
            for candidate in complex_route['role_routes'][
                'context_inventory'
            ]['allowed_escalation']
        ),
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
