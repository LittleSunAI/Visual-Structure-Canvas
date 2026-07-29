from __future__ import annotations

import json
import sys
from copy import deepcopy
from pathlib import Path

from agentlib import ROOT, project_tempdir, read_json, write_json
from generate_execution_slots import expected_files
from model_execution import (
    BUILTIN_TEMPLATES,
    MODELS,
    REASONING_LEVELS,
    ROLE_IDS,
    apply_preview,
    build_runtime_receipt,
    create_preview,
    default_model_execution,
    delete_profile,
    escalation_chain,
    migrate_config,
    profile_hash,
    resolve_effective,
    save_profile,
    validate_escalation_request,
    validate_profile,
)


def base_config() -> dict:
    return {
        'version': 12,
        'platform': 'codex',
        'project_name': 'test',
        'single_model': False,
        'execution_profile': 'smart',
        'checks': [],
        'verification': {'levels': {}},
        'project_verification_policy': {'mode': 'auto', 'task_overrides': {}},
        'model_policy': {
            'tiers': {
                model: {
                    'model': f'gpt-5.6-{model}',
                    'availability_verified': True,
                    'fallback': [],
                }
                for model in MODELS
            },
        },
        'model_execution': default_model_execution(),
    }


def main() -> int:
    rows: list[tuple[str, bool]] = []

    rows.append((
        'templates_have_exact_15_roles',
        all(
            tuple(profile['roles']) == ROLE_IDS
            for profile in BUILTIN_TEMPLATES.values()
        ),
    ))
    rows.append((
        'simple_all_luna',
        all(
            pair['model'] == 'luna'
            for pair in BUILTIN_TEMPLATES['simple']['roles'].values()
        ),
    ))
    rows.append((
        'complex_has_zero_luna',
        all(
            pair['model'] != 'luna'
            for pair in BUILTIN_TEMPLATES['complex']['roles'].values()
        ),
    ))
    rows.append((
        'ordinary_only_two_luna_roles',
        [
            role for role, pair
            in BUILTIN_TEMPLATES['ordinary']['roles'].items()
            if pair['model'] == 'luna'
        ] == ['context_inventory', 'mechanical_implementation'],
    ))

    custom = {
        'id': 'all-pairs',
        'name': 'All pairs',
        'base_template': 'ordinary',
        'roles': {
            role: {
                'model': MODELS[index % len(MODELS)],
                'reasoning': REASONING_LEVELS[
                    index % len(REASONING_LEVELS)
                ],
            }
            for index, role in enumerate(ROLE_IDS)
        },
    }
    rows.append((
        'custom_profile_accepts_all_pairs',
        validate_profile(custom)['roles'] == custom['roles'],
    ))

    config = base_config()
    complex_route = resolve_effective(config)
    rows.append((
        'agent_routing_uses_exact_slot',
        complex_route['role_routes']['decision_owner']['execution_slot']
        == 'readonly_sol_xhigh',
    ))
    chat_config = deepcopy(config)
    chat_config['model_execution']['execution_mode'] = 'current-chat-only'
    chat_route = resolve_effective(chat_config)
    rows.append((
        'current_chat_only_has_no_custom_routes',
        chat_route['effective_profile'] is None
        and all(
            value['execution_slot'] is None
            and value['executor'] == 'root-session'
            for value in chat_route['role_routes'].values()
        ),
    ))

    rows.extend([
        (
            'luna_completed_has_no_automatic_attempt',
            escalation_chain('luna', {
                'enabled': False, 'ceiling': 'sol', 'max_hops': 2,
                'preserve_reasoning': True,
            }) == [],
        ),
        (
            'luna_can_escalate_to_terra_sol',
            escalation_chain('luna', {
                'enabled': True, 'ceiling': 'sol', 'max_hops': 2,
                'preserve_reasoning': True,
            }) == ['terra', 'sol'],
        ),
        (
            'ceiling_terra_blocks_sol',
            escalation_chain('luna', {
                'enabled': True, 'ceiling': 'terra', 'max_hops': 2,
                'preserve_reasoning': True,
            }) == ['terra'],
        ),
        (
            'sol_has_no_upward_escalation',
            escalation_chain('sol', {
                'enabled': True, 'ceiling': 'sol', 'max_hops': 2,
                'preserve_reasoning': True,
            }) == [],
        ),
    ])
    valid_escalation = {
        'reason_code': 'CONTEXT_INSUFFICIENT',
        'facts': ['missing dependency'],
        'affected_criteria': ['AC-01'],
        'safe_continuation_state': {'writes_completed': False},
    }
    rows.append((
        'structured_escalation_accepted',
        validate_escalation_request(valid_escalation) == valid_escalation,
    ))
    try:
        validate_escalation_request({
            **valid_escalation, 'reason_code': 'TASK_IS_HARD',
        })
        invalid_rejected = False
    except ValueError:
        invalid_rejected = True
    rows.append(('invalid_escalation_rejected', invalid_rejected))

    generated = expected_files()
    slot_files = [
        path for path in generated
        if '.codex/agents/generated' in path.as_posix()
    ]
    rows.append(('generator_defines_36_slots', len(slot_files) == 36))
    rows.append((
        'generated_files_are_current',
        all(
            path.is_file()
            and path.read_text(encoding='utf-8') == text
            for path, text in generated.items()
        ),
    ))

    with project_tempdir('model-execution-v2-') as name:
        project = Path(name)
        write_json(project / 'agent-system.config.json', config)
        if str(ROOT) not in sys.path:
            sys.path.insert(0, str(ROOT))
        from backend.model_execution.api import ModelExecutionApi
        api = ModelExecutionApi(project)
        templates_response = api.handle(
            'GET', '/api/model-execution/templates'
        )
        preview_response = api.handle(
            'POST',
            '/api/model-execution/preview',
            {
                'action': 'apply',
                'scope': 'project',
                'execution_mode': 'current-chat-only',
            },
        )
        apply_response = api.handle(
            'POST',
            '/api/model-execution/apply',
            {'plan_id': preview_response.body.get('plan_id')},
        )
        rows.append((
            'backend_api_preview_apply',
            templates_response.status == 200
            and preview_response.status == 200
            and preview_response.body['effective_diff']['execution_mode']
            == {
                'before': 'agent-routing',
                'after': 'current-chat-only',
            }
            and apply_response.status == 200
            and apply_response.body['effective']['execution_mode']
            == 'current-chat-only',
        ))
        reset_plan = create_preview(project, {
            'action': 'apply',
            'scope': 'project',
            'execution_mode': 'agent-routing',
        })
        apply_preview(project, reset_plan['plan_id'])
        receipt = save_profile(project, custom)
        after_save = read_json(project / 'agent-system.config.json')
        rows.append((
            'save_does_not_apply_profile',
            receipt['applied'] is False
            and after_save['model_execution']['active_profile_id']
            == 'builtin-complex',
        ))
        payload = {
            'action': 'apply',
            'scope': 'project',
            'profile_id': 'all-pairs',
        }
        plan = create_preview(project, payload)
        applied = apply_preview(project, plan['plan_id'])
        rows.append((
            'preview_apply_changes_project_atomically',
            applied['effective']['effective_profile']['profile_id']
            == 'all-pairs',
        ))
        try:
            apply_preview(project, plan['plan_id'])
            stale_rejected = False
        except ValueError:
            stale_rejected = True
        rows.append(('stale_preview_rejected', stale_rejected))

        second = deepcopy(custom)
        second['id'] = 'task-profile'
        second['name'] = 'Task profile'
        save_profile(project, second)
        task = project / 'docs/tasks/active/TASK-100'
        write_json(task / 'lock.json', {'schema_version': 1})
        write_json(task / 'routing.json', {'immutable': True})
        task_plan = create_preview(project, {
            'action': 'apply',
            'scope': 'task',
            'target': 'TASK-100',
            'profile_id': 'task-profile',
        })
        old_route = (task / 'routing.json').read_bytes()
        task_result = apply_preview(project, task_plan['plan_id'])
        override = read_json(
            project / 'agent-system.config.json'
        )['model_execution']['task_overrides']['TASK-100']
        rows.append((
            'locked_task_creates_pending_reroute',
            override['pending_reroute'] is True
            and override['evidence_stale'] is False
            and (task / 'routing.json').read_bytes() == old_route
            and task_result['effective']['effective_profile']['profile_id']
            == 'task-profile',
        ))
        delete_plan = create_preview(project, {
            'action': 'reset',
            'scope': 'task',
            'target': 'TASK-100',
        })
        apply_preview(project, delete_plan['plan_id'])
        delete_profile(project, 'task-profile')
        rows.append((
            'profile_delete_round_trip',
            'task-profile' not in read_json(
                project / 'agent-system.config.json'
            )['model_execution']['custom_profiles'],
        ))

    current_receipt = build_runtime_receipt(
        route=chat_route,
        role_id='technical_review',
        role_contract_sha256='a' * 64,
        input_packet_sha256='b' * 64,
        output_artifact_sha256='c' * 64,
        attempts=[{
            'agent_name': None,
            'execution_slot': None,
            'receiver_thread_id': None,
            'status': 'completed',
            'model': None,
            'runtime_observed': False,
        }],
    )
    rows.append((
        'current_chat_receipt_is_single_session',
        current_receipt['independence'] == 'single-session'
        and current_receipt['receiver_thread_id'] is None
        and current_receipt['selected_execution_slot'] is None,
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
