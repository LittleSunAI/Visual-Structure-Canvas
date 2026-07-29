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

TEMPLATE = ROOT / 'docs' / 'templates' / 'SPEC'
ACTIVE = ROOT / 'docs' / 'specs' / 'active'


def next_id() -> str:
    return next_work_id(ROOT, 'SPEC')


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('spec_id', nargs='?', default='AUTO')
    parser.add_argument('title', nargs='+')
    args = parser.parse_args()
    spec_id = next_id() if args.spec_id.upper() == 'AUTO' else args.spec_id.upper()
    title = ' '.join(args.title).strip()
    if not re.fullmatch(r'SPEC-\d{3,}', spec_id):
        print('Spec id must look like SPEC-001', file=sys.stderr)
        return 2
    destination = ACTIVE / spec_id
    if destination.exists():
        print(f'Spec already exists: {destination}', file=sys.stderr)
        return 2
    shutil.copytree(TEMPLATE, destination)
    session_path = ROOT / CURRENT_SESSION
    session = (
        lifecycle_read_json(session_path)
        if session_path.is_file() else empty_session()
    )
    if not session.get('session_id'):
        session['session_id'] = str(uuid.uuid4())
        session['generation'] = max(1, int(session.get('generation') or 0))
    overview = destination / 'overview.md'
    overview.write_text(overview.read_text(encoding='utf-8').replace('SPEC-000 — Title', f'{spec_id} — {title}'), encoding='utf-8')
    for name in ('requirements.json', 'gaps.json', 'task-map.json'):
        path = destination / name
        data = json.loads(path.read_text(encoding='utf-8'))
        data['spec_id'] = spec_id
        if name == 'requirements.json':
            data['title'] = title
        data['session_id'] = session['session_id']
        data['session_generation'] = session['generation']
        write_json(path, data)
    state = json.loads((destination / 'state.json').read_text(encoding='utf-8'))
    state.update({
        'session_id': session['session_id'],
        'session_generation': session['generation'],
    })
    write_json(destination / 'state.json', state)
    if not session.get('active_spec_id'):
        session['active_spec_id'] = spec_id
        write_json(session_path, session)
    print(destination.relative_to(ROOT).as_posix())
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
