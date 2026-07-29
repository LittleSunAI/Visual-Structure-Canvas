from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from agentlib import ROOT, atomic_write_text, read_json, reissue_route_lock, safe_project_path, update_state, write_json
from route_work import route_spec, route_task


ALIASES = {
    'n': 'none',
    'none': 'none',
    'off': 'none',
    'no-checks': 'none',
    'a': 'auto',
    'auto': 'auto',
    'automatic': 'auto',
    'авто': 'auto',
    'автоматически': 'auto',
    'q': 'quick',
    'quick': 'quick',
    'fast': 'quick',
    'minimal': 'quick',
    'минимальная': 'quick',
    'минимальный': 'quick',
    'быстро': 'quick',
    'быстрая': 'quick',
    's': 'standard',
    'standard': 'standard',
    'normal': 'standard',
    'обычно': 'standard',
    'обычная': 'standard',
    'стандарт': 'standard',
    'стандартная': 'standard',
    'f': 'full',
    'full': 'full',
    'maximum': 'full',
    'max': 'full',
    'полная': 'full',
    'полный': 'full',
    'максимальная': 'full',
    'по-полной': 'full',
}


def normalize(value: str) -> str:
    key = value.strip().lower().replace('ё', 'е')
    if key not in ALIASES:
        raise ValueError(
            'Unknown level. Use auto, none, quick, standard or full.'
        )
    return ALIASES[key]


def append_history(payload: dict) -> None:
    config = read_json(ROOT / 'agent-system.config.json')
    rel = (
        config.get('project_verification_policy', {})
        .get('history_file', 'docs/verification-policy/history.jsonl')
    )
    path = safe_project_path(rel, allow_missing=True)
    previous = path.read_text(encoding='utf-8') if path.exists() else ''
    atomic_write_text(
        path,
        previous + json.dumps(payload, ensure_ascii=False) + '\n',
    )


def reroute_all() -> dict:
    changed_tasks = []
    active_specs = []
    active_tasks = []

    specs_root = ROOT / 'docs/specs/active'
    if specs_root.exists():
        for spec in sorted(specs_root.iterdir()):
            if not spec.is_dir() or not (spec / 'task-map.json').exists():
                continue
            data = route_spec(spec)
            write_json(spec / 'routing.json', data)
            reissue_route_lock(
                spec,
                kind='spec',
                reason='project verification policy changed',
            )
            update_state(
                spec,
                'routed',
                execution_profile='multi-model',
                project_verification_policy=data.get(
                    'project_verification_policy'
                ),
            )
            active_specs.append({
                'spec_id': data.get('spec_id', spec.name),
                'routes': [
                    {
                        'task_id': route.get('task_id'),
                        'requested': route.get(
                            'verification_level_requested'
                        ),
                        'resolved': route.get('verification_level'),
                        'source': route.get(
                            'verification_level_source'
                        ),
                        'escalated': route.get(
                            'verification_escalated'
                        ),
                    }
                    for route in data.get('routes', [])
                ],
            })

    tasks_root = ROOT / 'docs/tasks/active'
    if tasks_root.exists():
        for task in sorted(tasks_root.iterdir()):
            if not task.is_dir() or not (task / 'contract.json').exists():
                continue
            old_route = (
                read_json(task / 'routing.json')
                if (task / 'routing.json').exists()
                else {}
            )
            old_level = old_route.get('verification_level')
            data = route_task(task)
            write_json(task / 'routing.json', data)
            reissue_route_lock(
                task,
                kind='task',
                reason='project verification policy changed',
            )
            new_level = data.get('verification_level')
            has_evidence = (
                (task / 'final-verdict.json').exists()
                or any((task / 'evidence').rglob('*.json'))
                if (task / 'evidence').exists()
                else False
            )
            needs_revalidation = bool(
                old_level
                and old_level != new_level
                and has_evidence
            )
            if needs_revalidation:
                previous_state = (
                    read_json(task / 'state.json')
                    if (task / 'state.json').exists()
                    else {}
                )
                update_state(
                    task,
                    'verification_revalidation_required',
                    previous_phase=previous_state.get('phase'),
                    verification_level=new_level,
                    verification_level_previous=old_level,
                    verification_level_source=data.get(
                        'verification_level_source'
                    ),
                    last_error=(
                        f'verification level changed from '
                        f'{old_level} to {new_level}; fresh evidence required'
                    ),
                )
                changed_tasks.append(task.name)
            else:
                update_state(
                    task,
                    'routed',
                    process_profile=data.get('process_profile'),
                    verification_level=new_level,
                    verification_level_source=data.get(
                        'verification_level_source'
                    ),
                    verification_escalated=data.get(
                        'verification_escalated'
                    ),
                )
            active_tasks.append({
                'task_id': data.get('task_id', task.name),
                'requested': data.get('verification_level_requested'),
                'resolved': new_level,
                'source': data.get('verification_level_source'),
                'escalated': data.get('verification_escalated'),
                'revalidation_required': needs_revalidation,
            })

    return {
        'active_specs': active_specs,
        'active_tasks': active_tasks,
        'revalidation_required': changed_tasks,
    }


def compact_result(result: dict, limit: int) -> dict:
    tasks = result['active_tasks']
    escalated = [
        item for item in tasks if item.get('escalated')
    ]
    revalidation = [
        item for item in tasks if item.get('revalidation_required')
    ]
    distribution = {}
    for item in tasks:
        level = item.get('resolved') or 'unknown'
        distribution[level] = distribution.get(level, 0) + 1

    return {
        'active_specs': len(result['active_specs']),
        'active_tasks': len(tasks),
        'resolved_distribution': distribution,
        'escalated_count': len(escalated),
        'revalidation_count': len(revalidation),
        'escalated_sample': escalated[:limit],
        'revalidation_sample': revalidation[:limit],
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--mode', required=True)
    parser.add_argument('--reason', default='')
    parser.add_argument(
        '--preserve-task-overrides',
        action='store_true',
        help='Keep individual TASK exceptions instead of resetting them.',
    )
    parser.add_argument(
        '--full-report',
        action='store_true',
        help='Print every TASK row instead of the compact summary.',
    )
    args = parser.parse_args()

    try:
        mode = normalize(args.mode)
    except ValueError as exc:
        print(str(exc))
        return 2

    config_path = ROOT / 'agent-system.config.json'
    config = read_json(config_path)
    reporting = config.get('reporting', {})
    limit = int(reporting.get('max_table_rows', 12))
    policy = config.setdefault('project_verification_policy', {})
    old_mode = policy.get('mode', 'auto')
    old_overrides = dict(policy.get('task_overrides', {}))

    cleared = []
    if not args.preserve_task_overrides:
        cleared = sorted(old_overrides)
        policy['task_overrides'] = {}

    now = datetime.now(timezone.utc).isoformat()
    policy.update({
        'mode': mode,
        'risk_escalation': True,
        'updated_at': now,
        'updated_reason': (
            args.reason.strip()
            or f'Bulk project assignment: {mode}'
        ),
        'history_file': policy.get(
            'history_file',
            'docs/verification-policy/history.jsonl',
        ),
        'clear_task_overrides_on_bulk_assignment': True,
    })
    config['version'] = max(int(config.get('version', 1)), 7)
    write_json(config_path, config)

    rerouted = reroute_all()
    full_payload = {
        'project_mode_old': old_mode,
        'project_mode_new': mode,
        'task_overrides_cleared': cleared,
        'task_overrides_preserved': bool(
            args.preserve_task_overrides
        ),
        **rerouted,
        'rule': (
            'Individual /task-level overrides take precedence after '
            'this bulk assignment. Risk may only escalate the level.'
        ),
    }
    full_path = ROOT / 'docs/verification-policy/last-assignment.json'
    write_json(full_path, full_payload)

    event = {
        'schema_version': 1,
        'generated_at': now,
        'action': 'assign_project_verification_levels',
        'old_mode': old_mode,
        'new_mode': mode,
        'task_overrides_cleared': cleared,
        'task_overrides_preserved': bool(
            args.preserve_task_overrides
        ),
        'reason': policy['updated_reason'],
        'active_task_count': len(rerouted['active_tasks']),
        'revalidation_required': rerouted[
            'revalidation_required'
        ],
        'full_report': full_path.relative_to(ROOT).as_posix(),
    }
    append_history(event)

    output = full_payload if args.full_report else {
        'project_mode_old': old_mode,
        'project_mode_new': mode,
        'task_overrides_cleared_count': len(cleared),
        **compact_result(rerouted, limit),
        'full_report': full_path.relative_to(ROOT).as_posix(),
        'rule': full_payload['rule'],
    }
    print(json.dumps(output, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
