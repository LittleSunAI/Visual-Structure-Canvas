from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from agentlib import ROOT, resolve_active_task


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--task', required=True, type=Path)
    parser.add_argument(
        '--role',
        required=True,
        choices=('planner', 'implementer', 'reviewer', 'adversarial', 'visual'),
    )
    parser.add_argument('--path', required=True)
    parser.add_argument('--reason', required=True)
    args = parser.parse_args()

    task = resolve_active_task(args.task)

    requested = (ROOT / args.path).resolve()
    try:
        requested.relative_to(ROOT.resolve())
    except Exception:
        print('Requested path leaves the project root.')
        return 2

    reason = args.reason.strip()
    if len(reason) < 12:
        print('A concrete expansion reason is required.')
        return 2

    folder = task / 'context'
    folder.mkdir(parents=True, exist_ok=True)
    log = folder / 'expansions.jsonl'
    payload = {
        'schema_version': 1,
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'task_id': task.name,
        'role': args.role,
        'path': requested.relative_to(ROOT).as_posix(),
        'reason': reason,
    }
    with log.open('a', encoding='utf-8') as stream:
        stream.write(json.dumps(payload, ensure_ascii=False) + '\n')
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
