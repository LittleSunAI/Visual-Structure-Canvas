from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from lifecyclelib import (
    LifecycleError,
    apply_plan,
    apply_rollback_plan,
    create_package_plan,
    create_rollback_plan,
    create_task_cleanup_plan,
    create_workflow_reset_plan,
    inspect_project,
)


ROOT = Path(__file__).resolve().parents[1]


def _read_object(value: str | None) -> dict:
    if not value:
        return {}
    path = Path(value)
    data = json.loads(path.read_text(encoding='utf-8-sig'))
    if not isinstance(data, dict):
        raise LifecycleError('INVALID_REQUEST', 'Request JSON must be an object')
    return data


def build_parser(default_action: str | None = None) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser()
    parser.add_argument('--project', type=Path, default=ROOT)
    parser.add_argument('--package', type=Path, default=ROOT)
    parser.add_argument(
        '--action',
        choices=(
            'inspect', 'install', 'repair', 'update', 'task-cleanup',
            'workflow-reset', 'rollback',
        ),
        default=default_action or 'inspect',
    )
    parser.add_argument('--preview', action='store_true')
    parser.add_argument('--request-json')
    parser.add_argument('--apply-plan', type=Path)
    parser.add_argument('--fail-after', type=int, help=argparse.SUPPRESS)
    return parser


def run(default_action: str | None = None) -> int:
    args = build_parser(default_action).parse_args()
    try:
        if args.apply_plan:
            plan = _read_object(str(args.apply_plan))
            result = (
                apply_rollback_plan(args.project, args.package, plan)
                if plan.get('action') == 'rollback'
                else apply_plan(
                    args.project,
                    args.package,
                    plan,
                    fail_after=args.fail_after,
                )
            )
        elif args.action == 'inspect':
            result = inspect_project(args.project, args.package)
        else:
            request = _read_object(args.request_json)
            if args.action in {'install', 'repair', 'update'}:
                result = create_package_plan(
                    args.action, args.project, args.package
                )
            elif args.action == 'task-cleanup':
                result = create_task_cleanup_plan(
                    args.project, args.package, request
                )
            elif args.action == 'workflow-reset':
                result = create_workflow_reset_plan(
                    args.project, args.package, request
                )
            else:
                transaction_id = str(request.get('transaction_id') or '')
                result = create_rollback_plan(
                    args.project, args.package, transaction_id
                )
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except LifecycleError as exc:
        print(json.dumps({
            'verdict': 'BLOCKED',
            'error': exc.as_dict(),
        }, ensure_ascii=False, indent=2), file=sys.stderr)
        return 2
    except Exception as exc:
        print(json.dumps({
            'verdict': 'FAILED',
            'error': {'code': 'INTERNAL_ERROR', 'message': str(exc)},
        }, ensure_ascii=False, indent=2), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(run())
