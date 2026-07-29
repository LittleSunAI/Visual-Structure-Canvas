from __future__ import annotations

import argparse
import json
from pathlib import Path

from agentlib import ROOT, load_config, read_json, resolve_active_task
from model_execution import ROLE_IDS, resolve_effective

VALID_ROLES = {
    'root-smart',
    'root-full-sol',
    'spec_architect',
    'decision_architect',
    'system_analyst',
    'planner',
    'implementer',
    'technical_reviewer',
    'adversarial_reviewer',
    'visual_reviewer',
    *ROLE_IDS,
}
LEGACY_ROLE_MAP = {
    'spec_architect': 'requirements_analysis',
    'decision_architect': 'decision_owner',
    'system_analyst': 'context_analysis',
    'planner': 'change_planning',
    'technical_reviewer': 'technical_review',
    'adversarial_reviewer': 'adversarial_review',
    'visual_reviewer': 'visual_review',
}


def task_route(task: Path | None) -> dict:
    if task and (task / 'routing.json').exists():
        return read_json(task / 'routing.json')
    return {}


def role_tier(role: str, route: dict, config: dict, full_sol: bool) -> str:
    if full_sol or role == 'root-full-sol':
        return 'sol'
    if role == 'implementer':
        return route.get('recommended_model_tier', 'terra')
    value = (
        config.get('model_policy', {})
        .get('role_routing', {})
        .get(role)
    )
    if isinstance(value, str):
        return value
    return 'sol'


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--role', required=True, choices=sorted(VALID_ROLES))
    parser.add_argument('--task', type=Path)
    parser.add_argument('--full-sol', action='store_true')
    args = parser.parse_args()

    task = resolve_active_task(args.task) if args.task else None
    config = load_config()
    route = task_route(task)
    logical_role = args.role
    if logical_role == 'implementer':
        logical_role = {
            'direct': 'mechanical_implementation',
            'standard': 'standard_implementation',
            'strict': 'complex_implementation',
        }.get(route.get('process_profile'), 'standard_implementation')
    logical_role = LEGACY_ROLE_MAP.get(logical_role, logical_role)
    if int(route.get('schema_version', 0)) >= 7 and logical_role in ROLE_IDS:
        role_route = route.get('role_routes', {}).get(logical_role, {})
        payload = {
            'platform': 'codex',
            'role': logical_role,
            'execution_profile': route.get('execution_profile', 'smart'),
            'execution_mode': route.get('execution_mode'),
            'process_profile': route.get('process_profile'),
            'verification_level': route.get('verification_level'),
            'recommended_model_tier': role_route.get('model'),
            'requested_model_id': role_route.get('model_id'),
            'resolved_model_id': role_route.get('model_id'),
            'model_reasoning_effort': role_route.get('reasoning'),
            'selected_execution_slot': role_route.get('execution_slot'),
            'executor': role_route.get('executor'),
            'allowed_upward_fallbacks': role_route.get(
                'allowed_escalation', []
            ),
            'actual_model_observed': None,
            'truthfulness_rule': (
                'Do not claim a model was used unless runtime evidence '
                'records it.'
            ),
        }
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 0
    if not route and logical_role in ROLE_IDS:
        effective = resolve_effective(config)
        role_route = effective['role_routes'][logical_role]
        print(json.dumps({
            'platform': 'codex',
            'role': logical_role,
            'execution_mode': effective['execution_mode'],
            'recommended_model_tier': role_route.get('model'),
            'requested_model_id': role_route.get('model_id'),
            'model_reasoning_effort': role_route.get('reasoning'),
            'selected_execution_slot': role_route.get('execution_slot'),
            'executor': role_route.get('executor'),
            'allowed_upward_fallbacks': role_route.get(
                'allowed_escalation', []
            ),
            'actual_model_observed': None,
        }, ensure_ascii=False, indent=2))
        return 0
    tier = role_tier(args.role, route, config, args.full_sol)
    tier_cfg = (
        config.get('model_policy', {})
        .get('tiers', {})
        .get(tier, {})
    )
    payload = {
        'platform': 'codex',
        'role': args.role,
        'execution_profile': (
            'full-sol'
            if args.full_sol or args.role == 'root-full-sol'
            else route.get('execution_profile', 'smart')
        ),
        'process_profile': route.get('process_profile'),
        'verification_level': route.get('verification_level'),
        'recommended_model_tier': tier,
        'requested_model_id': tier_cfg.get('model'),
        'resolved_model_id': tier_cfg.get('resolved_model'),
        'model_reasoning_effort': tier_cfg.get('reasoning_effort'),
        'model_availability_verified': tier_cfg.get('availability_verified', False),
        'actual_model_observed': route.get('actual_model_observed'),
        'allowed_upward_fallbacks': tier_cfg.get('fallback', []),
        'purpose': tier_cfg.get('use_for'),
        'model_reasons': route.get('model_reasons', []),
        'truthfulness_rule': (
            'Do not claim a model was used unless it was selected by the '
            'agent definition or recorded in evidence.'
        ),
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
