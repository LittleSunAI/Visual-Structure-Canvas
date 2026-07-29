from __future__ import annotations

import argparse
import json
from pathlib import Path

from agentlib import (
    ROOT,
    final_verdict_freshness,
    load_config,
    read_json,
    resolve_active_task,
)


def safe_read(path: Path) -> dict:
    try:
        return read_json(path) if path.exists() else {}
    except Exception as exc:
        return {'_error': str(exc)}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--task', required=True, type=Path)
    parser.add_argument(
        '--detail',
        choices=('compact', 'full'),
        default='compact',
    )
    args = parser.parse_args()

    task = resolve_active_task(args.task)
    config = load_config()
    reporting = config.get('reporting', {})
    max_failures = int(reporting.get('max_failure_items', 8))

    contract = safe_read(task / 'contract.json')
    route = safe_read(task / 'routing.json')
    state = safe_read(task / 'state.json')
    verdict = safe_read(task / 'final-verdict.json')
    stale_reasons = final_verdict_freshness(task) if verdict else []
    if (
        state.get('phase') == 'verification_revalidation_required'
        or stale_reasons
    ) and verdict:
        verdict = {
            **verdict,
            'historical_verdict': verdict.get('verdict'),
            'verdict': 'HISTORICAL_STALE',
            'stale_reasons': stale_reasons,
        }
    checks = safe_read(task / 'evidence/machine/check-receipt.json')
    technical = safe_read(task / 'evidence/review/review.json')
    adversarial = safe_read(task / 'evidence/review/adversarial.json')
    visual = safe_read(task / 'evidence/visual/review.json')

    check_rows = []
    for item in checks.get('results', []):
        check_rows.append({
            'id': item.get('criterion_id') or item.get('check_id'),
            'scope': item.get('scope'),
            'passed': item.get('passed'),
            'skipped': item.get('skipped'),
            'exit_code': item.get('exit_code'),
            'duration_seconds': item.get('duration_seconds'),
            'stdout_log': item.get('stdout_log'),
            'stderr_log': item.get('stderr_log'),
        })

    payload = {
        'task_id': contract.get('task_id', task.name),
        'task_incarnation_id': contract.get('task_incarnation_id'),
        'session_id': contract.get('session_id'),
        'session_generation': contract.get('session_generation'),
        'source_spec_id': contract.get('source_spec_id'),
        'title': contract.get('title'),
        'phase': state.get('phase'),
        'fix_cycle': state.get('fix_cycle', 0),
        'project_mode': route.get(
            'project_verification_policy',
            {},
        ).get('mode'),
        'execution': {
            'mode': route.get('execution_mode'),
            'profile': route.get('execution_profile'),
            'effective_profile_id': (
                (route.get('effective_profile') or {}).get('profile_id')
            ),
            'effective_profile_hash': (
                (route.get('effective_profile') or {}).get('profile_hash')
            ),
            'model_tier': route.get('recommended_model_tier'),
            'requested_model_id': route.get('requested_model_id'),
            'resolved_model_id': route.get('resolved_model_id'),
            'actual_model_observed': route.get('actual_model_observed'),
            'fallbacks': route.get('model_fallbacks', []),
            'reasons': route.get('model_reasons', []),
            'role_routes': route.get('role_routes', {}),
        },
        'verification': {
            'requested': route.get('verification_level_requested'),
            'resolved': route.get('verification_level'),
            'source': route.get('verification_level_source'),
            'escalated': route.get('verification_escalated'),
            'reasons': route.get('verification_reasons', []),
        },
        'checks': {
            'overall': checks.get('overall'),
            'count': len(check_rows),
            'failed': [
                item for item in check_rows
                if item.get('passed') is False
            ][:max_failures],
            'skipped': [
                item for item in check_rows
                if item.get('skipped') is True
            ],
            'receipt': (
                'evidence/machine/check-receipt.json'
                if checks
                else None
            ),
        },
        'reviews': {
            'technical': technical.get('verdict'),
            'visual': visual.get('verdict'),
            'adversarial': adversarial.get('verdict'),
            'technical_independence': technical.get('independence'),
            'visual_independence': visual.get('independence'),
            'adversarial_independence': adversarial.get('independence'),
            'technical_receipt': (
                'evidence/review/review.json'
                if technical
                else None
            ),
            'visual_receipt': (
                'evidence/visual/review.json'
                if visual
                else None
            ),
            'adversarial_receipt': (
                'evidence/review/adversarial.json'
                if adversarial
                else None
            ),
        },
        'final': {
            'verdict': verdict.get('verdict'),
            'failures': verdict.get('failures', [])[:max_failures],
            'stale_reasons': verdict.get('stale_reasons', []),
            'receipt': (
                'final-verdict.json'
                if verdict
                else None
            ),
            'visual_evidence_count': len(
                verdict.get('visual_evidence', [])
            ),
        },
        'next_action': (
            'Resolve failures and retry'
            if verdict.get('verdict') == 'FAILED'
            else (
                'Run final verification'
                if checks.get('overall') == 'passed'
                and not verdict.get('verdict')
                else 'Wait for the next authorized task'
            )
        ),
    }

    if args.detail == 'full':
        payload['checks']['results'] = check_rows
        payload['routing'] = route
        payload['state'] = state
        payload['quality_exceptions'] = verdict.get(
            'quality_exceptions',
            {},
        )
        payload['visual_evidence'] = verdict.get(
            'visual_evidence',
            [],
        )

    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
