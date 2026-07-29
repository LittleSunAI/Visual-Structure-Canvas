from __future__ import annotations

import argparse
import re
import tomllib
from datetime import datetime, timezone
from pathlib import Path

from agentlib import (
    ROOT, brief_hash, contract_hash, evidence_manifest, image_dimensions, load_config,
    load_quality_exceptions, read_json, receipt_hash, resolve_active_task,
    runtime_receiver_events, safe_project_path, safe_task_path,
    sha256_file, update_state, workspace_fingerprint, write_json,
)
from task_gate import locked_errors
from model_execution import ROLE_BY_ID, role_contract, validate_escalation_request
from lifecyclelib import (
    baseline_product_root,
    LifecycleError,
    safe_target as lifecycle_safe_target,
    tree_sha256,
)


LEVEL_ORDER = {'none': -1, 'quick': 0, 'standard': 1, 'full': 2}
THREAD_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._:-]{7,}$')
FALLBACK_CHAINS = {
    'luna': ['implementer_luna', 'implementer_terra', 'implementer_sol'],
    'terra': ['implementer_terra', 'implementer_sol'],
    'sol': ['implementer_sol'],
}


def valid_receipt(data: dict) -> bool:
    return data.get('receipt_hash') == receipt_hash(data)


def final_status(exceptions: dict[str, dict]) -> str:
    if any(x.get('action') == 'waive' for x in exceptions.values()):
        return 'ACCEPTED_WITH_WAIVER'
    if any(x.get('action') == 'defer' for x in exceptions.values()):
        return 'PASSED_WITH_DEBT'
    return 'PASSED'


def expected_review_verdict(exceptions: dict[str, dict]) -> str:
    if any(x.get('action') == 'waive' for x in exceptions.values()):
        return 'ACCEPTED_WITH_WAIVER'
    if any(x.get('action') == 'defer' for x in exceptions.values()):
        return 'APPROVED_WITH_DEBT'
    return 'APPROVED'


def task_result_manifest(
    task: Path,
    contract: dict,
    contract_sha256: str,
    source_fingerprint: str | None,
) -> dict | None:
    incarnation = contract.get('task_incarnation_id')
    if not incarnation:
        return None
    baseline_path = lifecycle_safe_target(
        ROOT,
        f'.agent-system/task-baselines/{incarnation}/receipt.json',
    )
    if not baseline_path.is_file():
        return None
    baseline = read_json(baseline_path)
    if (
        baseline.get('verified') is not True
        or baseline.get('task_id') != contract.get('task_id', task.name)
        or baseline.get('task_incarnation_id') != incarnation
    ):
        raise ValueError('task baseline identity is invalid')
    product_root = baseline_product_root(ROOT, baseline)
    records = []
    for row in baseline.get('records', []):
        rel = str(row.get('path') or '')
        target = lifecycle_safe_target(product_root, rel)
        backup_rel = row.get('backup_path')
        if backup_rel:
            backup = lifecycle_safe_target(
                ROOT, str(backup_rel), allow_missing=False
            )
            if tree_sha256(backup) != row.get('original_sha256'):
                raise ValueError(f'task baseline item is stale: {rel}')
        records.append({
            'path': rel,
            'baseline_sha256': row.get('original_sha256'),
            'result_sha256': tree_sha256(target),
            'result_kind': (
                'directory' if target.is_dir()
                else ('file' if target.is_file() else 'missing')
            ),
        })
    result = {
        'schema_version': 1,
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'task_id': contract.get('task_id', task.name),
        'task_incarnation_id': incarnation,
        'session_id': contract.get('session_id'),
        'session_generation': contract.get('session_generation'),
        'contract_sha256': contract_sha256,
        'source_fingerprint': source_fingerprint,
        'baseline_receipt_sha256': sha256_file(baseline_path),
        'product_root': str(baseline.get('product_root') or '.'),
        'records': records,
        'verified': True,
    }
    result['receipt_hash'] = receipt_hash(result)
    return result


def resolved_level(task: Path, contract: dict) -> str:
    routing = task / 'routing.json'
    if routing.exists():
        level = read_json(routing).get('verification_level')
        if level in LEVEL_ORDER:
            return level
    level = contract.get('verification_level')
    return level if level in LEVEL_ORDER else 'standard'


def verification_policy(level: str) -> dict:
    return (
        load_config()
        .get('verification', {})
        .get('levels', {})
        .get(level, {})
    )


def active_project_checks(level: str) -> list[dict]:
    result = []
    for check in load_config().get('checks', []):
        if not str(check.get('command', '')).strip():
            continue
        minimum = check.get('minimum_level', 'standard')
        if minimum not in LEVEL_ORDER:
            minimum = 'standard'
        if LEVEL_ORDER[minimum] <= LEVEL_ORDER[level]:
            result.append(check)
    return result


def validate_event_provenance(
    data: dict,
    *,
    task: Path,
    label: str,
    expected_events: list[tuple[str, str, str]],
    failures: list[str],
) -> None:
    if (
        data.get('runtime_provenance_level') != 'root-captured-structural'
        or data.get('runtime_identity_cryptographically_authenticated')
        is not False
    ):
        failures.append(f'{label} overstates or omits provenance level')
    rel = data.get('runtime_event_log')
    digest = data.get('runtime_event_log_sha256')
    try:
        event_log = safe_project_path(str(rel))
        event_log.relative_to((task / 'evidence/runtime').resolve())
        observed = runtime_receiver_events(event_log)
    except (OSError, ValueError) as exc:
        failures.append(f'{label} raw event log is unsafe or unreadable: {exc}')
        return
    if not digest or sha256_file(event_log) != digest:
        failures.append(f'{label} raw event log hash is invalid')
    for thread_id, agent_name, status in expected_events:
        if not any(
            item.get('receiver_thread_id') == thread_id
            and item.get('agent_name') == agent_name
            and item.get('status') == status
            for item in observed
        ):
            failures.append(
                f'{label} receiver/agent/status binding is absent from raw events'
            )


def validate_review(
    *,
    task: Path,
    path: Path,
    label: str,
    expected_role: str,
    expected_top: str,
    contract: dict,
    exceptions: dict[str, dict],
    source: dict,
    contract_sha256: str,
    check: dict | None,
    verification_level: str,
    route: dict,
    failures: list[str],
) -> dict | None:
    if not path.exists():
        failures.append(f'{label} receipt is missing')
        return None

    review = read_json(path)
    if not valid_receipt(review):
        failures.append(f'{label} receipt hash is invalid')
    if review.get('verdict') != expected_top:
        failures.append(
            f"{label} verdict is {review.get('verdict')!r}, "
            f"not {expected_top}"
        )
    if review.get('reviewer_role') != expected_role:
        failures.append(f'{label} receipt has the wrong reviewer role')
    is_v2 = int(route.get('schema_version', 0)) >= 7
    expected_role_id = {
        'Reviewer': 'technical_review',
        'Adversarial Reviewer': 'adversarial_review',
    }[expected_role]
    if is_v2:
        mode = route.get('execution_mode')
        role_route = route.get('role_routes', {}).get(expected_role_id, {})
        if (
            review.get('execution_mode') != mode
            or review.get('role_id') != expected_role_id
            or review.get('configured_model') != role_route.get('model')
            or review.get('configured_reasoning') != role_route.get('reasoning')
            or review.get('cross_model_independence_claimed') is not False
        ):
            failures.append(f'{label} v2 role provenance is invalid')
        if mode == 'current-chat-only':
            if (
                review.get('independence') != 'single-session'
                or review.get('executor') != 'root-session'
                or review.get('agent_name') is not None
                or review.get('selected_execution_slot') is not None
                or review.get('thread_id') is not None
                or review.get('runtime_event_log') is not None
                or review.get('runtime_provenance_level') != 'single-session'
            ):
                failures.append(
                    f'{label} overstates current-chat-only independence'
                )
        elif mode == 'agent-routing':
            expected_agent = role_route.get('execution_slot')
            agent_config = (
                ROOT / '.codex' / 'agents' / 'generated'
                / f'{expected_agent}.toml'
            )
            try:
                agent_data = tomllib.loads(
                    agent_config.read_text(encoding='utf-8')
                )
            except Exception:
                agent_data = {}
            requested_model = agent_data.get('model')
            if (
                review.get('independence') != 'separate-thread'
                or review.get('executor') != 'custom-agent'
                or not agent_config.is_file()
                or review.get('agent_name') != expected_agent
                or review.get('selected_execution_slot') != expected_agent
                or review.get('agent_config_sha256') != sha256_file(agent_config)
                or review.get('requested_model_id') != requested_model
                or review.get('actual_model_observed') not in {None, requested_model}
            ):
                failures.append(f'{label} agent/model provenance is invalid')
            thread_id = review.get('thread_id')
            if not isinstance(thread_id, str) or not THREAD_RE.fullmatch(thread_id):
                failures.append(f'{label} thread ID is malformed')
            else:
                validate_event_provenance(
                    review,
                    task=task,
                    label=label,
                    expected_events=[(
                        thread_id, str(expected_agent), 'completed'
                    )],
                    failures=failures,
                )
        else:
            failures.append(f'{label} execution mode is invalid')
    else:
        expected_agent = {
            'Reviewer': 'technical_reviewer',
            'Adversarial Reviewer': 'adversarial_reviewer',
        }[expected_role]
        agent_config = ROOT / '.codex/agents' / f'{expected_agent}.toml'
        agent_data = tomllib.loads(agent_config.read_text(encoding='utf-8'))
        requested_model = agent_data.get('model')
        if (
            review.get('agent_name') != expected_agent
            or review.get('agent_config_sha256') != sha256_file(agent_config)
            or review.get('requested_model_id') != requested_model
            or review.get('actual_model_observed') not in {None, requested_model}
        ):
            failures.append(f'{label} agent/model provenance is invalid')
        thread_id = review.get('thread_id')
        if not isinstance(thread_id, str) or not THREAD_RE.fullmatch(thread_id):
            failures.append(f'{label} thread ID is malformed')
        else:
            validate_event_provenance(
                review,
                task=task,
                label=label,
                expected_events=[(thread_id, expected_agent, 'completed')],
                failures=failures,
            )
    if review.get('verification_level') != verification_level:
        failures.append(f'{label} used another verification level')
    if (
        review.get('contract_sha256') != contract_sha256
        or review.get('source_fingerprint') != source.get('fingerprint')
    ):
        failures.append(
            f'{label} is stale or belongs to another source state'
        )
    if check and review.get('check_receipt_hash') != check.get('receipt_hash'):
        failures.append(
            f'{label} did not review the current machine receipt'
        )

    criterion_results = {
        item.get('criterion_id'): item.get('verdict')
        for item in review.get('criteria', [])
        if isinstance(item, dict)
    }
    for criterion in contract.get('criteria', []):
        cid = criterion['id']
        if cid in exceptions:
            expected = (
                'deferred'
                if exceptions[cid]['action'] == 'defer'
                else 'waived'
            )
        else:
            expected = 'approved'
        if criterion_results.get(cid) != expected:
            failures.append(
                f'{label}: {cid} is not resolved as {expected}'
            )
    return review


def validate_runtime_receipt(
    *,
    task: Path,
    role: str,
    route: dict,
    contract_sha256: str,
    source_fingerprint: str,
    failures: list[str],
) -> dict | None:
    path = task / 'evidence/runtime' / f'{role}.json'
    if not path.is_file():
        failures.append(f'{role} runtime receipt is missing')
        return None
    receipt = read_json(path)
    if not valid_receipt(receipt):
        failures.append(f'{role} runtime receipt hash is invalid')
    if (
        receipt.get('schema_version') != 1
        or receipt.get('kind') != 'agent-runtime'
        or receipt.get('task_id') != task.name
        or receipt.get('role') != role
        or
        receipt.get('runtime_event_binding_verified') is not True
        or receipt.get('runtime_provenance_level')
        != 'root-captured-structural'
        or receipt.get('runtime_identity_cryptographically_authenticated')
        is not False
        or receipt.get('event_source') != 'codex-collaboration-event'
        or receipt.get('contract_sha256') != contract_sha256
        or receipt.get('routing_sha256') != sha256_file(task / 'routing.json')
        or receipt.get('plan_lock_sha256') != sha256_file(task / 'plan-lock.json')
        or receipt.get('source_fingerprint') != source_fingerprint
    ):
        failures.append(f'{role} runtime receipt is stale or unverified')
    attempts = receipt.get('attempts', [])
    if not isinstance(attempts, list):
        failures.append(f'{role} runtime attempts are not an array')
        attempts = []
    if route.get('execution_profile') == 'full-sol':
        allowed = ['planner'] if role == 'planner' else ['implementer_sol']
    elif role == 'planner':
        allowed = ['planner']
    else:
        allowed = FALLBACK_CHAINS.get(str(route.get('recommended_model_tier')), [])
    if (
        not attempts
        or not isinstance(attempts[-1], dict)
        or attempts[-1].get('status') != 'completed'
        or not attempts[-1].get('receiver_thread_id')
        or receipt.get('selected_agent') != attempts[-1].get('agent_name')
    ):
        failures.append(f'{role} runtime completion is invalid')
    seen_threads: set[str] = set()
    for index, attempt in enumerate(attempts):
        if not isinstance(attempt, dict):
            failures.append(f'{role} runtime attempt is not an object')
            continue
        name = attempt.get('agent_name')
        expected_status = 'completed' if index == len(attempts) - 1 else 'failed'
        thread_id = attempt.get('receiver_thread_id')
        if index >= len(allowed) or name != allowed[index]:
            failures.append(f'{role} attempts violate the upward-only chain')
        if attempt.get('status') != expected_status:
            failures.append(f'{role} attempt status sequence is invalid')
        if expected_status == 'failed' and not str(
            attempt.get('failure_reason', '')
        ).strip():
            failures.append(f'{role} failed attempt lacks a reason')
        if (
            not isinstance(thread_id, str)
            or not THREAD_RE.fullmatch(thread_id)
            or thread_id in seen_threads
        ):
            failures.append(f'{role} attempt thread ID is malformed or duplicate')
        else:
            seen_threads.add(thread_id)
        config_path = ROOT / '.codex/agents' / f'{name}.toml'
        try:
            config = tomllib.loads(config_path.read_text(encoding='utf-8'))
        except Exception:
            failures.append(f'{role} references an unknown agent: {name}')
            continue
        model = config.get('model')
        if (
            attempt.get('agent_config_sha256') != sha256_file(config_path)
            or attempt.get('requested_model_id') != model
            or attempt.get('actual_model_observed') not in {None, model}
        ):
            failures.append(f'{role} attempt provenance is invalid: {name}')
    if attempts:
        selected = attempts[-1]
        if (
            receipt.get('selected_agent') != selected.get('agent_name')
            or receipt.get('resolved_model_id')
            != selected.get('requested_model_id')
            or receipt.get('actual_model_observed')
            != selected.get('actual_model_observed')
        ):
            failures.append(f'{role} selected agent/model fields are inconsistent')
        validate_event_provenance(
            receipt,
            task=task,
            label=f'{role} runtime',
            expected_events=[
                (
                    str(item.get('receiver_thread_id', '')),
                    str(item.get('agent_name', '')),
                    str(item.get('status', '')),
                )
                for item in attempts if isinstance(item, dict)
            ],
            failures=failures,
        )
    if route.get('execution_profile') == 'full-sol':
        expected = 'planner' if role == 'planner' else 'implementer_sol'
        if len(attempts) != 1 or receipt.get('selected_agent') != expected:
            failures.append(f'Full Sol {role} did not use {expected}')
    return receipt


def validate_v2_runtime_receipt(
    *,
    task: Path,
    role_id: str,
    route: dict,
    contract_sha256: str,
    source_fingerprint: str,
    failures: list[str],
) -> dict | None:
    path = task / 'evidence/runtime' / f'{role_id}.json'
    if not path.is_file():
        failures.append(f'{role_id} runtime receipt is missing')
        return None
    receipt = read_json(path)
    role_route = route.get('role_routes', {}).get(role_id, {})
    mode = route.get('execution_mode')
    contract_path = (
        ROOT / 'docs' / 'agent-system' / 'roles' / f'{role_id}.json'
    )
    try:
        contract_current = (
            contract_path.is_file()
            and read_json(contract_path) == role_contract(role_id)
        )
    except ValueError:
        contract_current = False
    if not valid_receipt(receipt):
        failures.append(f'{role_id} runtime receipt hash is invalid')
    if (
        receipt.get('schema_version') != 2
        or receipt.get('kind') != 'role-runtime'
        or receipt.get('task_id') != task.name
        or receipt.get('role') != role_id
        or receipt.get('role_id') != role_id
        or receipt.get('execution_mode') != mode
        or receipt.get('contract_sha256') != contract_sha256
        or receipt.get('routing_sha256') != sha256_file(task / 'routing.json')
        or receipt.get('plan_lock_sha256') != sha256_file(task / 'plan-lock.json')
        or receipt.get('source_fingerprint') != source_fingerprint
        or not contract_current
        or receipt.get('role_contract_sha256')
        != (sha256_file(contract_path) if contract_path.is_file() else None)
        or receipt.get('configured_model') != role_route.get('model')
        or receipt.get('configured_reasoning') != role_route.get('reasoning')
        or receipt.get('selected_execution_slot')
        != (
            (receipt.get('attempts') or [{}])[-1].get(
                'execution_slot',
                (receipt.get('attempts') or [{}])[-1].get('agent_name'),
            )
        )
    ):
        failures.append(f'{role_id} runtime receipt is stale or unverified')

    attempts = receipt.get('attempts')
    if not isinstance(attempts, list) or not attempts:
        failures.append(f'{role_id} runtime attempts are missing')
        return receipt
    allowed = [role_route.get('execution_slot')]
    allowed.extend(
        item.get('execution_slot')
        for item in role_route.get('allowed_escalation', [])
    )
    if mode == 'current-chat-only':
        allowed = [None]
    seen_threads: set[str] = set()
    expected_events = []
    for index, attempt in enumerate(attempts):
        if not isinstance(attempt, dict):
            failures.append(f'{role_id} runtime attempt is not an object')
            continue
        expected_status = 'completed' if index == len(attempts) - 1 else 'failed'
        slot = attempt.get('execution_slot', attempt.get('agent_name'))
        thread_id = attempt.get('receiver_thread_id')
        if index >= len(allowed) or slot != allowed[index]:
            failures.append(f'{role_id} attempts violate locked escalation')
        if attempt.get('status') != expected_status:
            failures.append(f'{role_id} attempt status sequence is invalid')
        if expected_status == 'failed':
            try:
                validate_escalation_request(attempt.get('escalation'))
            except ValueError:
                failures.append(
                    f'{role_id} failed attempt has invalid escalation'
                )
        if mode == 'agent-routing':
            if (
                not isinstance(thread_id, str)
                or not THREAD_RE.fullmatch(thread_id)
                or thread_id in seen_threads
            ):
                failures.append(
                    f'{role_id} attempt thread ID is malformed or duplicate'
                )
            else:
                seen_threads.add(thread_id)
                expected_events.append((
                    thread_id, str(slot), str(attempt.get('status'))
                ))
            config_path = (
                ROOT / '.codex' / 'agents' / 'generated' / f'{slot}.toml'
            )
            try:
                config = tomllib.loads(
                    config_path.read_text(encoding='utf-8')
                )
            except Exception:
                failures.append(
                    f'{role_id} references an unknown execution slot: {slot}'
                )
                continue
            requested = config.get('model')
            if (
                attempt.get('agent_config_sha256') != sha256_file(config_path)
                or attempt.get('requested_model_id') != requested
                or attempt.get('actual_model_observed') not in {None, requested}
            ):
                failures.append(
                    f'{role_id} attempt provenance is invalid: {slot}'
                )
        elif mode == 'current-chat-only':
            if (
                len(attempts) != 1
                or thread_id is not None
                or receipt.get('executor') != 'root-session'
                or receipt.get('runtime_provenance_level') != 'single-session'
                or receipt.get('runtime_event_log') is not None
            ):
                failures.append(
                    f'{role_id} current-chat-only receipt overstates provenance'
                )
        else:
            failures.append(f'{role_id} execution mode is invalid')
    if attempts[-1].get('status') != 'completed':
        failures.append(f'{role_id} runtime did not complete')
    if mode == 'agent-routing':
        validate_event_provenance(
            receipt,
            task=task,
            label=f'{role_id} runtime',
            expected_events=expected_events,
            failures=failures,
        )
    if (
        receipt.get('actual_model_observed') is not None
        and attempts[-1].get('runtime_observed') is not True
    ):
        failures.append(f'{role_id} invents actual_model_observed')
    return receipt


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('task_folder', type=Path)
    args = parser.parse_args()

    task = resolve_active_task(args.task_folder)
    failures = locked_errors(task)
    contract = (
        read_json(task / 'contract.json')
        if (task / 'contract.json').exists()
        else {'criteria': [], 'task_id': task.name}
    )
    source = workspace_fingerprint(ROOT)
    c_hash = (
        contract_hash(task)
        if (task / 'contract.json').exists()
        else None
    )
    b_hash = (
        brief_hash(task)
        if (task / 'brief.md').exists()
        else None
    )
    level = resolved_level(task, contract)
    policy = verification_policy(level)
    route = (
        read_json(task / 'routing.json')
        if (task / 'routing.json').is_file()
        else {}
    )
    skip_custom_agent_smoke = (
        route.get('execution_mode') == 'current-chat-only'
    )
    compatibility_path = ROOT / 'docs/model-routing/codex-cli-compatibility.json'
    try:
        compatibility = (
            {}
            if skip_custom_agent_smoke else read_json(compatibility_path)
        )
        child_smoke = compatibility.get('custom_agent_child_smoke', {})
        smoke_log_rel = child_smoke.get('raw_event_log')
        smoke_log_hash = child_smoke.get('raw_event_log_sha256')
        smoke_receivers = child_smoke.get('receiver_thread_ids')
        smoke_agent = child_smoke.get('requested_agent')
        smoke_bound = False
        if child_smoke.get('result') == 'PASSED':
            try:
                smoke_log = safe_project_path(str(smoke_log_rel))
                smoke_events = runtime_receiver_events(smoke_log)
                smoke_agent_config = safe_project_path(
                    f'.codex/agents/{smoke_agent}.toml'
                )
                valid_smoke_receivers = (
                    isinstance(smoke_receivers, list)
                    and bool(smoke_receivers)
                    and len(smoke_receivers) == len(set(smoke_receivers))
                    and all(
                        isinstance(item, str) and THREAD_RE.fullmatch(item)
                        for item in smoke_receivers
                    )
                )
                smoke_bound = (
                    compatibility.get('schema_version') == 1
                    and compatibility.get('overall') == 'PASSED'
                    and valid_receipt(compatibility)
                    and isinstance(smoke_agent, str)
                    and bool(smoke_agent)
                    and smoke_agent_config.is_file()
                    and valid_smoke_receivers
                    and child_smoke.get('runtime_provenance_level')
                    == 'root-captured-structural'
                    and child_smoke.get(
                        'runtime_identity_cryptographically_authenticated'
                    ) is False
                    and sha256_file(smoke_log) == smoke_log_hash
                    and all(any(
                        event.get('receiver_thread_id') == receiver_id
                        and event.get('agent_name') == smoke_agent
                        and event.get('status') == 'completed'
                        for event in smoke_events
                    ) for receiver_id in smoke_receivers)
                )
            except (OSError, ValueError):
                smoke_bound = False
        if not skip_custom_agent_smoke and (
            child_smoke.get('result') != 'PASSED'
            or not smoke_bound
            or child_smoke.get('child_completion_observed') is not True
            or child_smoke.get('root_text_accepted_as_evidence') is not False
        ):
            failures.append(
                'custom-agent child runtime smoke is not independently verified'
            )
    except Exception as exc:
        failures.append(f'custom-agent compatibility receipt is invalid: {exc}')
    if contract.get('execution_profile') == 'full-sol' and (
        route.get('recommended_model_tier') != 'sol'
        or route.get('requested_model_id') != 'gpt-5.6-sol'
        or route.get('resolved_model_id') != 'gpt-5.6-sol'
        or route.get('resolved_model_tier') != 'sol'
        or route.get('model_fallback_used') is not False
        or route.get('routing_status') != 'READY'
        or level != 'full'
    ):
        failures.append('Full Sol route/model provenance is invalid')
    is_v2_route = int(route.get('schema_version', 0)) >= 7
    implementation_role = {
        'direct': 'mechanical_implementation',
        'standard': 'standard_implementation',
        'strict': 'complex_implementation',
    }.get(str(route.get('process_profile')), 'standard_implementation')
    if is_v2_route:
        implementer_runtime = validate_v2_runtime_receipt(
            task=task,
            role_id=implementation_role,
            route=route,
            contract_sha256=c_hash,
            source_fingerprint=source.get('fingerprint'),
            failures=failures,
        )
    else:
        implementer_runtime = validate_runtime_receipt(
            task=task,
            role='implementer',
            route=route,
            contract_sha256=c_hash,
            source_fingerprint=source.get('fingerprint'),
            failures=failures,
        )
    planner_runtime = None
    if contract.get('execution_profile') == 'full-sol':
        if is_v2_route:
            planner_runtime = validate_v2_runtime_receipt(
                task=task,
                role_id='change_planning',
                route=route,
                contract_sha256=c_hash,
                source_fingerprint=source.get('fingerprint'),
                failures=failures,
            )
        else:
            planner_runtime = validate_runtime_receipt(
                task=task,
                role='planner',
                route=route,
                contract_sha256=c_hash,
                source_fingerprint=source.get('fingerprint'),
                failures=failures,
            )

    exceptions, exception_errors = load_quality_exceptions(task, contract)
    failures.extend(exception_errors)
    excepted_ids = set(exceptions)

    check_path = task / 'evidence/machine/check-receipt.json'
    check = None
    automated_ids = {
        c['id']
        for c in contract.get('criteria', [])
        if c.get('verification', {}).get('type')
        in {'automated', 'integration'}
        and c['id'] not in excepted_ids
    }
    active_checks = active_project_checks(level)
    required_project_ids = {
        str(item.get('id'))
        for item in active_checks
        if item.get('required', True)
    }

    if automated_ids or required_project_ids:
        if not check_path.exists():
            failures.append('machine check receipt is missing')
        else:
            check = read_json(check_path)
            if not valid_receipt(check):
                failures.append(
                    'machine check receipt hash is invalid'
                )
            if check.get('contract_sha256') != c_hash:
                failures.append(
                    'machine receipt belongs to another contract'
                )
            if check.get('brief_sha256') != b_hash:
                failures.append(
                    'machine receipt belongs to another brief'
                )
            if (
                check.get('source', {}).get('fingerprint')
                != source.get('fingerprint')
            ):
                failures.append(
                    'source changed after machine checks'
                )
            if check.get('verification_level') != level:
                failures.append(
                    'machine checks used another verification level'
                )
            if check.get('overall') != 'passed':
                failures.append('machine checks did not pass')
            for result in check.get('results', []):
                for key in ('stdout', 'stderr'):
                    rel = result.get(f'{key}_log')
                    expected = result.get(f'{key}_log_sha256')
                    if not rel:
                        continue
                    try:
                        log_path = safe_project_path(rel)
                    except ValueError:
                        failures.append(f'machine {key} log path is unsafe')
                        continue
                    if not log_path.exists() or not expected:
                        failures.append(f'machine {key} log/hash is missing')
                    elif sha256_file(log_path) != expected:
                        failures.append(f'machine {key} log changed after checks')

            result_ids = {
                result.get('criterion_id')
                for result in check.get('results', [])
                if result.get('passed') is True
                and result.get('exit_code') == 0
            }
            for cid in automated_ids - result_ids:
                failures.append(
                    f'{cid} has no passing fresh machine result'
                )

            project_ids = {
                result.get('check_id')
                for result in check.get('results', [])
                if result.get('scope') == 'project'
                and result.get('passed') is True
                and result.get('exit_code') == 0
            }
            for cid in required_project_ids - project_ids:
                failures.append(
                    f'project check {cid} has no passing fresh result '
                    f'for level {level}'
                )

    manual_ids = {
        c['id']
        for c in contract.get('criteria', [])
        if c.get('verification', {}).get('type')
        == 'manual-reproducible'
        and c['id'] not in excepted_ids
    }
    for cid in manual_ids:
        path = task / 'evidence/manual' / f'{cid}.json'
        if not path.exists():
            failures.append(
                f'{cid} manual evidence receipt is missing'
            )
            continue
        data = read_json(path)
        if not valid_receipt(data):
            failures.append(
                f'{cid} manual evidence hash is invalid'
            )
        if data.get('verdict') != 'PASSED':
            failures.append(
                f'{cid} manual check did not pass'
            )
        if (
            data.get('contract_sha256') != c_hash
            or data.get('source_fingerprint')
            != source.get('fingerprint')
        ):
            failures.append(
                f'{cid} manual evidence is stale'
            )
        criterion = next(
            item
            for item in contract['criteria']
            if item['id'] == cid
        )
        if (
            data.get('steps_executed')
            != criterion['verification']['steps']
        ):
            failures.append(
                f'{cid} manual steps do not match the contract'
            )
        for item in data.get('artifacts', []):
            rel = item.get('path') if isinstance(item, dict) else str(item)
            expected = item.get('sha256') if isinstance(item, dict) else None
            artifact = safe_task_path(task, str(rel))
            if artifact is None or not artifact.exists():
                failures.append(
                    f'{cid} manual artifact is missing: {rel}'
                )
            elif not expected or sha256_file(artifact) != expected:
                failures.append(
                    f'{cid} manual artifact changed after receipt: {rel}'
                )

    visual_ids = {
        c['id']
        for c in contract.get('criteria', [])
        if c.get('verification', {}).get('type') == 'visual'
        and c['id'] not in excepted_ids
    }
    visual_path = task / 'evidence/visual/review.json'
    expected_hashes = []
    visual = None
    if visual_ids:
        if level == 'quick':
            failures.append(
                'quick verification cannot contain active visual criteria'
            )
        for criterion in contract['criteria']:
            if criterion['id'] not in visual_ids:
                continue
            for state in criterion['verification']['required_states']:
                for key in ('reference', 'actual'):
                    path = task / state[key]
                    if not path.exists() or path.stat().st_size < 32:
                        failures.append(
                            f"{criterion['id']}/{state['name']}: "
                            f"{key} image is missing or empty"
                        )
                        continue
                    dimensions = image_dimensions(path)
                    if dimensions is None:
                        failures.append(
                            f"{criterion['id']}/{state['name']}: "
                            f"{key} is not a valid PNG/JPEG image"
                        )
                    if key == 'actual' and dimensions is not None:
                        try:
                            expected = tuple(
                                int(value)
                                for value in state['viewport']
                                .lower()
                                .split('x', 1)
                            )
                        except Exception:
                            expected = None
                        if expected and dimensions != expected:
                            failures.append(
                                f"{criterion['id']}/{state['name']}: "
                                f"actual image size "
                                f"{dimensions[0]}x{dimensions[1]} "
                                f"does not match viewport "
                                f"{state['viewport']}"
                            )

                actual = task / state['actual']
                reference = task / state['reference']
                expected_hashes.append({
                    'criterion_id': criterion['id'],
                    'state': state['name'],
                    'actual': state['actual'],
                    'actual_sha256': (
                        sha256_file(actual)
                        if actual.exists()
                        else None
                    ),
                    'reference': state['reference'],
                    'reference_sha256': (
                        sha256_file(reference)
                        if reference.exists()
                        else None
                    ),
                })

        if not visual_path.exists():
            failures.append(
                'visual review receipt is missing'
            )
        else:
            visual = read_json(visual_path)
            if not valid_receipt(visual):
                failures.append(
                    'visual review receipt hash is invalid'
                )
            if visual.get('verdict') != 'VISUAL_APPROVED':
                failures.append(
                    f"visual verdict is "
                    f"{visual.get('verdict')!r}, "
                    f"not VISUAL_APPROVED"
                )
            if visual.get('reviewer_role') != 'Visual Reviewer':
                failures.append(
                    'visual receipt has the wrong reviewer role'
                )
            if is_v2_route:
                visual_route = route.get('role_routes', {}).get(
                    'visual_review', {}
                )
                if route.get('execution_mode') == 'current-chat-only':
                    if (
                        visual.get('execution_mode') != 'current-chat-only'
                        or visual.get('role_id') != 'visual_review'
                        or visual.get('independence') != 'single-session'
                        or visual.get('executor') != 'root-session'
                        or visual.get('agent_name') is not None
                        or visual.get('selected_execution_slot') is not None
                        or visual.get('thread_id') is not None
                    ):
                        failures.append(
                            'visual current-chat-only provenance is invalid'
                        )
                else:
                    expected_visual = visual_route.get('execution_slot')
                    visual_agent = (
                        ROOT / '.codex' / 'agents' / 'generated'
                        / f'{expected_visual}.toml'
                    )
                    visual_model = tomllib.loads(
                        visual_agent.read_text(encoding='utf-8')
                    ).get('model')
                    if (
                        visual.get('execution_mode') != 'agent-routing'
                        or visual.get('role_id') != 'visual_review'
                        or visual.get('independence') != 'separate-thread'
                        or visual.get('agent_name') != expected_visual
                        or visual.get('selected_execution_slot')
                        != expected_visual
                        or visual.get('agent_config_sha256')
                        != sha256_file(visual_agent)
                        or visual.get('requested_model_id') != visual_model
                        or visual.get('actual_model_observed')
                        not in {None, visual_model}
                    ):
                        failures.append(
                            'visual agent/model provenance is invalid'
                        )
                    visual_thread = visual.get('thread_id')
                    if (
                        not isinstance(visual_thread, str)
                        or not THREAD_RE.fullmatch(visual_thread)
                    ):
                        failures.append(
                            'visual review thread ID is malformed'
                        )
                    else:
                        validate_event_provenance(
                            visual,
                            task=task,
                            label='visual review',
                            expected_events=[(
                                visual_thread,
                                str(expected_visual),
                                'completed',
                            )],
                            failures=failures,
                        )
            else:
                visual_agent = ROOT / '.codex/agents/visual_reviewer.toml'
                visual_model = tomllib.loads(
                    visual_agent.read_text(encoding='utf-8')
                ).get('model')
                if (
                    visual.get('agent_name') != 'visual_reviewer'
                    or visual.get('agent_config_sha256')
                    != sha256_file(visual_agent)
                    or visual.get('requested_model_id') != visual_model
                    or visual.get('actual_model_observed')
                    not in {None, visual_model}
                ):
                    failures.append('visual agent/model provenance is invalid')
                visual_thread = visual.get('thread_id')
                if (
                    not isinstance(visual_thread, str)
                    or not THREAD_RE.fullmatch(visual_thread)
                ):
                    failures.append('visual review thread ID is malformed')
                else:
                    validate_event_provenance(
                        visual,
                        task=task,
                        label='visual review',
                        expected_events=[(
                            visual_thread,
                            'visual_reviewer',
                            'completed',
                        )],
                        failures=failures,
                    )
            if visual.get('verification_level') != level:
                failures.append(
                    'visual review used another verification level'
                )
            if (
                visual.get('contract_sha256') != c_hash
                or visual.get('source_fingerprint')
                != source.get('fingerprint')
            ):
                failures.append(
                    'visual review is stale or belongs to another '
                    'source state'
                )
            if visual.get('image_hashes') != expected_hashes:
                failures.append(
                    'visual image hashes do not match current files'
                )

    expected_top = expected_review_verdict(exceptions)
    require_review = bool(
        policy.get(
            'require_independent_review',
            level != 'quick',
        )
    )
    require_adversarial = bool(
        policy.get(
            'require_adversarial_review',
            level == 'full',
        )
    )

    review = None
    adversarial = None
    if require_review:
        review = validate_review(
            task=task,
            path=task / 'evidence/review/review.json',
            label='technical review',
            expected_role='Reviewer',
            expected_top=expected_top,
            contract=contract,
            exceptions=exceptions,
            source=source,
            contract_sha256=c_hash,
            check=check,
            verification_level=level,
            route=route,
            failures=failures,
        )

    if require_adversarial:
        adversarial = validate_review(
            task=task,
            path=task / 'evidence/review/adversarial.json',
            label='adversarial review',
            expected_role='Adversarial Reviewer',
            expected_top=expected_top,
            contract=contract,
            exceptions=exceptions,
            source=source,
            contract_sha256=c_hash,
            check=check,
            verification_level=level,
            route=route,
            failures=failures,
        )

    role_threads = []
    for runtime_receipt in (implementer_runtime, planner_runtime):
        if runtime_receipt:
            role_threads.extend(
                item.get('receiver_thread_id')
                for item in runtime_receipt.get('attempts', [])
                if isinstance(item, dict) and item.get('status') == 'completed'
            )
    role_threads.extend(
        item.get('thread_id')
        for item in (review, adversarial, visual)
        if item is not None
    )
    if route.get('execution_mode') == 'current-chat-only':
        if any(thread is not None for thread in role_threads):
            failures.append(
                'current-chat-only must not claim independent role threads'
            )
    elif (
        any(not thread for thread in role_threads)
        or len(role_threads) != len(set(role_threads))
    ):
        failures.append(
            'required implementation and review role thread IDs '
            'must be non-empty and mutually independent'
        )

    result_manifest = None
    if not failures:
        try:
            result_manifest = task_result_manifest(
                task, contract, c_hash, source.get('fingerprint')
            )
        except (LifecycleError, OSError, ValueError, KeyError) as exc:
            failures.append(f'task result manifest failed: {exc}')

    status = (
        'FAILED'
        if failures
        else final_status(exceptions)
    )
    phase_map = {
        'PASSED': 'passed',
        'PASSED_WITH_DEBT': 'passed_with_debt',
        'ACCEPTED_WITH_WAIVER': 'accepted_with_waiver',
        'FAILED': 'failed',
    }
    verdict = {
        'schema_version': 7 if is_v2_route else 6,
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'task_id': contract.get('task_id', task.name),
        'task_incarnation_id': contract.get('task_incarnation_id'),
        'session_id': contract.get('session_id'),
        'session_generation': contract.get('session_generation'),
        'execution_profile': contract.get('execution_profile'),
        'execution_mode': route.get('execution_mode', 'legacy'),
        'effective_profile_hash': (
            (route.get('effective_profile') or {}).get('profile_hash')
        ),
        'verification_level_requested': contract.get(
            'verification_level',
            'auto',
        ),
        'verification_level': level,
        'review_policy': {
            'independent_review_required': (
                require_review
                and route.get('execution_mode') != 'current-chat-only'
            ),
            'single_session_review_required': (
                require_review
                and route.get('execution_mode') == 'current-chat-only'
            ),
            'adversarial_review_required': require_adversarial,
            'independence': (
                'single-session'
                if route.get('execution_mode') == 'current-chat-only'
                else 'separate-thread'
            ),
        },
        'contract_sha256': c_hash,
        'brief_sha256': b_hash,
        'routing_sha256': (
            sha256_file(task / 'routing.json')
            if (task / 'routing.json').is_file()
            else None
        ),
        'plan_lock_sha256': (
            sha256_file(task / 'plan-lock.json')
            if (task / 'plan-lock.json').is_file()
            else None
        ),
        'source_fingerprint': source.get('fingerprint'),
        'verdict': status,
        'failures': failures,
        'quality_exceptions': {
            cid: {
                'action': data['action'],
                'reason': data['reason'],
                'followup_task': data.get('followup_task'),
                'receipt_hash': data['receipt_hash'],
            }
            for cid, data in sorted(exceptions.items())
        },
        'visual_evidence': expected_hashes,
        'evidence_dependencies': evidence_manifest(task),
        'implementer_runtime_receipt_hash': (
            implementer_runtime.get('receipt_hash')
            if implementer_runtime
            else None
        ),
        'planner_runtime_receipt_hash': (
            planner_runtime.get('receipt_hash')
            if planner_runtime
            else None
        ),
        'technical_review_receipt_hash': (
            review.get('receipt_hash')
            if review
            else None
        ),
        'machine_check_receipt_hash': (
            check.get('receipt_hash') if check else None
        ),
        'adversarial_review_receipt_hash': (
            adversarial.get('receipt_hash')
            if adversarial
            else None
        ),
    }
    verdict['receipt_hash'] = receipt_hash(verdict)
    write_json(task / 'final-verdict.json', verdict)
    if result_manifest is not None and status != 'FAILED':
        write_json(
            task / 'evidence/machine/task-result-manifest.json',
            result_manifest,
        )
    update_state(
        task,
        phase_map[status],
        verification_level=level,
        last_error=(
            '; '.join(failures[:5])
            if failures
            else None
        ),
        final_verdict=status,
    )
    print(
        f'{status}: {len(failures)} failure(s), '
        f'verification_level={level}'
    )
    return 0 if status != 'FAILED' else 1


if __name__ == '__main__':
    raise SystemExit(main())
