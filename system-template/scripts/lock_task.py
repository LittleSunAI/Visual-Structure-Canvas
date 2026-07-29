from __future__ import annotations

import argparse
from datetime import datetime, timezone
from pathlib import Path

from agentlib import ROOT, brief_hash, canonical_json, contract_hash, image_dimensions, load_config, read_json, resolve_active_task, sha256_bytes, sha256_file, update_state, write_json
from route_work import route_task
from task_gate import plan_errors

DEFAULT_CONTROL_PATHS = ['AGENTS.md','agent-system.config.json','.codex','.agents/skills','scripts','docs/templates','docs/quality']


def iter_control_files():
    paths=load_config().get('protected_paths',DEFAULT_CONTROL_PATHS)
    seen=set()
    for rel in paths:
        p=ROOT/rel
        candidates=[p] if p.is_file() else sorted(p.rglob('*')) if p.is_dir() else []
        for item in candidates:
            if item.is_file() and '__pycache__' not in item.parts:
                normalized=item.relative_to(ROOT).as_posix()
                if normalized not in seen:
                    seen.add(normalized); yield normalized,item


def reference_files(task: Path, contract: dict) -> tuple[dict[str,str],list[str]]:
    hashes={}; errors=[]
    for criterion in contract.get('criteria',[]):
        if criterion.get('verification',{}).get('type')!='visual': continue
        for state in criterion['verification'].get('required_states',[]):
            rel=state.get('reference',''); path=task/rel
            if not path.exists() or path.stat().st_size<32:
                errors.append(f"{criterion['id']}/{state.get('name')}: visual reference is missing before lock: {rel}")
                continue
            if image_dimensions(path) is None:
                errors.append(f"{criterion['id']}/{state.get('name')}: reference is not a valid PNG/JPEG: {rel}")
                continue
            hashes[rel]=sha256_file(path)
    return hashes,errors


def main() -> int:
    parser=argparse.ArgumentParser(); parser.add_argument('task_folder',type=Path); parser.add_argument('--force',action='store_true')
    args=parser.parse_args(); task=resolve_active_task(args.task_folder)
    contract=read_json(task/'contract.json') if (task/'contract.json').exists() else {}
    binding_errors=[]
    source_spec_id=contract.get('source_spec_id')
    if source_spec_id:
        matches=[]
        for state in ('active','completed','archived'):
            candidate=ROOT/'docs/specs'/state/str(source_spec_id)
            if candidate.is_dir(): matches.append(candidate)
        if len(matches)!=1:
            binding_errors.append('explicit source_spec_id must resolve to exactly one SPEC')
        else:
            spec=matches[0]; spec_lock=spec/'spec-lock.json'; task_map=spec/'task-map.json'
            if not spec_lock.is_file() or not task_map.is_file():
                binding_errors.append('explicit source SPEC must have spec-lock.json and task-map.json')
            else:
                mapping=read_json(task_map)
                entries=[item for item in mapping.get('tasks',[]) if item.get('id')==task.name]
                if len(entries)!=1:
                    binding_errors.append('explicit source SPEC must contain exactly one TASK map entry')
                else:
                    spec_state=read_json(spec/'state.json') if (spec/'state.json').is_file() else {}
                    contract.update({
                        'source_spec_lock_sha256':sha256_file(spec_lock),
                        'task_map_entry_sha256':sha256_bytes(canonical_json(entries[0])),
                        'source_spec_generation':spec_state.get('session_generation'),
                    })
                    write_json(task/'contract.json',contract)
    errors=plan_errors(task)+binding_errors
    refs,ref_errors=reference_files(task,contract)
    if not contract.get('reference_updates_authorized',False): errors.extend(ref_errors)
    if errors:
        for error in errors: print(f'ERROR: {error}')
        return 1
    lock_path=task/'plan-lock.json'
    if lock_path.exists() and not args.force:
        print('Task is already locked. Use --force only for an explicitly approved re-plan.'); return 1
    route = route_task(task)
    write_json(task/'routing.json', route)
    if route.get('routing_status') != 'READY':
        update_state(
            task,
            'blocked',
            last_error='no allowed implementation model is available',
        )
        print('BLOCKED: no allowed upward model fallback is available')
        return 2
    control={rel:sha256_file(path) for rel,path in iter_control_files()}
    lock={
        'schema_version':5,'task_id':task.name,'created_at':datetime.now(timezone.utc).isoformat(),
        'task_incarnation_id':contract.get('task_incarnation_id'),
        'session_id':contract.get('session_id'),
        'session_generation':contract.get('session_generation'),
        'source_spec_id':contract.get('source_spec_id'),
        'control_plane_version':(ROOT/'VERSION.txt').read_text(encoding='utf-8').strip(),
        'brief_sha256':brief_hash(task),'contract_sha256':contract_hash(task),
        'routing_sha256':sha256_file(task/'routing.json'),
        'control_files':control,'reference_files':refs,
    }
    write_json(lock_path,lock)
    update_state(task,'locked',locked_at=lock['created_at'],routing_sha256=lock['routing_sha256'],last_error=None)
    print(f'Locked {task.name}: {lock["contract_sha256"][:12]} ({len(control)} control files, {len(refs)} references)')
    return 0


if __name__=='__main__': raise SystemExit(main())
