from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from lifecyclelib import LifecycleError, create_task_baseline

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--project', type=Path, default=ROOT)
    parser.add_argument('--task', required=True)
    parser.add_argument('--planned-path', action='append', default=[])
    parser.add_argument('--preview', action='store_true')
    parser.add_argument('--apply-plan', type=Path)
    args = parser.parse_args()
    try:
        if args.preview:
            result = {
                'action': 'create-task-baseline',
                'task_id': args.task,
                'planned_paths': sorted(set(args.planned_path)),
                'writes_on_preview': False,
            }
        elif args.apply_plan:
            plan = json.loads(
                args.apply_plan.read_text(encoding='utf-8-sig')
            )
            result = create_task_baseline(
                args.project,
                str(plan['task_id']),
                list(plan.get('planned_paths', [])),
            )
        else:
            result = create_task_baseline(
                args.project, args.task, args.planned_path
            )
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except (LifecycleError, KeyError, ValueError) as exc:
        print(json.dumps({'verdict': 'BLOCKED', 'error': str(exc)}), file=sys.stderr)
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
