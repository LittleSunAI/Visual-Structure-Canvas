from __future__ import annotations

import argparse
import json
import re
import sys
import tomllib
from datetime import datetime, timezone
from pathlib import Path

from agentlib import (
    ROOT,
    contract_hash,
    read_json,
    receipt_hash,
    redact_value,
    resolve_active_task,
    runtime_receiver_events,
    safe_project_path,
    sha256_file,
    workspace_fingerprint,
    write_json,
)
from model_execution import (
    ROLE_IDS,
    build_runtime_receipt,
    role_contract,
    validate_escalation_request,
)


IMPLEMENTERS = {
    'luna': 'implementer_luna',
    'terra': 'implementer_terra',
    'sol': 'implementer_sol',
}
FALLBACK_CHAINS = {
    'luna': ['implementer_luna', 'implementer_terra', 'implementer_sol'],
    'terra': ['implementer_terra', 'implementer_sol'],
    'sol': ['implementer_sol'],
}
THREAD_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._:-]{7,}$')


def agent_config(name: str) -> tuple[Path, dict]:
    generated = safe_project_path(f'.codex/agents/generated/{name}.toml')
    path = (
        generated
        if generated.is_file()
        else safe_project_path(f'.codex/agents/{name}.toml')
    )
    return path, tomllib.loads(path.read_text(encoding='utf-8'))


def logical_role(requested: str, route: dict) -> str:
    if requested in ROLE_IDS:
        return requested
    if requested == 'planner':
        return 'change_planning'
    if requested == 'implementer':
        return {
            'direct': 'mechanical_implementation',
            'standard': 'standard_implementation',
            'strict': 'complex_implementation',
        }.get(str(route.get('process_profile')), 'standard_implementation')
    raise ValueError(f'unknown role: {requested}')


def legacy_allowed(requested: str, route: dict) -> list[str]:
    if requested == 'planner':
        allowed = ['planner']
    else:
        allowed = FALLBACK_CHAINS.get(
            str(route.get('recommended_model_tier')), []
        )
    if route.get('execution_profile') == 'full-sol':
        return ['planner'] if requested == 'planner' else ['implementer_sol']
    return allowed


def event_log(data: dict, task: Path) -> tuple[Path, list[dict]]:
    raw_event_value = data.get('raw_event_log')
    if not isinstance(raw_event_value, str) or not raw_event_value.strip():
        raise ValueError('raw_event_log must name a saved Codex JSONL event log')
    path = safe_project_path(raw_event_value)
    if not path.is_file():
        raise ValueError('raw event log is not a regular file')
    path.relative_to((task / 'evidence/runtime').resolve())
    return path, runtime_receiver_events(path)


def hash_input_path(data: dict, key: str, fallback: Path) -> str:
    value = data.get(key)
    if value is None:
        return sha256_file(fallback)
    path = safe_project_path(str(value))
    if not path.is_file():
        raise ValueError(f'{key} is not a regular project file')
    return sha256_file(path)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--task', required=True, type=Path)
    parser.add_argument('--role', required=True)
    parser.add_argument('--input', required=True, type=Path)
    args = parser.parse_args()

    task = resolve_active_task(args.task)
    route_path = task / 'routing.json'
    lock_path = task / 'plan-lock.json'
    if not route_path.is_file() or not lock_path.is_file():
        print('TASK must be routed and locked first.', file=sys.stderr)
        return 2
    route = read_json(route_path)
    try:
        role_id = logical_role(args.role, route)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    input_path = safe_project_path(args.input)
    data = redact_value(read_json(input_path))
    attempts = data.get('attempts')
    if not isinstance(attempts, list) or not attempts:
        print('attempts must be a non-empty array', file=sys.stderr)
        return 2

    is_v2 = int(route.get('schema_version', 0)) >= 7
    mode = route.get('execution_mode', 'agent-routing')
    raw_event_log = None
    observed_events: list[dict] = []
    if mode == 'agent-routing':
        if data.get('event_source') != 'codex-collaboration-event':
            print(
                'event_source must be codex-collaboration-event',
                file=sys.stderr,
            )
            return 2
        try:
            raw_event_log, observed_events = event_log(data, task)
        except (OSError, ValueError) as exc:
            print(f'raw_event_log is unsafe or unreadable: {exc}', file=sys.stderr)
            return 2
    elif mode != 'current-chat-only':
        print('route execution_mode is invalid', file=sys.stderr)
        return 2

    if is_v2:
        role_route = route.get('role_routes', {}).get(role_id, {})
        allowed = []
        if mode == 'agent-routing':
            allowed.append(role_route.get('execution_slot'))
            allowed.extend(
                item.get('execution_slot')
                for item in role_route.get('allowed_escalation', [])
            )
        else:
            allowed = [None]
    else:
        allowed = legacy_allowed(args.role, route)

    normalized = []
    seen_threads = set()
    for index, attempt in enumerate(attempts):
        if not isinstance(attempt, dict):
            print('every attempt must be an object', file=sys.stderr)
            return 2
        name = attempt.get('execution_slot', attempt.get('agent_name'))
        if index >= len(allowed) or name != allowed[index]:
            print('agent attempts violate the locked upward-only chain', file=sys.stderr)
            return 2
        status = attempt.get('status')
        expected_status = 'completed' if index == len(attempts) - 1 else 'failed'
        if status != expected_status:
            print('only the final attempt may complete', file=sys.stderr)
            return 2
        if status == 'failed':
            escalation = attempt.get('escalation')
            if is_v2 and not isinstance(escalation, dict):
                print('failed v2 attempts require structured escalation', file=sys.stderr)
                return 2
            if is_v2:
                try:
                    validate_escalation_request(escalation)
                except ValueError as exc:
                    print(str(exc), file=sys.stderr)
                    return 2
            if not is_v2 and not str(attempt.get('failure_reason', '')).strip():
                print('failed attempts require failure_reason', file=sys.stderr)
                return 2

        thread_id = attempt.get('receiver_thread_id')
        if mode == 'agent-routing':
            thread_id = str(thread_id or '')
            if not THREAD_RE.fullmatch(thread_id) or thread_id in seen_threads:
                print(
                    'receiver_thread_id is missing, malformed, or duplicate',
                    file=sys.stderr,
                )
                return 2
            if not any(
                event.get('receiver_thread_id') == thread_id
                and event.get('agent_name') == name
                and event.get('status') == status
                for event in observed_events
            ):
                print(
                    'receiver/agent/status binding is absent from raw events',
                    file=sys.stderr,
                )
                return 2
            seen_threads.add(thread_id)
            config_path, config = agent_config(str(name))
            requested_model = str(config.get('model'))
            config_hash = sha256_file(config_path)
        else:
            if len(attempts) != 1 or thread_id is not None:
                print(
                    'current-chat-only requires one null-receiver attempt',
                    file=sys.stderr,
                )
                return 2
            requested_model = None
            config_hash = None

        actual = attempt.get('actual_model_observed')
        if (
            actual is not None
            and (
                attempt.get('runtime_observed') is not True
                or (
                    requested_model is not None
                    and actual != requested_model
                )
            )
        ):
            print(
                'actual model lacks runtime evidence or contradicts slot config',
                file=sys.stderr,
            )
            return 2
        normalized.append({
            'agent_name': name,
            'execution_slot': name if is_v2 else None,
            'model': (
                (
                    str(name).split('_')[1]
                    if is_v2
                    and mode == 'agent-routing'
                    and len(str(name).split('_')) == 3
                    else None
                )
            ),
            'receiver_thread_id': thread_id,
            'status': status,
            'failure_reason': attempt.get('failure_reason'),
            'escalation': attempt.get('escalation'),
            'agent_config_sha256': config_hash,
            'requested_model_id': requested_model,
            'actual_model_observed': actual,
            'runtime_observed': attempt.get('runtime_observed') is True,
        })

    selected = normalized[-1]
    generated_at = datetime.now(timezone.utc).isoformat()
    task_contract = read_json(task / 'contract.json')
    lifecycle_identity = {
        'session_id': task_contract.get('session_id'),
        'session_generation': task_contract.get('session_generation'),
        'task_incarnation_id': task_contract.get('task_incarnation_id'),
        'source_spec_id': task_contract.get('source_spec_id'),
    }
    if is_v2:
        contract_path = ROOT / 'docs' / 'agent-system' / 'roles' / f'{role_id}.json'
        expected_contract = role_contract(role_id)
        if not contract_path.is_file() or read_json(contract_path) != expected_contract:
            print('role contract is missing or stale', file=sys.stderr)
            return 2
        try:
            v2_receipt = build_runtime_receipt(
                route=route,
                role_id=role_id,
                role_contract_sha256=sha256_file(contract_path),
                input_packet_sha256=hash_input_path(
                    data, 'input_packet', input_path
                ),
                output_artifact_sha256=hash_input_path(
                    data, 'output_artifact', input_path
                ),
                attempts=normalized,
                actual_model_observed=selected['actual_model_observed'],
            )
        except ValueError as exc:
            print(str(exc), file=sys.stderr)
            return 2
        receipt = {
            **v2_receipt,
            **lifecycle_identity,
            'generated_at': generated_at,
            'kind': 'role-runtime',
            'event_source': (
                'codex-collaboration-event'
                if mode == 'agent-routing' else 'root-session'
            ),
            'runtime_event_binding_verified': mode == 'agent-routing',
            'runtime_provenance_level': (
                'root-captured-structural'
                if mode == 'agent-routing' else 'single-session'
            ),
            'runtime_identity_cryptographically_authenticated': False,
            'runtime_event_log': (
                raw_event_log.relative_to(ROOT).as_posix()
                if raw_event_log else None
            ),
            'runtime_event_log_sha256': (
                sha256_file(raw_event_log) if raw_event_log else None
            ),
            'task_id': task.name,
            'role': role_id,
            'contract_sha256': contract_hash(task),
            'routing_sha256': sha256_file(route_path),
            'plan_lock_sha256': sha256_file(lock_path),
            'source_fingerprint': workspace_fingerprint(ROOT).get('fingerprint'),
            'selected_agent': selected['agent_name'],
            'resolved_model_id': selected['requested_model_id'],
        }
    else:
        receipt = {
            **lifecycle_identity,
            'schema_version': 1,
            'generated_at': generated_at,
            'kind': 'agent-runtime',
            'event_source': 'codex-collaboration-event',
            'runtime_event_binding_verified': True,
            'runtime_provenance_level': 'root-captured-structural',
            'runtime_identity_cryptographically_authenticated': False,
            'runtime_event_log': raw_event_log.relative_to(ROOT).as_posix(),
            'runtime_event_log_sha256': sha256_file(raw_event_log),
            'task_id': task.name,
            'role': args.role,
            'contract_sha256': contract_hash(task),
            'routing_sha256': sha256_file(route_path),
            'plan_lock_sha256': sha256_file(lock_path),
            'source_fingerprint': workspace_fingerprint(ROOT).get('fingerprint'),
            'attempts': normalized,
            'selected_agent': selected['agent_name'],
            'resolved_model_id': selected['requested_model_id'],
            'actual_model_observed': selected['actual_model_observed'],
        }
    receipt['receipt_hash'] = receipt_hash(receipt)
    out = task / 'evidence/runtime' / f'{role_id if is_v2 else args.role}.json'
    write_json(out, receipt)
    print(json.dumps({
        'receipt': out.relative_to(ROOT).as_posix(),
        'selected_agent': receipt['selected_agent'],
        'actual_model_observed': receipt['actual_model_observed'],
        'execution_mode': receipt.get('execution_mode', 'legacy'),
    }, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
