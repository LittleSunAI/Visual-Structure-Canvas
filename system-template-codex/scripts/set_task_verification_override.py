from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path

from agentlib import ROOT, read_json, reissue_route_lock, resolve_active_task, update_state, write_json
from route_work import route_spec, route_task
from set_project_verification_policy import normalize, append_history


def find_active_task(task_id: str) -> Path | None:
    if not re.fullmatch(r'TASK-\d{3,}', task_id):
        raise ValueError('task-id must match TASK-XXX')
    path = ROOT / 'docs/tasks/active' / task_id
    return resolve_active_task(path) if path.is_dir() else None


def reroute_specs_containing(task_id: str) -> list[str]:
    changed = []
    specs_root = ROOT / 'docs/specs/active'
    if not specs_root.exists():
        return changed
    for spec in sorted(specs_root.iterdir()):
        task_map_path = spec / 'task-map.json'
        if not task_map_path.exists():
            continue
        task_map = read_json(task_map_path)
        if not any(
            str(item.get('id')) == task_id
            for item in task_map.get('tasks', [])
        ):
            continue
        data = route_spec(spec)
        write_json(spec / 'routing.json', data)
        reissue_route_lock(
            spec,
            kind='spec',
            reason=f'TASK override changed for {task_id}',
        )
        update_state(
            spec,
            'routed',
            execution_profile='multi-model',
            project_verification_policy=data.get(
                'project_verification_policy'
            ),
        )
        changed.append(spec.name)
    return changed


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--task-id', required=True)
    parser.add_argument(
        '--level',
        required=True,
        help='auto, none, quick, standard, full or inherit',
    )
    parser.add_argument('--reason', default='')
    args = parser.parse_args()

    task_id = args.task_id.strip()
    if not re.fullmatch(r'TASK-\d{3,}', task_id):
        print('task-id must match TASK-XXX')
        return 2
    raw_level = args.level.strip().lower().replace('ё', 'е')
    inherit = raw_level in {
        'inherit', 'project', 'default', 'наследовать',
        'проект', 'по-проекту',
    }
    try:
        level = 'inherit' if inherit else normalize(raw_level)
    except ValueError as exc:
        print(str(exc))
        return 2

    config_path = ROOT / 'agent-system.config.json'
    config = read_json(config_path)
    policy = config.setdefault('project_verification_policy', {})
    overrides = policy.setdefault('task_overrides', {})
    previous = overrides.get(task_id)

    now = datetime.now(timezone.utc).isoformat()
    reason = (
        args.reason.strip()
        or (
            'Return to project policy'
            if inherit
            else f'Explicit TASK override: {level}'
        )
    )

    if inherit:
        overrides.pop(task_id, None)
    else:
        overrides[task_id] = {
            'mode': level,
            'updated_at': now,
            'reason': reason,
        }

    policy['updated_at'] = now
    config['version'] = max(int(config.get('version', 1)), 6)
    write_json(config_path, config)

    active_task = find_active_task(task_id)
    old_level = None
    new_route = None
    revalidation = False
    if active_task and (active_task / 'contract.json').exists():
        old_route = (
            read_json(active_task / 'routing.json')
            if (active_task / 'routing.json').exists()
            else {}
        )
        old_level = old_route.get('verification_level')
        new_route = route_task(active_task)
        write_json(active_task / 'routing.json', new_route)
        reissue_route_lock(
            active_task,
            kind='task',
            reason=f'TASK verification override changed for {task_id}',
        )
        new_level = new_route.get('verification_level')
        has_evidence = (
            (active_task / 'final-verdict.json').exists()
            or any((active_task / 'evidence').rglob('*.json'))
            if (active_task / 'evidence').exists()
            else False
        )
        revalidation = bool(
            old_level
            and old_level != new_level
            and has_evidence
        )
        if revalidation:
            old_state = (
                read_json(active_task / 'state.json')
                if (active_task / 'state.json').exists()
                else {}
            )
            update_state(
                active_task,
                'verification_revalidation_required',
                previous_phase=old_state.get('phase'),
                verification_level=new_level,
                verification_level_previous=old_level,
                verification_level_source=new_route.get(
                    'verification_level_source'
                ),
                last_error=(
                    f'verification level changed from '
                    f'{old_level} to {new_level}; fresh evidence required'
                ),
            )
        else:
            update_state(
                active_task,
                'routed',
                process_profile=new_route.get('process_profile'),
                verification_level=new_level,
                verification_level_source=new_route.get(
                    'verification_level_source'
                ),
                verification_escalated=new_route.get(
                    'verification_escalated'
                ),
            )

    affected_specs = reroute_specs_containing(task_id)

    event = {
        'schema_version': 1,
        'generated_at': now,
        'action': 'set_task_verification_override',
        'task_id': task_id,
        'previous_override': previous,
        'new_override': (
            None if inherit else overrides.get(task_id)
        ),
        'reason': reason,
        'revalidation_required': revalidation,
    }
    append_history(event)

    print(json.dumps({
        'task_id': task_id,
        'project_mode': policy.get('mode', 'auto'),
        'previous_override': previous,
        'task_override': (
            None if inherit else overrides.get(task_id)
        ),
        'inherits_project': inherit,
        'old_resolved_level': old_level,
        'routing': new_route,
        'affected_specs': affected_specs,
        'revalidation_required': revalidation,
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
