from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from agentlib import read_json, resolve_active_task, write_json


LEVELS = {'auto', 'none', 'quick', 'standard', 'full'}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--task', required=True, type=Path)
    parser.add_argument('--level', required=True, choices=sorted(LEVELS))
    parser.add_argument('--reason', default='')
    args = parser.parse_args()

    task = resolve_active_task(args.task)
    contract_path = task / 'contract.json'
    lock_path = task / 'plan-lock.json'

    if not contract_path.exists():
        print('contract.json is missing.', file=sys.stderr)
        return 2
    if lock_path.exists():
        print(
            'The TASK is already locked. Change the level through /change so the '
            'contract can be transparently re-gated and re-locked.',
            file=sys.stderr,
        )
        return 3

    contract = read_json(contract_path)
    old = contract.get('verification_level', 'auto')
    contract['schema_version'] = max(int(contract.get('schema_version', 3)), 4)
    contract['verification_level'] = args.level
    write_json(contract_path, contract)

    print(json.dumps({
        'task': task.name,
        'old_level': old,
        'requested_level': args.level,
        'reason': args.reason.strip() or None,
        'note': 'route_work may escalate the requested level when risk requires it',
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
