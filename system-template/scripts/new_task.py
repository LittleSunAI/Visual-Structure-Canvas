from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
import uuid
from pathlib import Path

from agentlib import ROOT, write_json
from lifecyclelib import CURRENT_SESSION, empty_session, next_work_id, read_json as lifecycle_read_json

TEMPLATE = ROOT / 'docs' / 'templates' / 'TASK'
ACTIVE = ROOT / 'docs' / 'tasks' / 'active'


def next_id() -> str:
    return next_work_id(ROOT, 'TASK')


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('task_id', nargs='?', default='AUTO')
    parser.add_argument('title', nargs='+')
    parser.add_argument('--source-spec')
    args = parser.parse_args()

    task_id = next_id() if args.task_id.upper() == 'AUTO' else args.task_id.upper()
    title = ' '.join(args.title).strip()
    if not re.fullmatch(r'TASK-\d{3,}', task_id):
        print('Task id must look like TASK-001', file=sys.stderr)
        return 2

    destination = ACTIVE / task_id
    if destination.exists():
        print(f'Task already exists: {destination}', file=sys.stderr)
        return 2

    shutil.copytree(TEMPLATE, destination)
    for sub in [
        'context',
        'evidence/reference',
        'evidence/actual',
        'evidence/machine',
        'evidence/machine/logs',
        'evidence/visual',
        'evidence/review',
        'evidence/manual',
        'evidence/exceptions',
    ]:
        (destination / sub).mkdir(parents=True, exist_ok=True)

    brief = destination / 'brief.md'
    brief.write_text(brief.read_text(encoding='utf-8').replace('TASK-000 — Title', f'{task_id} — {title}'), encoding='utf-8')
    contract = json.loads((destination / 'contract.json').read_text(encoding='utf-8'))
    contract['task_id'] = task_id
    contract['title'] = title
    session_path = ROOT / CURRENT_SESSION
    session = (
        lifecycle_read_json(session_path)
        if session_path.is_file() else empty_session()
    )
    if not session.get('session_id'):
        session['session_id'] = str(uuid.uuid4())
        session['generation'] = max(1, int(session.get('generation') or 0))
    incarnation = str(uuid.uuid4())
    contract.update({
        'task_incarnation_id': incarnation,
        'session_id': session['session_id'],
        'session_generation': session['generation'],
        'source_spec_id': args.source_spec,
        'source_spec_lock_sha256': None,
        'task_map_entry_sha256': None,
        'source_spec_generation': None,
    })
    write_json(destination / 'contract.json', contract)
    state = json.loads((destination / 'state.json').read_text(encoding='utf-8'))
    state.update({
        'session_id': session['session_id'],
        'session_generation': session['generation'],
        'task_incarnation_id': incarnation,
    })
    write_json(destination / 'state.json', state)
    if not session.get('active_task_id'):
        session['active_task_id'] = task_id
        write_json(session_path, session)
    print(destination.relative_to(ROOT).as_posix())
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
