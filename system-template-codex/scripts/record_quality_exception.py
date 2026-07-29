from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

from agentlib import ROOT, contract_hash, read_json, receipt_hash, resolve_active_task, update_state, write_json
from task_gate import locked_errors

ACTIVE = ROOT / 'docs' / 'tasks' / 'active'
TEMPLATE = ROOT / 'docs' / 'templates' / 'TASK'


def next_task_id() -> str:
    nums = []
    for base in (ROOT / 'docs' / 'tasks' / 'active', ROOT / 'docs' / 'tasks' / 'completed'):
        if not base.exists():
            continue
        for p in base.iterdir():
            if p.is_dir() and p.name.startswith('TASK-'):
                try:
                    nums.append(int(p.name.split('-', 1)[1]))
                except ValueError:
                    pass
    return f'TASK-{max(nums, default=0) + 1:03d}'


def create_followup(source_task: Path, criterion: dict, reason: str) -> str:
    task_id = next_task_id()
    destination = ACTIVE / task_id
    shutil.copytree(TEMPLATE, destination)
    for sub in [
        'evidence/reference', 'evidence/actual', 'evidence/machine',
        'evidence/visual', 'evidence/review', 'evidence/manual', 'evidence/exceptions'
    ]:
        (destination / sub).mkdir(parents=True, exist_ok=True)

    title = f"Finish deferred verification {source_task.name}/{criterion['id']}"
    brief = f"""# {task_id} — {title}

## User outcome

The deferred verification from {source_task.name}/{criterion['id']} is completed with fresh evidence.

## Request

Complete the verification that was explicitly deferred from {source_task.name}.

## Chosen approach

Reproduce the original criterion and run the same verification against the current product state.

## Alternatives considered

Leaving the debt unresolved was rejected.

## Assumptions

The original requirement remains valid.

## Current behavior

The original task continued with this verification recorded as debt.

## Expected behavior

The criterion has fresh evidence and independent approval.

## Included scope

- Original criterion: {criterion['requirement']}
- Deferred reason: {reason}

## Excluded scope

- Unrelated product changes.

## Affected systems

- The systems touched by {source_task.name}/{criterion['id']}.

## Visual references

Reuse the original locked reference when the criterion is visual.

## Constraints and risks

Do not weaken or replace the original pass condition.
"""
    (destination / 'brief.md').write_text(brief, encoding='utf-8')

    contract = read_json(destination / 'contract.json')
    contract['task_id'] = task_id
    contract['title'] = title
    copied = json.loads(json.dumps(criterion))
    copied['id'] = 'AC-01'
    copied['criticality'] = copied.get('criticality', 'normal')
    copied['waivable'] = False
    contract['criteria'] = [copied]
    contract['risk']['unclear_requirements'] = False
    write_json(destination / 'contract.json', contract)
    return task_id


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--task', required=True, type=Path)
    parser.add_argument('--action', required=True, choices=('defer', 'waive'))
    parser.add_argument('--criterion', required=True)
    parser.add_argument('--reason', required=True)
    parser.add_argument('--followup-task')
    args = parser.parse_args()

    task = resolve_active_task(args.task)
    errors = locked_errors(task)
    if errors:
        for error in errors:
            print(f'ERROR: {error}', file=sys.stderr)
        return 2

    contract = read_json(task / 'contract.json')
    criterion = next((c for c in contract.get('criteria', []) if c.get('id') == args.criterion), None)
    if criterion is None:
        print(f'Unknown criterion: {args.criterion}', file=sys.stderr)
        return 2

    critical = criterion.get('criticality', 'normal') == 'critical' or criterion.get('waivable', True) is False
    if critical:
        print(f'{args.criterion} is critical/non-waivable. It cannot be deferred or waived.', file=sys.stderr)
        return 3

    reason = args.reason.strip()
    if not reason:
        print('A transparent reason is required.', file=sys.stderr)
        return 2

    followup = None
    if args.action == 'defer':
        followup = args.followup_task or create_followup(task, criterion, reason)
        followup_path = ACTIVE / followup
        completed_path = ROOT / 'docs' / 'tasks' / 'completed' / followup
        if not followup_path.exists() and not completed_path.exists():
            print(f'Follow-up task does not exist: {followup}', file=sys.stderr)
            return 2

    folder = task / 'evidence' / 'exceptions'
    folder.mkdir(parents=True, exist_ok=True)
    out = folder / f'{args.criterion}.json'
    previous = read_json(out) if out.exists() else None
    payload = {
        'schema_version': 1,
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'task_id': contract['task_id'],
        'criterion_id': args.criterion,
        'action': args.action,
        'reason': reason,
        'accepted_by': 'user',
        'contract_sha256': contract_hash(task),
        'followup_task': followup,
        'supersedes_receipt_hash': previous.get('receipt_hash') if previous else None,
    }
    payload['receipt_hash'] = receipt_hash(payload)
    write_json(out, payload)

    state = read_json(task / 'state.json') if (task / 'state.json').exists() else {'schema_version': 2, 'phase': 'locked'}
    active = sorted(set(state.get('quality_exception_criteria', [])) | {args.criterion})
    update_state(
        task,
        state.get('phase', 'locked'),
        quality_exception_criteria=active,
        last_quality_exception=args.action,
        last_error=None,
    )
    print(json.dumps({
        'recorded': args.action,
        'criterion': args.criterion,
        'reason': reason,
        'followup_task': followup,
        'receipt': out.relative_to(ROOT).as_posix() if out.is_relative_to(ROOT) else out.as_posix(),
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
