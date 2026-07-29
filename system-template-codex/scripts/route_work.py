from __future__ import annotations

import argparse
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path

from agentlib import (
    ROOT,
    load_config,
    read_json,
    resolve_active_spec,
    resolve_active_task,
    sha256_file,
    update_state,
    write_json,
)
from model_execution import (
    BUILTIN_TEMPLATES,
    MODEL_IDS,
    profile_hash,
    resolve_effective,
    semantic_hash,
    slot_name,
)


LEVEL_ORDER = {'none': -1, 'quick': 0, 'standard': 1, 'full': 2}
PROFILE_TO_LEVEL = {
    'direct': 'quick',
    'standard': 'standard',
    'strict': 'full',
}
VALID_REQUESTS = {'auto', 'none', 'quick', 'standard', 'full'}
VALID_EXECUTION_PROFILES = {'smart', 'multi-model', 'full-sol'}
EXECUTION_LEVEL_TO_PROCESS = {
    'idea': 'direct',
    'work': 'standard',
    'full': 'strict',
}


def score_risk(risk):
    score = 0
    reasons = []
    weights = {
        'architecture_change': 3,
        'data_migration': 3,
        'security_sensitive': 3,
        'critical_visual': 2,
        'unclear_requirements': 2,
        'irreversible': 2,
    }
    for key, weight in weights.items():
        if risk.get(key):
            score += weight
            reasons.append(key)

    modules = int(risk.get('cross_module_count', 0))
    if modules >= 6:
        score += 2
        reasons.append('cross_module_count>=6')
    elif modules >= 3:
        score += 1
        reasons.append('cross_module_count>=3')

    if risk.get('existing_tests') is False:
        score += 2
        reasons.append('no_existing_tests')
    return score, reasons


def has_visual(criteria) -> bool:
    return any(
        criterion.get('verification', {}).get('type') == 'visual'
        for criterion in (criteria or [])
    )


def choose_process_profile(score, risk, criteria=None):
    cfg = load_config().get('routing', {})
    hard = any(
        risk.get(key)
        for key in (
            'architecture_change',
            'data_migration',
            'security_sensitive',
            'unclear_requirements',
            'irreversible',
            'control_plane_upgrade',
            'scope_escape',
            'weaker_model_failed',
        )
    )
    visual = bool(risk.get('critical_visual')) or has_visual(criteria)

    if hard or score > int(cfg.get('standard_max_score', 6)):
        return 'strict'

    if (
        score <= int(cfg.get('direct_max_score', 1))
        and risk.get('existing_tests') is True
        and int(risk.get('cross_module_count', 0))
        <= int(cfg.get('direct_max_modules', 2))
        and not visual
        and len(criteria or []) <= 2
        and all(
            criterion.get('verification', {}).get('type')
            in {'automated', 'integration'}
            for criterion in (criteria or [])
        )
    ):
        return 'direct'

    return 'standard'


def choose_task_process_profile(contract: dict, score: int) -> str:
    selected = EXECUTION_LEVEL_TO_PROCESS.get(contract.get('execution_level'))
    if selected:
        return selected
    return choose_process_profile(
        score,
        contract.get('risk', {}),
        contract.get('criteria', []),
    )


def higher_level(left: str, right: str) -> str:
    return left if LEVEL_ORDER[left] >= LEVEL_ORDER[right] else right


def policy_snapshot(config: dict) -> dict:
    policy = config.get('project_verification_policy', {})
    mode = policy.get('mode', 'auto')
    if mode not in VALID_REQUESTS:
        mode = 'auto'
    overrides = policy.get('task_overrides', {})
    if not isinstance(overrides, dict):
        overrides = {}
    return {
        'mode': mode,
        'task_overrides': overrides,
        'risk_escalation': bool(policy.get('risk_escalation', True)),
        'updated_at': policy.get('updated_at'),
    }


def choose_requested_level(
    *,
    task_id: str,
    contract: dict,
    config: dict,
) -> tuple[str, str, dict | None]:
    policy = policy_snapshot(config)
    override = policy['task_overrides'].get(task_id)
    if isinstance(override, dict):
        mode = override.get('mode')
        if mode in VALID_REQUESTS:
            return mode, 'task_override', override
    elif override in VALID_REQUESTS:
        return override, 'task_override', {'mode': override}

    if policy['mode'] != 'auto':
        return policy['mode'], 'project_policy', None

    embedded = contract.get('verification_level', 'auto')
    embedded_source = contract.get('verification_level_source')
    explicit_embedded = (
        embedded_source in {'task', 'explicit', 'legacy'}
        or embedded in {'none', 'quick', 'standard', 'full'}
    )
    if embedded in VALID_REQUESTS and explicit_embedded:
        return embedded, 'task_contract', None

    return 'auto', 'project_auto', None


def minimum_safe_level(
    contract: dict,
    process_profile: str,
) -> tuple[str, list[str]]:
    risk = contract.get('risk', {})
    criteria = contract.get('criteria', [])
    minimum = PROFILE_TO_LEVEL[process_profile]
    reasons = [f'process_profile={process_profile}']

    for flag in (
        'architecture_change',
        'data_migration',
        'security_sensitive',
        'critical_visual',
        'irreversible',
    ):
        if risk.get(flag):
            minimum = 'full'
            reasons.append(flag)

    if contract.get('control_plane_upgrade'):
        minimum = 'full'
        reasons.append('control_plane_upgrade')

    if int(risk.get('cross_module_count', 0)) >= 6:
        minimum = 'full'
        reasons.append('cross_module_count>=6')

    if minimum != 'full':
        if risk.get('unclear_requirements'):
            minimum = higher_level(minimum, 'standard')
            reasons.append('unclear_requirements')
        if risk.get('existing_tests') is False:
            minimum = higher_level(minimum, 'standard')
            reasons.append('no_existing_tests')
        if int(risk.get('cross_module_count', 0)) >= 3:
            minimum = higher_level(minimum, 'standard')
            reasons.append('cross_module_count>=3')
        if has_visual(criteria):
            minimum = higher_level(minimum, 'standard')
            reasons.append('visual_criterion')
        if any(
            criterion.get('verification', {}).get('type')
            not in {'automated', 'integration'}
            for criterion in criteria
        ):
            minimum = higher_level(minimum, 'standard')
            reasons.append('non_automated_criterion')

    return minimum, reasons


def resolve_verification_level(
    *,
    task_id: str,
    contract: dict,
    process_profile: str,
    config: dict,
) -> tuple[str, str, str, bool, list[str], dict | None]:
    requested, source, override = choose_requested_level(
        task_id=task_id,
        contract=contract,
        config=config,
    )
    if requested == 'auto':
        minimum, reasons = minimum_safe_level(contract, process_profile)
        resolved = minimum
        escalated = False
        reasons.append(f'{source}:auto_selected_{minimum}')
    else:
        resolved = requested
        escalated = False
        reasons = [f'{source}_requested_{requested}']

    return requested, source, resolved, escalated, reasons, override


def normalize_execution_profile(value: object, config: dict) -> str:
    profile = str(value or config.get('execution_profile', 'smart'))
    if profile == 'multi-model':
        profile = 'smart'
    if profile not in {'smart', 'full-sol'}:
        profile = 'smart'
    return profile


def model_tier(
    *,
    process_profile: str,
    execution_profile: str,
    risk: dict,
    criteria: list,
    score: int,
    config: dict,
) -> tuple[str, list[str]]:
    reasons = []
    if execution_profile == 'full-sol':
        return 'sol', ['execution_profile=full-sol']

    routing = config.get('routing', {})
    hard = any(
        risk.get(key)
        for key in (
            'architecture_change',
            'data_migration',
            'security_sensitive',
            'unclear_requirements',
            'irreversible',
        )
    )
    if hard:
        reasons.append('hard_risk')
    if risk.get('critical_visual') or has_visual(criteria):
        reasons.append('visual_risk')
    if int(risk.get('cross_module_count', 0)) >= 6:
        reasons.append('cross_module_count>=6')

    if (
        hard
        or risk.get('critical_visual')
        or int(risk.get('cross_module_count', 0)) >= 6
        or process_profile == 'strict'
    ):
        return 'sol', reasons or ['process_profile=strict']

    luna_allowed = (
        score <= int(routing.get('luna_max_score', 1))
        and risk.get('existing_tests') is True
        and int(risk.get('cross_module_count', 0))
        <= int(routing.get('luna_max_modules', 2))
        and not has_visual(criteria)
        and len(criteria or []) <= 2
        and all(
            criterion.get('verification', {}).get('type')
            in {'automated', 'integration'}
            for criterion in (criteria or [])
        )
    )
    if luna_allowed:
        return 'luna', ['low_risk_mechanical', 'existing_tests']

    if score <= int(routing.get('terra_max_score', 6)):
        return 'terra', ['ordinary_multi_file_or_nonmechanical_work']

    return 'sol', ['risk_score_above_terra_limit']


def model_details(
    tier: str,
    config: dict,
) -> tuple[str, str | None, str | None, list[str], bool, bool]:
    tiers = config.get('model_policy', {}).get('tiers', {})
    tier_cfg = tiers.get(tier, {})
    configured = tier_cfg.get('model') or f'gpt-5.6-{tier}'
    fallbacks = [str(item) for item in tier_cfg.get('fallback', [])]
    requested_available = bool(
        tier_cfg.get('availability_verified', False)
    )
    if requested_available:
        return (
            str(configured), str(configured), tier, fallbacks, True, False
        )
    for fallback in fallbacks:
        for fallback_tier, candidate in tiers.items():
            if (
                candidate.get('model') == fallback
                and candidate.get('availability_verified') is True
            ):
                return (
                    str(configured), fallback, str(fallback_tier),
                    fallbacks, True, True,
                )
    return (
        str(configured), None, None, fallbacks, False, False,
    )


def route_payload(
    *,
    task_id: str,
    contract: dict,
    process_profile: str,
    score: int,
    risk_reasons: list[str],
    config: dict,
) -> dict:
    execution_profile = normalize_execution_profile(
        contract.get('execution_profile'),
        config,
    )
    effective_process_profile = (
        'strict' if execution_profile == 'full-sol' else process_profile
    )
    (
        requested,
        source,
        level,
        escalated,
        verification_reasons,
        override,
    ) = resolve_verification_level(
        task_id=task_id,
        contract=contract,
        process_profile=effective_process_profile,
        config=config,
    )
    effective_risk = dict(contract.get('risk', {}))
    if contract.get('control_plane_upgrade'):
        effective_risk['control_plane_upgrade'] = True
    routing_config = config
    contract_override = contract.get('model_execution_override')
    if isinstance(contract_override, dict):
        routing_config = deepcopy(config)
        model_execution_config = routing_config.setdefault(
            'model_execution', {}
        )
        task_overrides = model_execution_config.setdefault(
            'task_overrides', {}
        )
        existing_override = task_overrides.get(task_id, {})
        if not isinstance(existing_override, dict):
            existing_override = {'profile_id': existing_override}
        task_overrides[task_id] = {
            **existing_override,
            **deepcopy(contract_override),
        }
    model_execution = resolve_effective(
        routing_config,
        task_id=task_id,
        task_type=contract.get('task_type'),
    )

    if (
        execution_profile == 'full-sol'
        and model_execution['execution_mode'] == 'agent-routing'
    ):
        roles = {}
        for role_id, pair in BUILTIN_TEMPLATES['complex']['roles'].items():
            roles[role_id] = {**pair, 'model': 'sol'}
        full_sol_profile = {
            'id': 'legacy-contract-full-sol',
            'name': 'Legacy Contract Full Sol',
            'base_template': 'complex',
            'roles': roles,
        }
        model_execution['effective_profile'] = {
            'profile_id': full_sol_profile['id'],
            'profile_hash': profile_hash(full_sol_profile),
            'source': 'legacy-task-contract',
            'roles': roles,
        }
        for role_id, role_route in model_execution['role_routes'].items():
            role_route['model'] = 'sol'
            role_route['model_id'] = MODEL_IDS['sol']
            role_route['execution_slot'] = slot_name(
                role_route['capability'],
                'sol',
                role_route['reasoning'],
            )
            role_route['allowed_escalation'] = []

    implementation_role = {
        'direct': 'mechanical_implementation',
        'standard': 'standard_implementation',
        'strict': 'complex_implementation',
    }[effective_process_profile]
    implementation_route = model_execution['role_routes'][implementation_role]
    tier = implementation_route.get('model')
    reasoning = implementation_route.get('reasoning')
    requested_model = implementation_route.get('model_id')
    fallback_routes = implementation_route.get('allowed_escalation', [])
    fallbacks = [item['model_id'] for item in fallback_routes]
    resolved_model = requested_model
    resolved_tier = tier
    missing_slots = []
    unavailable_models = []
    if model_execution['execution_mode'] == 'agent-routing':
        tier_config = config.get('model_policy', {}).get('tiers', {})
        for role_id, role_route in model_execution['role_routes'].items():
            slot = role_route['execution_slot']
            if not (
                ROOT / '.codex' / 'agents' / 'generated' / f'{slot}.toml'
            ).is_file():
                missing_slots.append({'role_id': role_id, 'slot': slot})
            if (
                tier_config.get(role_route['model'], {})
                .get('availability_verified') is not True
            ):
                unavailable_models.append({
                    'role_id': role_id,
                    'model': role_route['model'],
                })
    availability = not missing_slots and not unavailable_models
    if model_execution['execution_mode'] == 'current-chat-only':
        availability = True
        resolved_model = None
        resolved_tier = None
        requested_model = None
        tier = None
        reasoning = None
        fallbacks = []
    policy = policy_snapshot(config)
    model_snapshot = {
        'execution_mode': model_execution['execution_mode'],
        'effective_profile': model_execution['effective_profile'],
        'role_routes': model_execution['role_routes'],
        'escalation': model_execution['escalation'],
    }
    effective_profile_id = (
        model_execution.get('effective_profile') or {}
    ).get('profile_id', 'current-chat')

    return {
        'score': score,
        'reasons': risk_reasons,
        'process_profile': effective_process_profile,
        'execution_profile': execution_profile,
        'project_verification_policy': {
            'mode': policy['mode'],
            'updated_at': policy['updated_at'],
        },
        'verification_level_requested': requested,
        'verification_level_source': source,
        'verification_task_override': override,
        'verification_level': level,
        'verification_escalated': escalated,
        'verification_reasons': verification_reasons,
        'execution_mode': model_execution['execution_mode'],
        'effective_profile': model_execution['effective_profile'],
        'role_routes': model_execution['role_routes'],
        'escalation': model_execution['escalation'],
        'model_execution_snapshot_sha256': semantic_hash(model_snapshot),
        'recommended_model_tier': tier,
        'recommended_model_name': requested_model,
        'requested_model_id': requested_model,
        'resolved_model_id': resolved_model,
        'resolved_model_tier': resolved_tier,
        'model_reasoning_effort': reasoning,
        'model_fallbacks': fallbacks,
        'model_reasons': [
            f'effective_profile={effective_profile_id}',
            f'implementation_role={implementation_role}',
        ],
        'model_availability_verified': availability,
        'requested_model_availability_verified': (
            requested_model is not None
            and resolved_model == requested_model
            and availability
        ),
        'model_fallback_used': False,
        'missing_execution_slots': missing_slots,
        'unavailable_role_models': unavailable_models,
        'routing_status': (
            'READY'
            if availability and (
                resolved_model
                or model_execution['execution_mode'] == 'current-chat-only'
            )
            else 'BLOCKED'
        ),
        'actual_model_observed': None,
    }


def route_task(task):
    contract = read_json(task / 'contract.json')
    session_path = ROOT / 'docs/agent-system/current-session.json'
    session = read_json(session_path) if session_path.is_file() else {}
    task_id = str(contract.get('task_id', task.name))
    risk = contract.get('risk', {})
    score, risk_reasons = score_risk(risk)
    config = load_config()
    process_profile = choose_task_process_profile(contract, score)
    if contract.get('control_plane_upgrade'):
        process_profile = 'strict'
    data = route_payload(
        task_id=task_id,
        contract=contract,
        process_profile=process_profile,
        score=score,
        risk_reasons=risk_reasons,
        config=config,
    )
    return {
        'schema_version': 7,
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'kind': 'task',
        'task_id': task_id,
        'task_incarnation_id': contract.get('task_incarnation_id'),
        'session_id': contract.get('session_id', session.get('session_id')),
        'session_generation': contract.get(
            'session_generation', session.get('generation')
        ),
        'source_spec_id': contract.get('source_spec_id'),
        'contract_sha256': sha256_file(task / 'contract.json'),
        **data,
    }


def route_spec(spec):
    task_map = read_json(spec / 'task-map.json')
    session_path = ROOT / 'docs/agent-system/current-session.json'
    session = read_json(session_path) if session_path.is_file() else {}
    config = load_config()
    routes = []

    for item in task_map.get('tasks', []):
        task_id = str(item['id'])
        risk = item.get('risk', {})
        score, risk_reasons = score_risk(risk)
        process_profile = choose_process_profile(score, risk, None)
        pseudo_contract = {
            'verification_level': item.get('verification_level', 'auto'),
            'verification_level_source': item.get(
                'verification_level_source'
            ),
            'execution_profile': item.get(
                'execution_profile',
                task_map.get('execution_profile', config.get('execution_profile')),
            ),
            'risk': risk,
            'criteria': item.get('criteria', []),
            'control_plane_upgrade': item.get(
                'control_plane_upgrade',
                False,
            ),
        }
        row = route_payload(
            task_id=task_id,
            contract=pseudo_contract,
            process_profile=process_profile,
            score=score,
            risk_reasons=risk_reasons,
            config=config,
        )
        routes.append({
            'task_id': task_id,
            'session_id': task_map.get(
                'session_id', session.get('session_id')
            ),
            'session_generation': task_map.get(
                'session_generation', session.get('generation')
            ),
            **row,
        })

    policy = policy_snapshot(config)
    return {
        'schema_version': 7,
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'kind': 'spec',
        'spec_id': task_map.get('spec_id', spec.name),
        'session_id': task_map.get('session_id', session.get('session_id')),
        'session_generation': task_map.get(
            'session_generation', session.get('generation')
        ),
        'execution_profile': normalize_execution_profile(
            task_map.get('execution_profile'),
            config,
        ),
        'execution_mode': resolve_effective(config)['execution_mode'],
        'task_map_sha256': sha256_file(spec / 'task-map.json'),
        'project_verification_policy': {
            'mode': policy['mode'],
            'updated_at': policy['updated_at'],
        },
        'routes': routes,
    }


def main():
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--task', type=Path)
    group.add_argument('--spec', type=Path)
    args = parser.parse_args()

    if args.task:
        folder = resolve_active_task(args.task)
        data = route_task(folder)
        out = folder / 'routing.json'
        update_state(
            folder,
            'routed',
            process_profile=data['process_profile'],
            execution_profile=data['execution_profile'],
            execution_mode=data['execution_mode'],
            effective_profile_hash=(
                (data.get('effective_profile') or {}).get('profile_hash')
            ),
            verification_level=data['verification_level'],
            verification_level_source=data['verification_level_source'],
            verification_escalated=data['verification_escalated'],
            recommended_model_tier=data['recommended_model_tier'],
            recommended_model_name=data['recommended_model_name'],
            requested_model_id=data['requested_model_id'],
            resolved_model_id=data['resolved_model_id'],
        )
    else:
        folder = resolve_active_spec(args.spec)
        data = route_spec(folder)
        out = folder / 'routing.json'
        update_state(
            folder,
            'routed',
            execution_profile=data['execution_profile'],
            execution_mode=data.get('execution_mode'),
            project_verification_policy=data[
                'project_verification_policy'
            ],
        )

    write_json(out, data)
    print(out)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
