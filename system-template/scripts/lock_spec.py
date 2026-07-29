from __future__ import annotations

import argparse
from datetime import datetime, timezone
from pathlib import Path

from agentlib import read_json, resolve_active_spec, sha256_file, update_state, write_json
from spec_gate import ready_errors

FILES = ['source.md','overview.md','requirements.json','gaps.json','task-map.json','system-impact.md','test-strategy.md','decisions.md','routing.json']


def main() -> int:
    parser = argparse.ArgumentParser(); parser.add_argument('spec_folder', type=Path); parser.add_argument('--force', action='store_true')
    args = parser.parse_args(); spec = resolve_active_spec(args.spec_folder)
    errors = ready_errors(spec)
    if errors:
        for e in errors: print(f'ERROR: {e}')
        return 1
    out = spec / 'spec-lock.json'
    if out.exists() and not args.force:
        print('Spec is already locked. Use --force only after an explicitly approved re-plan.')
        return 1
    state=read_json(spec/'state.json') if (spec/'state.json').is_file() else {}
    write_json(out, {
        'schema_version': 3,
        'spec_id': spec.name,
        'session_id': state.get('session_id'),
        'session_generation': state.get('session_generation'),
        'created_at': datetime.now(timezone.utc).isoformat(),
        'files': {name: sha256_file(spec / name) for name in FILES},
    })
    update_state(spec, 'locked', ready_at=datetime.now(timezone.utc).isoformat())
    print(f'Locked {spec.name}.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
