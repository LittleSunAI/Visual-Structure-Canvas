from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from agentlib import load_config, read_json, resolve_active_task, update_state


LEVELS = {'none', 'quick', 'standard', 'full'}


def resolved_level(task: Path, state: dict) -> str:
    level = state.get('verification_level')
    if level in LEVELS:
        return level
    routing = task / 'routing.json'
    if routing.exists():
        level = read_json(routing).get('verification_level')
        if level in LEVELS:
            return level
    return 'standard'


def maximum_cycles(level: str) -> int:
    cfg = load_config()
    return int(
        cfg.get('verification', {})
        .get('levels', {})
        .get(level, {})
        .get(
            'max_fix_cycles',
            cfg.get('review', {}).get('max_fix_cycles', 3),
        )
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--task', required=True, type=Path)
    parser.add_argument(
        '--action',
        required=True,
        choices=('stop', 'resume', 'retry'),
    )
    parser.add_argument('--reason', default='')
    parser.add_argument('--user-authorized', action='store_true')
    args = parser.parse_args()

    task = resolve_active_task(args.task)
    state_path = task / 'state.json'
    state = (
        read_json(state_path)
        if state_path.exists()
        else {
            'schema_version': 2,
            'phase': 'draft',
            'fix_cycle': 0,
        }
    )
    level = resolved_level(task, state)
    now = datetime.now(timezone.utc).isoformat()

    if args.action == 'stop':
        previous = state.get('phase', 'draft')
        update_state(
            task,
            'stopped',
            previous_phase=previous,
            verification_level=level,
            stop_reason=(
                args.reason.strip()
                or 'User requested stop'
            ),
            stopped_at=now,
        )
        result = {
            'phase': 'stopped',
            'previous_phase': previous,
            'verification_level': level,
        }

    elif args.action == 'resume':
        previous = state.get('previous_phase') or 'locked'
        update_state(
            task,
            previous,
            verification_level=level,
            resumed_at=now,
            stop_reason=None,
        )
        result = {
            'phase': previous,
            'resumed': True,
            'verification_level': level,
        }

    else:
        maximum = maximum_cycles(level)
        current = int(state.get('fix_cycle', 0))
        nxt = current + 1
        if nxt > maximum and not args.user_authorized:
            update_state(
                task,
                'blocked',
                verification_level=level,
                last_error=(
                    f'automatic retry limit reached '
                    f'({maximum} for {level})'
                ),
            )
            print(json.dumps({
                'verdict': 'BLOCKED',
                'reason': (
                    f'Automatic retry limit reached '
                    f'({maximum} for {level})'
                ),
                'verification_level': level,
                'options': [
                    'explicit /retry',
                    '/defer',
                    '/waive',
                    '/stop',
                    '/level standard|full',
                ],
            }, ensure_ascii=False, indent=2))
            return 4

        update_state(
            task,
            'retry_requested',
            verification_level=level,
            fix_cycle=nxt,
            retry_reason=(
                args.reason.strip()
                or 'Retry requested'
            ),
            user_authorized_extra_retry=bool(
                args.user_authorized and nxt > maximum
            ),
            retry_requested_at=now,
            last_error=None,
        )
        result = {
            'phase': 'retry_requested',
            'verification_level': level,
            'fix_cycle': nxt,
            'automatic_limit': maximum,
        }

    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
