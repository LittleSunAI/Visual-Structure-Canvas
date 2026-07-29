from __future__ import annotations

import argparse
import json
from collections import Counter

from agentlib import (
    ROOT,
    final_verdict_freshness,
    load_config,
    load_quality_exceptions,
    read_json,
)


ATTENTION_PHASES = {
    'blocked',
    'failed',
    'checks_failed',
    'verification_revalidation_required',
    'stopped',
}


def collect():
    items = []
    session_path = ROOT / 'docs/agent-system/current-session.json'
    session = read_json(session_path) if session_path.exists() else {}
    for base, kind in (
        (ROOT / 'docs/specs/active', 'SPEC'),
        (ROOT / 'docs/tasks/active', 'TASK'),
    ):
        if not base.exists():
            continue
        for path in sorted(base.iterdir()):
            if not path.is_dir():
                continue

            state = (
                read_json(path / 'state.json')
                if (path / 'state.json').exists()
                else {}
            )
            route = (
                read_json(path / 'routing.json')
                if (path / 'routing.json').exists()
                else {}
            )
            verdict = (
                read_json(path / 'final-verdict.json')
                if (path / 'final-verdict.json').exists()
                else {}
            )
            stale_reasons = (
                final_verdict_freshness(path)
                if kind == 'TASK' and verdict
                else []
            )
            if (
                state.get('phase') == 'verification_revalidation_required'
                or stale_reasons
            ) and verdict:
                verdict = {
                    **verdict,
                    'verdict': 'HISTORICAL_STALE',
                    'historical_verdict': verdict.get('verdict'),
                    'stale_reasons': stale_reasons,
                }
            exceptions = {}
            exception_errors = []

            contract = {}
            if (
                kind == 'TASK'
                and (path / 'contract.json').exists()
            ):
                contract = read_json(path / 'contract.json')
                loaded, exception_errors = load_quality_exceptions(
                    path,
                    contract,
                )
                exceptions = {
                    cid: {
                        'action': data.get('action'),
                        'reason': data.get('reason'),
                        'followup_task': data.get('followup_task'),
                    }
                    for cid, data in sorted(loaded.items())
                }

            items.append({
                'kind': kind,
                'id': path.name,
                'session_id': session.get('session_id'),
                'session_generation': session.get('generation', 0),
                'is_explicit_active': (
                    session.get(
                        'active_task_id' if kind == 'TASK' else 'active_spec_id'
                    ) == path.name
                ),
                'task_incarnation_id': contract.get('task_incarnation_id'),
                'source_spec_id': contract.get('source_spec_id'),
                'phase': state.get('phase', 'draft'),
                'fix_cycle': state.get('fix_cycle', 0),
                'process_profile': route.get('process_profile'),
                'project_verification_policy': route.get(
                    'project_verification_policy'
                ),
                'verification_level_requested': route.get(
                    'verification_level_requested'
                ),
                'verification_level_source': route.get(
                    'verification_level_source'
                ),
                'verification_task_override': route.get(
                    'verification_task_override'
                ),
                'verification_level': (
                    route.get('verification_level')
                    or state.get('verification_level')
                ),
                'verification_escalated': route.get(
                    'verification_escalated'
                ),
                'verification_reasons': route.get(
                    'verification_reasons',
                    [],
                ),
                'execution_profile': route.get('execution_profile'),
                'execution_mode': route.get('execution_mode'),
                'effective_profile_id': (
                    (route.get('effective_profile') or {}).get('profile_id')
                ),
                'effective_profile_hash': (
                    (route.get('effective_profile') or {}).get('profile_hash')
                ),
                'role_routes': route.get('role_routes', {}),
                'recommended_model_tier': route.get('recommended_model_tier'),
                'recommended_model_name': route.get('recommended_model_name'),
                'requested_model_id': route.get('requested_model_id'),
                'resolved_model_id': route.get('resolved_model_id'),
                'actual_model_observed': route.get('actual_model_observed'),
                'model_fallbacks': route.get('model_fallbacks', []),
                'routes': route.get('routes', []),
                'verdict': verdict.get('verdict'),
                'verdict_stale_reasons': verdict.get('stale_reasons', []),
                'last_error': state.get('last_error'),
                'quality_exceptions': exceptions,
                'exception_errors': exception_errors,
            })
    return items


def compact_item(item: dict) -> dict:
    return {
        'kind': item['kind'],
        'id': item['id'],
        'phase': item['phase'],
        'fix_cycle': item['fix_cycle'],
        'session_id': item.get('session_id'),
        'session_generation': item.get('session_generation'),
        'is_explicit_active': item.get('is_explicit_active'),
        'task_incarnation_id': item.get('task_incarnation_id'),
        'verification_level': item.get('verification_level'),
        'verification_level_source': item.get(
            'verification_level_source'
        ),
        'execution_profile': item.get('execution_profile'),
        'execution_mode': item.get('execution_mode'),
        'effective_profile_id': item.get('effective_profile_id'),
        'recommended_model_tier': item.get('recommended_model_tier'),
        'recommended_model_name': item.get('recommended_model_name'),
        'verification_escalated': item.get(
            'verification_escalated'
        ),
        'verdict': item.get('verdict'),
        'last_error': item.get('last_error'),
        'quality_exception_count': len(
            item.get('quality_exceptions', {})
        ),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        '--detail',
        choices=('compact', 'full'),
        default='compact',
    )
    args = parser.parse_args()

    config = load_config()
    reporting = config.get('reporting', {})
    limit = int(reporting.get('max_table_rows', 12))
    policy = config.get('project_verification_policy', {})
    overrides = policy.get('task_overrides', {})
    if not isinstance(overrides, dict):
        overrides = {}

    items = collect()
    profiles = []
    levels = []
    model_tiers = []

    for item in items:
        if item.get('process_profile'):
            profiles.append(item['process_profile'])
        if item.get('verification_level'):
            levels.append(item['verification_level'])
        if item.get('recommended_model_tier'):
            model_tiers.append(item['recommended_model_tier'])
        for route in item.get('routes', []):
            if route.get('process_profile'):
                profiles.append(route['process_profile'])
            if route.get('verification_level'):
                levels.append(route['verification_level'])
            if route.get('recommended_model_tier'):
                model_tiers.append(route['recommended_model_tier'])

    common = {
        'parent_model': 'gpt-5.6-sol',
        'visible_workflows': ['$agent-dev-build-smart', '$agent-dev-build-full'],
        'model_policy': config.get('model_policy', {}),
        'model_execution': config.get('model_execution', {}),
        'project_verification_policy': {
            'mode': policy.get('mode', 'auto'),
            'risk_escalation': policy.get(
                'risk_escalation',
                True,
            ),
            'updated_at': policy.get('updated_at'),
            'updated_reason': policy.get('updated_reason'),
            'task_overrides': overrides,
        },
        'process_distribution': dict(Counter(profiles)),
        'verification_distribution': dict(Counter(levels)),
        'model_tier_distribution': dict(Counter(model_tiers)),
    }

    if args.detail == 'full':
        payload = {
            **common,
            'items': items,
            'verdict_meanings': {
                'PASSED': 'all required evidence passed',
                'PASSED_WITH_DEBT': (
                    'one or more checks were deferred to follow-up tasks'
                ),
                'ACCEPTED_WITH_WAIVER': (
                    'the user explicitly accepted risk and cancelled '
                    'a noncritical check'
                ),
                'FAILED': 'unresolved required evidence or integrity failure',
            },
        }
    else:
        compact = [compact_item(item) for item in items]
        attention = [
            item for item in compact
            if (
                item.get('phase') in ATTENTION_PHASES
                or item.get('verdict') == 'FAILED'
                or item.get('last_error')
                or item.get('quality_exception_count', 0) > 0
            )
        ]
        active = [
            item for item in compact
            if item.get('phase') not in {
                'passed',
                'passed_with_debt',
                'accepted_with_waiver',
                'completed',
            }
        ]
        payload = {
            **common,
            'counts': {
                'items': len(compact),
                'active': len(active),
                'attention': len(attention),
                'task_overrides': len(overrides),
            },
            'attention': attention[:limit],
            'active_sample': active[:limit],
            'truncated': (
                len(attention) > limit
                or len(active) > limit
            ),
            'full_command': (
                'python -B scripts/workflow_status.py --detail full'
            ),
        }

    payload['note'] = (
        'Changing project/task verification policy does not start '
        'implementation.'
    )
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
