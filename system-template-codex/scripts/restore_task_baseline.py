from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from lifecyclelib import (
    LifecycleError,
    apply_plan,
    create_baseline_restore_plan,
)

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--project', type=Path, default=ROOT)
    parser.add_argument('--package', type=Path, default=ROOT)
    parser.add_argument('--task', required=True)
    parser.add_argument('--preview', action='store_true')
    parser.add_argument('--apply-plan', type=Path)
    args = parser.parse_args()
    try:
        if args.apply_plan:
            plan = json.loads(
                args.apply_plan.read_text(encoding='utf-8-sig')
            )
            if plan.get('action') != 'baseline-restore':
                raise LifecycleError(
                    'INVALID_PLAN',
                    'Expected a baseline-restore plan',
                )
            result = apply_plan(args.project, args.package, plan)
        else:
            result = create_baseline_restore_plan(
                args.project, args.package, args.task
            )
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except LifecycleError as exc:
        print(json.dumps({
            'verdict': 'BLOCKED', 'error': exc.as_dict()
        }, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
