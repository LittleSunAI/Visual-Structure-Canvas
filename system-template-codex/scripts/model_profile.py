from __future__ import annotations

import argparse
import json
from pathlib import Path

from agentlib import ROOT, read_json
from model_execution import (
    BUILTIN_TEMPLATES,
    apply_preview,
    create_preview,
    delete_profile,
    migrate_config,
    resolve_effective,
    save_profile,
)


def main() -> int:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='command', required=True)

    sub.add_parser('templates')
    profiles = sub.add_parser('profiles')
    profiles.add_argument('--include-builtins', action='store_true')

    effective = sub.add_parser('effective')
    effective.add_argument('--task-id')
    effective.add_argument('--task-type')

    preview = sub.add_parser('preview')
    preview.add_argument('--input', required=True, type=Path)

    apply = sub.add_parser('apply')
    apply.add_argument('--plan-id', required=True)

    save = sub.add_parser('save')
    save.add_argument('--input', required=True, type=Path)
    save.add_argument('--replace', action='store_true')

    delete = sub.add_parser('delete')
    delete.add_argument('--profile-id', required=True)

    args = parser.parse_args()
    config, _ = migrate_config(read_json(ROOT / 'agent-system.config.json'))

    if args.command == 'templates':
        result = BUILTIN_TEMPLATES
    elif args.command == 'profiles':
        result = config['model_execution']['custom_profiles']
        if args.include_builtins:
            result = {
                **{
                    value['id']: value
                    for value in BUILTIN_TEMPLATES.values()
                },
                **result,
            }
    elif args.command == 'effective':
        result = resolve_effective(
            config, task_id=args.task_id, task_type=args.task_type
        )
    elif args.command == 'preview':
        result = create_preview(ROOT, read_json(args.input))
    elif args.command == 'apply':
        result = apply_preview(ROOT, args.plan_id)
    elif args.command == 'save':
        result = save_profile(
            ROOT, read_json(args.input), replace=args.replace
        )
    else:
        result = delete_profile(ROOT, args.profile_id)

    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
