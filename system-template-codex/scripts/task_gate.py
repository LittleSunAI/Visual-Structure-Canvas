from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

from agentlib import ROOT, brief_hash, contract_hash, image_dimensions, read_json, resolve_active_task, safe_command_argv, safe_project_path, safe_task_path, sha256_file
from model_execution import ROLE_IDS, validate_change
from lifecyclelib import CURRENT_SESSION, validate_context_identity

ALLOWED_TYPES = {'automated', 'integration', 'visual', 'manual-reproducible'}
PLACEHOLDER_RE = re.compile(r'\b(CHANGE_ME|TODO|TBD)\b', re.I)
DANGEROUS_COMMAND = re.compile(r'(\brm\s+-[^\n]*rf|\bgit\s+reset\s+--hard|\bgit\s+clean\s+-[^\n]*f|\bremove-item\b[^\n]*-recurse[^\n]*-force|\bdiskpart\b|\bshutdown\b)', re.I)


def ready_text(value: object, minimum: int) -> bool:
    text = str(value or '').strip()
    return len(text) >= minimum and not PLACEHOLDER_RE.search(text)


def plan_errors(task_dir: Path) -> list[str]:
    errors: list[str] = []
    brief = task_dir / 'brief.md'
    contract_path = task_dir / 'contract.json'
    if not brief.exists():
        errors.append('brief.md is missing')
    else:
        text = brief.read_text(encoding='utf-8', errors='replace')
        if len(text.strip()) < 120 or PLACEHOLDER_RE.search(text):
            errors.append('brief.md is too empty or still contains placeholders')
    if not contract_path.exists():
        return errors + ['contract.json is missing']
    try:
        data = read_json(contract_path)
    except Exception as exc:
        return errors + [f'contract.json is invalid: {exc}']

    if data.get('schema_version') not in {3, 4, 5, 6}:
        errors.append('contract schema_version must be 3, 4, 5 or 6')
    if data.get('task_id') != task_dir.name or not re.fullmatch(r'TASK-\d{3,}', str(data.get('task_id',''))):
        errors.append('contract task_id must match the TASK-XXX folder name')
    if not ready_text(data.get('title'), 5):
        errors.append('contract title is missing')
    if data.get('execution_profile') not in {'multi-model', 'smart', 'full-sol'}:
        errors.append('execution_profile must be multi-model, smart or full-sol')
    if data.get('execution_level') not in {None, 'idea', 'work', 'full'}:
        errors.append('execution_level must be idea, work or full when present')
    task_type = str(data.get('task_type', 'general'))
    if not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,63}', task_type):
        errors.append('task_type must be a portable lowercase identifier')
    model_override = data.get('model_execution_override')
    if model_override is not None:
        if not isinstance(model_override, dict):
            errors.append('model_execution_override must be null or object')
        else:
            try:
                validate_change({
                    'action': 'apply',
                    'scope': 'task',
                    'target': data.get('task_id'),
                    **model_override,
                })
            except ValueError as exc:
                errors.append(f'model_execution_override is invalid: {exc}')
    if data.get('verification_level', 'auto') not in {'auto', 'none', 'quick', 'standard', 'full'}:
        errors.append('verification_level must be auto, none, quick, standard or full')
    if not isinstance(data.get('reference_updates_authorized'), bool):
        errors.append('reference_updates_authorized must be boolean')
    if data.get('schema_version') == 6:
        if not re.fullmatch(
            r'[0-9a-fA-F-]{36}',
            str(data.get('task_incarnation_id') or ''),
        ):
            errors.append('task_incarnation_id must be a UUID')
        session_path = ROOT / CURRENT_SESSION
        session = read_json(session_path) if session_path.exists() else {}
        if data.get('session_id') != session.get('session_id'):
            errors.append('contract session_id is stale')
        if data.get('session_generation') != session.get('generation'):
            errors.append('contract session_generation is stale')

    criteria = data.get('criteria')
    if not isinstance(criteria, list) or not criteria:
        return errors + ['criteria must be a non-empty array']
    seen = set()
    for i, criterion in enumerate(criteria, 1):
        if not isinstance(criterion, dict):
            errors.append(f'criterion #{i} must be an object')
            continue
        cid = str(criterion.get('id', '')).strip(); label = cid or f'criterion #{i}'
        if not re.fullmatch(r'AC-\d{2,}', cid): errors.append(f'{label}: id must look like AC-01')
        if cid in seen: errors.append(f'{label}: duplicate id')
        seen.add(cid)
        if not ready_text(criterion.get('requirement'), 12): errors.append(f'{label}: requirement is not concrete')
        criticality = criterion.get('criticality', 'normal')
        if criticality not in {'normal', 'critical'}: errors.append(f'{label}: criticality must be normal or critical')
        waivable = criterion.get('waivable', True)
        if not isinstance(waivable, bool): errors.append(f'{label}: waivable must be boolean')
        if criticality == 'critical' and waivable is not False:
            errors.append(f'{label}: critical criteria must set waivable=false')
        verification = criterion.get('verification')
        if not isinstance(verification, dict):
            errors.append(f'{label}: verification object is missing'); continue
        vtype = verification.get('type')
        if vtype not in ALLOWED_TYPES: errors.append(f'{label}: invalid verification type')
        if not ready_text(verification.get('expected'), 8): errors.append(f'{label}: expected pass condition is missing')
        if vtype in {'automated','integration'}:
            command = str(verification.get('command','')).strip()
            if not ready_text(command, 3): errors.append(f'{label}: executable command is required')
            if '\n' in command or '\r' in command: errors.append(f'{label}: command must be a single line')
            if DANGEROUS_COMMAND.search(command): errors.append(f'{label}: command contains a destructive operation')
            try: safe_command_argv(command)
            except ValueError as exc: errors.append(f'{label}: unsafe command: {exc}')
        if vtype == 'manual-reproducible':
            steps = verification.get('steps')
            if not isinstance(steps,list) or not steps: errors.append(f'{label}: reproducible steps are required')
            elif any(not ready_text(step, 4) for step in steps): errors.append(f'{label}: every manual step must be concrete')
        if vtype == 'visual':
            states = verification.get('required_states')
            if not isinstance(states,list) or not states:
                errors.append(f'{label}: at least one visual state is required')
            else:
                names=set()
                for n,state in enumerate(states,1):
                    if not isinstance(state,dict): errors.append(f'{label}: visual state #{n} is invalid'); continue
                    name=str(state.get('name','')).strip()
                    if not name or name in names: errors.append(f'{label}: visual states need unique names')
                    names.add(name)
                    viewport=str(state.get('viewport','')).lower().strip()
                    if not re.fullmatch(r'\d{2,5}x\d{2,5}',viewport): errors.append(f'{label}/{name or n}: invalid viewport')
                    ref=str(state.get('reference','')).strip(); actual=str(state.get('actual','')).strip()
                    for field,value in [('reference',ref),('actual',actual)]:
                        p=safe_task_path(task_dir,value) if value else None
                        if p is None: errors.append(f'{label}/{name or n}: {field} must be a relative path inside the task')
                        elif p.suffix.lower() not in {'.png','.jpg','.jpeg'}: errors.append(f'{label}/{name or n}: {field} must be PNG/JPEG')
                    if ref and actual and ref == actual: errors.append(f'{label}/{name or n}: reference and actual paths must differ')

    risk=data.get('risk')
    if not isinstance(risk,dict): errors.append('contract risk object is missing')
    else:
        for key in ('architecture_change','data_migration','security_sensitive','critical_visual','unclear_requirements','existing_tests','irreversible'):
            if not isinstance(risk.get(key),bool): errors.append(f'risk.{key} must be boolean')
        count=risk.get('cross_module_count')
        if not isinstance(count,int) or count<0: errors.append('risk.cross_module_count must be a nonnegative integer')
    return errors


def locked_errors(task_dir: Path) -> list[str]:
    errors=plan_errors(task_dir)
    lock_path=task_dir/'plan-lock.json'
    if not lock_path.exists(): return errors+['plan-lock.json is missing']
    try:
        lock=read_json(lock_path)
        if lock.get('schema_version') not in {4, 5}: errors.append('plan-lock schema_version must be 4 or 5')
        if lock.get('task_id') != task_dir.name: errors.append('plan-lock belongs to another TASK')
        if lock.get('brief_sha256') != brief_hash(task_dir): errors.append('brief.md changed after lock')
        if lock.get('contract_sha256') != contract_hash(task_dir): errors.append('contract.json changed after lock')
        contract=read_json(task_dir/'contract.json')
        if contract.get('task_incarnation_id'):
            if lock.get('task_incarnation_id') != contract.get('task_incarnation_id'):
                errors.append('plan-lock belongs to another TASK incarnation')
            if lock.get('session_id') != contract.get('session_id'):
                errors.append('plan-lock session_id is stale')
            if lock.get('session_generation') != contract.get('session_generation'):
                errors.append('plan-lock session_generation is stale')
            for context_path in sorted((task_dir / 'context').glob('*.json')):
                try:
                    valid, failures = validate_context_identity(
                        ROOT, task_dir, read_json(context_path)
                    )
                    if not valid:
                        errors.append(
                            f'{context_path.name} is stale: {", ".join(failures)}'
                        )
                except Exception as exc:
                    errors.append(f'{context_path.name} is invalid: {exc}')
        route_path=task_dir/'routing.json'
        if not route_path.exists(): errors.append('routing.json is missing; lock the task again')
        else:
            route=read_json(route_path)
            if lock.get('routing_sha256') != sha256_file(route_path): errors.append('routing.json changed after lock')
            if route.get('contract_sha256') != contract_hash(task_dir): errors.append('routing.json is stale or belongs to another contract')
            if route.get('process_profile') not in {'direct','standard','strict'}: errors.append('routing.json has an invalid process profile')
            v2_route = int(route.get('schema_version', 0)) >= 7
            mode = route.get('execution_mode')
            if v2_route and mode not in {'agent-routing','current-chat-only'}:
                errors.append('routing.json has an invalid execution mode')
            if (
                route.get('recommended_model_tier') not in {'luna','terra','sol'}
                and not (
                    v2_route
                    and mode == 'current-chat-only'
                    and route.get('recommended_model_tier') is None
                )
            ):
                errors.append('routing.json has an invalid model tier')
            expected_models={'luna':'gpt-5.6-luna','terra':'gpt-5.6-terra','sol':'gpt-5.6-sol'}
            tier=route.get('recommended_model_tier')
            if tier in expected_models and route.get('requested_model_id') != expected_models[tier]: errors.append('routing.json requested model does not match tier')
            for field in ('resolved_model_id','resolved_model_tier','model_reasoning_effort','model_fallbacks','model_availability_verified','requested_model_availability_verified','model_fallback_used','routing_status'):
                if field not in route: errors.append(f'routing.json is missing {field}')
            if route.get('routing_status') != 'READY': errors.append('routing is BLOCKED because no allowed model is available')
            if route.get('execution_profile') not in {'smart','full-sol'}: errors.append('routing.json has an invalid execution profile')
            if v2_route:
                role_routes=route.get('role_routes')
                if not isinstance(role_routes,dict) or set(role_routes)!=set(ROLE_IDS):
                    errors.append('routing.json must contain all 15 role routes')
                if mode=='agent-routing' and route.get('effective_profile') is None:
                    errors.append('agent-routing requires an effective profile snapshot')
                if mode=='current-chat-only' and route.get('effective_profile') is not None:
                    errors.append('current-chat-only must not contain an effective profile')
            from route_work import route_task
            expected_route=route_task(task_dir)
            stable=['contract_sha256','process_profile','execution_profile','verification_level_requested','verification_level_source','verification_level','verification_escalated','recommended_model_tier','requested_model_id','resolved_model_id','resolved_model_tier','model_reasoning_effort','model_fallbacks','model_reasons','model_availability_verified','requested_model_availability_verified','model_fallback_used','routing_status']
            if v2_route:
                stable.extend(('execution_mode','effective_profile','role_routes','escalation','model_execution_snapshot_sha256','missing_execution_slots','unavailable_role_models'))
            for field in stable:
                if route.get(field)!=expected_route.get(field): errors.append(f'routing.json is not canonical: {field}')
        for rel,expected_hash in lock.get('control_files',{}).items():
            try: current=safe_project_path(rel)
            except ValueError as exc:
                errors.append(f'invalid control-plane lock path {rel}: {exc}'); continue
            if not current.exists() or sha256_file(current)!=expected_hash: errors.append(f'control-plane file changed after lock: {rel}')
        if not contract.get('reference_updates_authorized',False):
            for rel,expected_hash in lock.get('reference_files',{}).items():
                current=safe_task_path(task_dir, rel)
                if current is None:
                    errors.append(f'invalid visual reference lock path: {rel}'); continue
                if not current.exists() or sha256_file(current)!=expected_hash: errors.append(f'visual reference changed after lock: {rel}')
    except Exception as exc:
        errors.append(f'plan-lock.json is invalid: {exc}')
    return errors


def main() -> int:
    parser=argparse.ArgumentParser(); parser.add_argument('task_folder',type=Path); parser.add_argument('--phase',choices=('plan','locked'),required=True)
    args=parser.parse_args(); task=resolve_active_task(args.task_folder); errors=plan_errors(task) if args.phase=='plan' else locked_errors(task)
    if errors:
        for error in errors: print(f'ERROR: {error}',file=sys.stderr)
        return 1
    print(f'{args.phase.upper()} gate passed for {task.name}.'); return 0


if __name__=='__main__': raise SystemExit(main())
