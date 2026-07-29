from __future__ import annotations

import argparse
import re
import sys
import tomllib
from datetime import datetime, timezone
from pathlib import Path

from agentlib import (
    ROOT, contract_hash, ensure_exact_verdict, load_config,
    load_quality_exceptions, read_json, receipt_hash, redact_value,
    resolve_active_task, safe_project_path, sha256_file,
    runtime_receiver_events, update_state, workspace_fingerprint, write_json,
)


LEVEL_ORDER = {'none': -1, 'quick': 0, 'standard': 1, 'full': 2}
AGENT_BY_KIND = {
    'technical': 'technical_reviewer',
    'adversarial': 'adversarial_reviewer',
    'visual': 'visual_reviewer',
}
ROLE_BY_KIND = {
    'technical': 'technical_review',
    'adversarial': 'adversarial_review',
    'visual': 'visual_review',
}


def agent_provenance(
    kind: str,
    label: str,
    thread_id: str | None,
    event_log: Path | None,
    task: Path,
    route: dict,
) -> dict:
    role_id = ROLE_BY_KIND[kind]
    mode = route.get('execution_mode')
    is_v2 = int(route.get('schema_version', 0)) >= 7
    if is_v2 and mode == 'current-chat-only':
        if thread_id is not None or event_log is not None:
            raise ValueError(
                'current-chat-only review must not claim a child thread'
            )
        if label != 'not-recorded':
            raise ValueError(
                'current-chat-only actual model requires runtime metadata, '
                'not a manual label'
            )
        return {
            'execution_mode': mode,
            'executor': 'root-session',
            'role_id': role_id,
            'independence': 'single-session',
            'agent_name': None,
            'selected_execution_slot': None,
            'agent_config': None,
            'agent_config_sha256': None,
            'requested_model_id': None,
            'configured_model': None,
            'configured_reasoning': None,
            'actual_model_observed': None,
            'thread_id': None,
            'runtime_event_log': None,
            'runtime_event_log_sha256': None,
            'runtime_provenance_level': 'single-session',
            'runtime_identity_cryptographically_authenticated': False,
        }
    if is_v2:
        role_route = route.get('role_routes', {}).get(role_id, {})
        name = role_route.get('execution_slot')
        config_path = (
            ROOT / '.codex' / 'agents' / 'generated' / f'{name}.toml'
        )
    else:
        name = AGENT_BY_KIND[kind]
        config_path = ROOT / '.codex/agents' / f'{name}.toml'
    config = tomllib.loads(config_path.read_text(encoding='utf-8'))
    requested = str(config.get('model'))
    observed = None if label == 'not-recorded' else label
    if not thread_id or not re.fullmatch(
        r'[A-Za-z0-9][A-Za-z0-9._:-]{7,}', thread_id
    ):
        raise ValueError('a valid runtime receiver thread ID is required')
    if observed is not None and observed != requested:
        raise ValueError(
            f'observed model {observed!r} does not match '
            f'agent config {requested!r}'
        )
    if event_log is None:
        raise ValueError('agent-routing review requires a raw event log')
    event_log = safe_project_path(event_log)
    try:
        event_log.relative_to((task / 'evidence/runtime').resolve())
    except ValueError as exc:
        raise ValueError(
            'raw event log must be under TASK/evidence/runtime'
        ) from exc
    if not event_log.is_file() or not any(
        event.get('receiver_thread_id') == thread_id
        and event.get('agent_name') == name
        and event.get('status') == 'completed'
        for event in runtime_receiver_events(event_log)
    ):
        raise ValueError(
            'review receiver/agent/completion binding is absent from raw events'
        )
    return {
        'execution_mode': mode or 'agent-routing',
        'executor': 'custom-agent',
        'role_id': role_id,
        'independence': 'separate-thread',
        'agent_name': name,
        'selected_execution_slot': name if is_v2 else None,
        'agent_config': config_path.relative_to(ROOT).as_posix(),
        'agent_config_sha256': sha256_file(config_path),
        'requested_model_id': requested,
        'configured_model': (
            role_route.get('model') if is_v2 else requested
        ),
        'configured_reasoning': (
            role_route.get('reasoning')
            if is_v2 else config.get('model_reasoning_effort')
        ),
        'actual_model_observed': observed,
        'thread_id': thread_id,
        'runtime_event_log': event_log.relative_to(ROOT).as_posix(),
        'runtime_event_log_sha256': sha256_file(event_log),
        'runtime_provenance_level': 'root-captured-structural',
        'runtime_identity_cryptographically_authenticated': False,
    }


def valid_receipt(data: dict) -> bool:
    return data.get('receipt_hash') == receipt_hash(data)


def expected_technical_verdict(exceptions: dict[str, dict]) -> str:
    if any(x.get('action') == 'waive' for x in exceptions.values()):
        return 'ACCEPTED_WITH_WAIVER'
    if any(x.get('action') == 'defer' for x in exceptions.values()):
        return 'APPROVED_WITH_DEBT'
    return 'APPROVED'


def resolved_level(task: Path, contract: dict) -> str:
    routing = task / 'routing.json'
    if routing.exists():
        level = read_json(routing).get('verification_level')
        if level in LEVEL_ORDER:
            return level
    level = contract.get('verification_level')
    return level if level in LEVEL_ORDER else 'standard'


def active_project_checks(level: str) -> list[dict]:
    checks = []
    for check in load_config().get('checks', []):
        if not str(check.get('command', '')).strip():
            continue
        minimum = check.get('minimum_level', 'standard')
        if minimum not in LEVEL_ORDER:
            minimum = 'standard'
        if LEVEL_ORDER[minimum] <= LEVEL_ORDER[level]:
            checks.append(check)
    return checks


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--task', required=True, type=Path)
    parser.add_argument(
        '--kind',
        required=True,
        choices=('technical', 'adversarial', 'visual'),
    )
    parser.add_argument('--input', required=True, type=Path)
    parser.add_argument('--model-label', default='not-recorded')
    parser.add_argument('--thread-id')
    parser.add_argument('--event-log', type=Path)
    args = parser.parse_args()

    task = resolve_active_task(args.task)
    route = (
        read_json(task / 'routing.json')
        if (task / 'routing.json').is_file() else {}
    )
    try:
        provenance = agent_provenance(
            args.kind,
            args.model_label,
            args.thread_id,
            args.event_log,
            task,
            route,
        )
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2

    data = redact_value(read_json(safe_project_path(args.input)))
    source = workspace_fingerprint(ROOT)
    contract = read_json(task / 'contract.json')
    c_hash = contract_hash(task)
    level = resolved_level(task, contract)
    exceptions, exception_errors = load_quality_exceptions(task, contract)
    if exception_errors:
        for error in exception_errors:
            print(error, file=sys.stderr)
        return 1

    allowed = {c['id'] for c in contract['criteria']}

    if args.kind in {'technical', 'adversarial'}:
        ensure_exact_verdict(
            data.get('verdict'),
            {
                'APPROVED',
                'APPROVED_WITH_DEBT',
                'ACCEPTED_WITH_WAIVER',
                'CHANGES_REQUIRED',
                'BLOCKED',
            },
        )

        check_path = task / 'evidence/machine/check-receipt.json'
        machine_required = any(
            c['verification']['type'] in {'automated', 'integration'}
            and c['id'] not in exceptions
            for c in contract['criteria']
        )
        project_required = any(
            x.get('required', True) for x in active_project_checks(level)
        )
        check = None
        if check_path.exists():
            check = read_json(check_path)
            if (
                not valid_receipt(check)
                or check.get('contract_sha256') != c_hash
                or check.get('source', {}).get('fingerprint') != source['fingerprint']
                or check.get('verification_level') != level
            ):
                print(
                    'Machine receipt is invalid, stale or belongs to another '
                    'verification level.',
                    file=sys.stderr,
                )
                return 1
        elif machine_required or project_required:
            print('Machine receipt is missing.', file=sys.stderr)
            return 1

        criteria = data.get('criteria', [])
        if not isinstance(criteria, list):
            print('Review criteria must be an array.', file=sys.stderr)
            return 1
        supplied = [
            x.get('criterion_id') for x in criteria if isinstance(x, dict)
        ]
        if (
            len(supplied) != len(criteria)
            or len(supplied) != len(set(supplied))
            or set(supplied) != allowed
        ):
            print(
                'Review must contain every criterion exactly once.',
                file=sys.stderr,
            )
            return 1

        allowed_criterion_verdicts = {
            'approved',
            'changes_required',
            'blocked',
            'deferred',
            'waived',
        }
        for item in criteria:
            cid = item.get('criterion_id')
            verdict = item.get('verdict')
            if verdict not in allowed_criterion_verdicts:
                print(
                    f'Invalid criterion verdict for {cid}',
                    file=sys.stderr,
                )
                return 1
            exception = exceptions.get(cid)
            if exception:
                expected = (
                    'deferred'
                    if exception['action'] == 'defer'
                    else 'waived'
                )
                if verdict != expected:
                    print(
                        f'{cid} must be marked {expected} because a valid '
                        f'exception exists.',
                        file=sys.stderr,
                    )
                    return 1
            elif verdict in {'deferred', 'waived'}:
                print(
                    f'{cid} cannot be marked {verdict} without a valid '
                    f'user exception.',
                    file=sys.stderr,
                )
                return 1

        if data['verdict'] in {
            'APPROVED',
            'APPROVED_WITH_DEBT',
            'ACCEPTED_WITH_WAIVER',
        }:
            if any(
                x.get('verdict') not in {'approved', 'deferred', 'waived'}
                for x in criteria
            ):
                print(
                    'A positive top-level verdict requires every criterion '
                    'resolved.',
                    file=sys.stderr,
                )
                return 1
            expected_top = expected_technical_verdict(exceptions)
            if data['verdict'] != expected_top:
                print(
                    f'Top-level verdict must be {expected_top} for the '
                    f'current exceptions.',
                    file=sys.stderr,
                )
                return 1

        is_adversarial = args.kind == 'adversarial'
        data.update({
            'schema_version': 7 if route.get('schema_version') == 7 else 6,
            'kind': args.kind,
            'reviewer_role': (
                'Adversarial Reviewer'
                if is_adversarial
                else 'Reviewer'
            ),
            'review_model_policy': (
                f"{provenance.get('configured_model') or provenance.get('requested_model_id')} / "
                f"{provenance.get('configured_reasoning') or 'runtime'}"
            ),
            'review_model_observed': provenance['actual_model_observed'],
            **provenance,
            'cross_model_independence_claimed': False,
            'generated_at': datetime.now(timezone.utc).isoformat(),
            'task_id': contract['task_id'],
            'contract_sha256': c_hash,
            'source_fingerprint': source['fingerprint'],
            'verification_level': level,
            'check_receipt_hash': (
                check.get('receipt_hash') if check else None
            ),
            'quality_exception_receipts': {
                cid: exc['receipt_hash']
                for cid, exc in sorted(exceptions.items())
            },
        })
        out = (
            task / 'evidence/review/adversarial.json'
            if is_adversarial
            else task / 'evidence/review/review.json'
        )
        phase = (
            'adversarial_reviewed'
            if is_adversarial
            else 'technical_reviewed'
        )

    else:
        ensure_exact_verdict(
            data.get('verdict'),
            {
                'VISUAL_APPROVED',
                'VISUAL_CHANGES_REQUIRED',
                'VISUAL_BLOCKED',
            },
        )
        expected_states = []
        image_hashes = []
        for criterion in contract['criteria']:
            if criterion['verification']['type'] != 'visual':
                continue
            if criterion['id'] in exceptions:
                continue
            for state in criterion['verification']['required_states']:
                expected_states.append(
                    (criterion['id'], state['name'])
                )
                actual = task / state['actual']
                reference = task / state['reference']
                image_hashes.append({
                    'criterion_id': criterion['id'],
                    'state': state['name'],
                    'actual': state['actual'],
                    'actual_sha256': (
                        sha256_file(actual) if actual.exists() else None
                    ),
                    'reference': state['reference'],
                    'reference_sha256': (
                        sha256_file(reference)
                        if reference.exists()
                        else None
                    ),
                })

        if not expected_states:
            print(
                'No active visual states require review.',
                file=sys.stderr,
            )
            return 1

        states = data.get('states', [])
        supplied = [
            (x.get('criterion_id'), x.get('state'))
            for x in states if isinstance(x, dict)
        ] if isinstance(states, list) else []
        if (
            len(supplied) != len(states)
            or len(supplied) != len(set(supplied))
            or set(supplied) != set(expected_states)
        ):
            print(
                'Visual review must contain every active required state '
                'exactly once.',
                file=sys.stderr,
            )
            return 1

        for item in states:
            if item.get('verdict') not in {
                'approved',
                'changes_required',
                'blocked',
            }:
                print(
                    f"Invalid visual state verdict for "
                    f"{item.get('criterion_id')}/{item.get('state')}",
                    file=sys.stderr,
                )
                return 1

        categories = {
            'requirement_match',
            'composition',
            'geometry',
            'readability',
            'interaction_states',
            'consistency',
            'responsive_behavior',
        }
        scores = data.get('scores', {})
        if (
            set(scores) != categories
            or any(
                not isinstance(value, (int, float))
                or value < 0
                or value > 5
                for value in scores.values()
            )
        ):
            print(
                'Visual review requires every rubric score from 0 to 5.',
                file=sys.stderr,
            )
            return 1

        if data['verdict'] == 'VISUAL_APPROVED' and (
            any(x.get('verdict') != 'approved' for x in states)
            or any(value < 3 for value in scores.values())
        ):
            print(
                'VISUAL_APPROVED requires every state approved and every '
                'score at least 3.',
                file=sys.stderr,
            )
            return 1

        data.update({
            'schema_version': 7 if route.get('schema_version') == 7 else 6,
            'kind': 'visual',
            'reviewer_role': 'Visual Reviewer',
            'review_model_policy': (
                f"{provenance.get('configured_model') or provenance.get('requested_model_id')} / "
                f"{provenance.get('configured_reasoning') or 'runtime'}"
            ),
            'review_model_observed': provenance['actual_model_observed'],
            **provenance,
            'cross_model_independence_claimed': False,
            'generated_at': datetime.now(timezone.utc).isoformat(),
            'task_id': contract['task_id'],
            'contract_sha256': c_hash,
            'source_fingerprint': source['fingerprint'],
            'verification_level': level,
            'image_hashes': image_hashes,
        })
        out = task / 'evidence/visual/review.json'
        phase = 'visual_reviewed'

    data['receipt_hash'] = receipt_hash(data)
    write_json(out, data)
    update_state(
        task,
        phase,
        verification_level=level,
        last_error=None,
    )
    print(out)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
