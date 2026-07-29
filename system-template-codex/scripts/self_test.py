from __future__ import annotations

import json
import hashlib
import shutil
import subprocess
import sys
from pathlib import Path

from agentlib import ROOT, project_tempdir


def run(project: Path, script: str, *args: object) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, '-B', str(project / 'scripts' / script), *map(str, args)],
        cwd=project,
        capture_output=True,
        text=True,
        timeout=90,
    )


def write_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def write_event_log(
    path: Path,
    *events: tuple[str, str, str],
) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        ''.join(
            json.dumps({
                'type': 'collab_tool_call',
                'receiver_thread_id': receiver_id,
                'agent_name': agent_name,
                'status': status,
            }) + '\n'
            for receiver_id, agent_name, status in events
        ),
        encoding='utf-8',
    )


def create_task(
    project: Path,
    task_id: str,
    *,
    critical: bool = False,
    full_sol: bool = False,
) -> Path:
    task = project / 'docs/tasks/active' / task_id
    shutil.copytree(project / 'docs/templates/TASK', task)
    for rel in (
        'context', 'evidence/reference', 'evidence/actual',
        'evidence/machine/logs', 'evidence/visual', 'evidence/review',
        'evidence/manual', 'evidence/exceptions',
    ):
        (task / rel).mkdir(parents=True, exist_ok=True)
    (task / 'brief.md').write_text(
        f"""# {task_id} — Isolated self-test

## User outcome
The deterministic control plane proves a complete Quick workflow.

## Request
Execute one harmless local check and produce a fresh final verdict.

## Chosen approach
Use a locked automated criterion in an isolated project copy.

## Alternatives considered
Live-project mutation is forbidden.

## Assumptions
Python is available.

## Current behavior
No evidence exists.

## Expected behavior
Checks and final verification pass.

## Included scope
Temporary test metadata only.

## Excluded scope
Product changes and network access.

## Affected systems
Agent control-plane tests.

## Visual references
None.

## Constraints and risks
The source workspace must remain unchanged.
""",
        encoding='utf-8',
    )
    write_json(task / 'contract.json', {
        'schema_version': 5,
        'task_id': task_id,
        'title': 'Isolated deterministic self-test',
        'execution_profile': 'full-sol' if full_sol else 'smart',
        'task_type': 'general',
        'model_execution_override': None,
        'verification_level': 'full' if full_sol else 'quick',
        'reference_updates_authorized': False,
        'control_plane_upgrade': False,
        'criteria': [{
            'id': 'AC-01',
            'requirement': 'A harmless command prints the expected value',
            'criticality': 'critical' if critical else 'normal',
            'waivable': False if critical else True,
            'verification': {
                'type': 'automated',
                'command': 'python -B scripts/system_audit.py',
                'expected': 'Native structural audit exits with zero',
            },
        }],
        'risk': {
            'architecture_change': False,
            'data_migration': False,
            'security_sensitive': False,
            'critical_visual': False,
            'unclear_requirements': False,
            'existing_tests': True,
            'irreversible': False,
            'cross_module_count': 1,
        },
    })
    write_json(task / 'state.json', {'schema_version': 3, 'phase': 'planned'})
    return task


def refresh_receipt_hash(value: dict) -> None:
    value.pop('receipt_hash', None)
    payload = json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(',', ':'),
    ).encode('utf-8')
    value['receipt_hash'] = hashlib.sha256(payload).hexdigest()


def main() -> int:
    rows: list[tuple[str, bool]] = []
    with project_tempdir('base-self-test-') as temp_name:
        project = Path(temp_name) / 'project'
        shutil.copytree(
            ROOT,
            project,
            ignore=shutil.ignore_patterns(
                'migration-backups', 'source-evidence', 'test-runs',
                '__pycache__', '*.pyc', '*.pyo', '.git',
                '.runtime-test-runs',
            ),
        )
        fixture_smoke_log = project / 'docs/model-routing/fixture-child.jsonl'
        write_event_log(
            fixture_smoke_log,
            ('fixture-child-receiver-001', 'system_analyst', 'completed'),
        )
        fixture_compatibility = {
            'schema_version': 1,
            'test_fixture': True,
            'overall': 'PASSED',
            'custom_agent_child_smoke': {
                'result': 'PASSED',
                'receiver_thread_ids': ['fixture-child-receiver-001'],
                'child_completion_observed': True,
                'root_text_accepted_as_evidence': False,
                'requested_agent': 'system_analyst',
                'raw_event_log': fixture_smoke_log.relative_to(project).as_posix(),
                'raw_event_log_sha256': hashlib.sha256(
                    fixture_smoke_log.read_bytes()
                ).hexdigest(),
                'runtime_provenance_level': 'root-captured-structural',
                'runtime_identity_cryptographically_authenticated': False,
            },
        }
        refresh_receipt_hash(fixture_compatibility)
        write_json(
            project / 'docs/model-routing/codex-cli-compatibility.json',
            fixture_compatibility,
        )
        task = create_task(project, 'TASK-901')
        rows.append(('plan_gate', run(project, 'task_gate.py', task, '--phase', 'plan').returncode == 0))
        rows.append(('route_and_lock', run(project, 'lock_task.py', task).returncode == 0))
        rows.append(('locked_gate', run(project, 'task_gate.py', task, '--phase', 'locked').returncode == 0))
        runtime_input = task / 'runtime-implementer.json'
        quick_events = task / 'evidence/runtime/raw-events.jsonl'
        write_event_log(
            quick_events,
            ('test-quick-terra-failed-001', 'workspace_terra_medium', 'failed'),
            ('test-quick-sol-complete-001', 'workspace_sol_medium', 'completed'),
            ('test-forged-sol-direct-001', 'workspace_sol_medium', 'completed'),
        )
        write_json(runtime_input, {
            'event_source': 'codex-collaboration-event',
            'raw_event_log': quick_events.relative_to(project).as_posix(),
            'attempts': [
                {
                    'agent_name': 'workspace_terra_medium',
                    'execution_slot': 'workspace_terra_medium',
                    'receiver_thread_id': 'test-quick-terra-failed-001',
                    'status': 'failed',
                    'failure_reason': 'injected receiver failure',
                    'escalation': {
                        'reason_code': 'CONTEXT_INSUFFICIENT',
                        'facts': ['injected missing context'],
                        'affected_criteria': ['AC-01'],
                        'safe_continuation_state': {'writes_completed': False},
                    },
                    'actual_model_observed': None,
                },
                {
                    'agent_name': 'workspace_sol_medium',
                    'execution_slot': 'workspace_sol_medium',
                    'receiver_thread_id': 'test-quick-sol-complete-001',
                    'status': 'completed',
                    'actual_model_observed': None,
                },
            ],
        })
        runtime = run(
            project, 'record_agent_run.py', '--task', task,
            '--role', 'implementer', '--input', runtime_input,
        )
        rows.append((
            'runtime_terra_failure_falls_back_to_sol',
            runtime.returncode == 0,
        ))
        rows.append(('machine_checks', run(project, 'run_checks.py', '--task', task).returncode == 0))
        final = run(project, 'final_verify.py', task)
        verdict = json.loads((task / 'final-verdict.json').read_text(encoding='utf-8'))
        rows.append(('quick_final_verdict', final.returncode == 0 and verdict.get('verdict') == 'PASSED'))

        compatibility_path = (
            project / 'docs/model-routing/codex-cli-compatibility.json'
        )

        def compatibility_rejected(
            smoke_updates: dict,
            events: tuple[tuple[str, str, str], ...] | None = None,
        ) -> bool:
            candidate = json.loads(json.dumps(fixture_compatibility))
            candidate['custom_agent_child_smoke'].update(smoke_updates)
            if events is not None:
                write_event_log(fixture_smoke_log, *events)
                candidate['custom_agent_child_smoke'][
                    'raw_event_log_sha256'
                ] = hashlib.sha256(fixture_smoke_log.read_bytes()).hexdigest()
            refresh_receipt_hash(candidate)
            write_json(compatibility_path, candidate)
            result = run(project, 'final_verify.py', task)
            recorded = json.loads(
                (task / 'final-verdict.json').read_text(encoding='utf-8')
            )
            write_event_log(
                fixture_smoke_log,
                ('fixture-child-receiver-001', 'system_analyst', 'completed'),
            )
            write_json(compatibility_path, fixture_compatibility)
            return (
                result.returncode != 0
                and 'custom-agent child runtime smoke is not independently verified'
                in recorded.get('failures', [])
            )

        rows.append((
            'compatibility_blank_receiver_rejected',
            compatibility_rejected(
                {'receiver_thread_ids': [''], 'requested_agent': ''},
                (('', '', 'completed'),),
            ),
        ))
        rows.append((
            'compatibility_duplicate_receivers_rejected',
            compatibility_rejected({
                'receiver_thread_ids': [
                    'fixture-child-receiver-001',
                    'fixture-child-receiver-001',
                ],
            }),
        ))
        rows.append((
            'compatibility_unknown_agent_rejected',
            compatibility_rejected(
                {'requested_agent': 'unknown_agent'},
                (('fixture-child-receiver-001', 'unknown_agent', 'completed'),),
            ),
        ))
        rows.append((
            'compatibility_wrong_status_rejected',
            compatibility_rejected(
                {},
                (('fixture-child-receiver-001', 'system_analyst', 'failed'),),
            ),
        ))
        rows.append((
            'compatibility_wrong_raw_hash_rejected',
            compatibility_rejected({
                'raw_event_log_sha256': '0' * 64,
            }),
        ))
        rows.append((
            'compatibility_unverified_rejected',
            compatibility_rejected({
                'result': 'UNVERIFIED',
                'receiver_thread_ids': [],
                'child_completion_observed': False,
            }),
        ))

        quick_runtime_path = (
            task / 'evidence/runtime/mechanical_implementation.json'
        )
        original_quick_runtime = json.loads(
            quick_runtime_path.read_text(encoding='utf-8')
        )
        forged_chain = json.loads(json.dumps(original_quick_runtime))
        sol_config = (
            project / '.codex/agents/generated/workspace_sol_medium.toml'
        )
        forged_chain['attempts'] = [{
            'agent_name': 'workspace_sol_medium',
            'execution_slot': 'workspace_sol_medium',
            'receiver_thread_id': 'test-forged-sol-direct-001',
            'status': 'completed',
            'failure_reason': None,
            'agent_config_sha256': hashlib.sha256(
                sol_config.read_bytes()
            ).hexdigest(),
            'requested_model_id': 'gpt-5.6-sol',
            'actual_model_observed': None,
        }]
        forged_chain['selected_agent'] = 'workspace_sol_medium'
        forged_chain['selected_execution_slot'] = 'workspace_sol_medium'
        forged_chain['resolved_model_id'] = 'gpt-5.6-sol'
        forged_chain['actual_model_observed'] = None
        refresh_receipt_hash(forged_chain)
        write_json(quick_runtime_path, forged_chain)
        rows.append((
            'forged_direct_sol_chain_rejected',
            run(project, 'final_verify.py', task).returncode != 0,
        ))

        duplicate_threads = json.loads(json.dumps(original_quick_runtime))
        duplicate_threads['attempts'][1]['receiver_thread_id'] = (
            duplicate_threads['attempts'][0]['receiver_thread_id']
        )
        refresh_receipt_hash(duplicate_threads)
        write_json(quick_runtime_path, duplicate_threads)
        rows.append((
            'forged_duplicate_runtime_threads_rejected',
            run(project, 'final_verify.py', task).returncode != 0,
        ))
        write_json(quick_runtime_path, original_quick_runtime)

        stdout_log = task / 'evidence/machine/logs/criterion-AC-01.stdout.log'
        stdout_log.write_text('tampered\n', encoding='utf-8')
        stale_report = run(project, 'task_report.py', '--task', task)
        stale_data = json.loads(stale_report.stdout)
        rows.append((
            'status_marks_tampered_evidence_stale',
            stale_data.get('final', {}).get('verdict') == 'HISTORICAL_STALE',
        ))
        rows.append(('tampered_log_rejected', run(project, 'final_verify.py', task).returncode != 0))

        route = json.loads((task / 'routing.json').read_text(encoding='utf-8'))
        route['verification_level'] = 'full'
        write_json(task / 'routing.json', route)
        rows.append(('tampered_route_rejected', run(project, 'task_gate.py', task, '--phase', 'locked').returncode != 0))

        critical_task = create_task(project, 'TASK-902', critical=True)
        run(project, 'lock_task.py', critical_task)
        waiver = run(
            project, 'record_quality_exception.py', '--task', critical_task,
            '--action', 'waive', '--criterion', 'AC-01', '--reason', 'test',
        )
        rows.append(('critical_waiver_rejected', waiver.returncode == 3))
        defer = run(
            project, 'record_quality_exception.py', '--task', critical_task,
            '--action', 'defer', '--criterion', 'AC-01', '--reason', 'test',
            '--followup-task', 'TASK-999',
        )
        rows.append(('critical_defer_rejected', defer.returncode == 3))

        standard_task = create_task(project, 'TASK-904')
        standard_contract = json.loads(
            (standard_task / 'contract.json').read_text(encoding='utf-8')
        )
        standard_contract['verification_level'] = 'standard'
        write_json(standard_task / 'contract.json', standard_contract)
        standard_lock = run(project, 'lock_task.py', standard_task)
        standard_events = standard_task / 'evidence/runtime/raw-events.jsonl'
        write_event_log(
            standard_events,
            ('test-standard-implementer-001', 'workspace_terra_medium', 'completed'),
            ('test-standard-technical-001', 'readonly_sol_high', 'completed'),
            ('test-standard-implementer-001', 'readonly_sol_high', 'completed'),
        )
        standard_runtime_input = standard_task / 'runtime-implementer.json'
        write_json(standard_runtime_input, {
            'event_source': 'codex-collaboration-event',
            'raw_event_log': standard_events.relative_to(project).as_posix(),
            'attempts': [{
                'agent_name': 'workspace_terra_medium',
                'execution_slot': 'workspace_terra_medium',
                'receiver_thread_id': 'test-standard-implementer-001',
                'status': 'completed',
                'actual_model_observed': None,
            }],
        })
        standard_runtime = run(
            project, 'record_agent_run.py', '--task', standard_task,
            '--role', 'implementer', '--input', standard_runtime_input,
        )
        standard_checks = run(
            project, 'run_checks.py', '--task', standard_task
        )
        standard_review_input = standard_task / 'review-input.json'
        write_json(standard_review_input, {
            'verdict': 'APPROVED',
            'criteria': [{
                'criterion_id': 'AC-01',
                'verdict': 'approved',
            }],
        })
        standard_review = run(
            project, 'write_review.py', '--task', standard_task,
            '--kind', 'technical', '--input', standard_review_input,
            '--thread-id', 'test-standard-technical-001',
            '--event-log', standard_events,
        )
        standard_final = run(project, 'final_verify.py', standard_task)
        rows.append((
            'smart_standard_distinct_reviewer_passes',
            standard_lock.returncode == 0
            and standard_runtime.returncode == 0
            and standard_checks.returncode == 0
            and standard_review.returncode == 0
            and standard_final.returncode == 0,
        ))
        shared_review = run(
            project, 'write_review.py', '--task', standard_task,
            '--kind', 'technical', '--input', standard_review_input,
            '--thread-id', 'test-standard-implementer-001',
            '--event-log', standard_events,
        )
        rows.append((
            'smart_standard_reused_implementer_thread_rejected',
            shared_review.returncode == 0
            and run(project, 'final_verify.py', standard_task).returncode != 0,
        ))

        full_task = create_task(project, 'TASK-903', full_sol=True)
        lock_full = run(project, 'lock_task.py', full_task)
        planner_input = full_task / 'runtime-planner.json'
        implementer_input = full_task / 'runtime-implementer.json'
        full_events = full_task / 'evidence/runtime/raw-events.jsonl'
        write_event_log(
            full_events,
            ('test-full-planner-001', 'readonly_sol_high', 'completed'),
            ('test-full-implementer-001', 'workspace_sol_high', 'completed'),
            ('test-full-technical-001', 'readonly_sol_high', 'completed'),
            ('test-full-adversarial-001', 'readonly_sol_xhigh', 'completed'),
            ('test-false-model-001', 'readonly_sol_high', 'completed'),
        )
        write_json(planner_input, {
            'event_source': 'codex-collaboration-event',
            'raw_event_log': full_events.relative_to(project).as_posix(),
            'attempts': [{
                'agent_name': 'readonly_sol_high',
                'execution_slot': 'readonly_sol_high',
                'receiver_thread_id': 'test-full-planner-001',
                'status': 'completed',
                'actual_model_observed': None,
            }],
        })
        write_json(implementer_input, {
            'event_source': 'codex-collaboration-event',
            'raw_event_log': full_events.relative_to(project).as_posix(),
            'attempts': [{
                'agent_name': 'workspace_sol_high',
                'execution_slot': 'workspace_sol_high',
                'receiver_thread_id': 'test-full-implementer-001',
                'status': 'completed',
                'actual_model_observed': None,
            }],
        })
        planner_runtime = run(
            project, 'record_agent_run.py', '--task', full_task,
            '--role', 'planner', '--input', planner_input,
        )
        implementer_runtime = run(
            project, 'record_agent_run.py', '--task', full_task,
            '--role', 'implementer', '--input', implementer_input,
        )
        checks_full = run(project, 'run_checks.py', '--task', full_task)
        review_input = full_task / 'review-input.json'
        write_json(review_input, {
            'verdict': 'APPROVED',
            'criteria': [{
                'criterion_id': 'AC-01',
                'verdict': 'approved',
            }],
        })
        technical = run(
            project, 'write_review.py', '--task', full_task,
            '--kind', 'technical', '--input', review_input,
            '--thread-id', 'test-full-technical-001',
            '--event-log', full_events,
        )
        adversarial = run(
            project, 'write_review.py', '--task', full_task,
            '--kind', 'adversarial', '--input', review_input,
            '--thread-id', 'test-full-adversarial-001',
            '--event-log', full_events,
        )
        full_final = run(project, 'final_verify.py', full_task)
        full_verdict = json.loads(
            (full_task / 'final-verdict.json').read_text(encoding='utf-8')
        )
        rows.append((
            'full_sol_provenance_receipts_pass',
            lock_full.returncode == 0
            and planner_runtime.returncode == 0
            and implementer_runtime.returncode == 0
            and checks_full.returncode == 0
            and technical.returncode == 0
            and adversarial.returncode == 0
            and full_final.returncode == 0
            and full_verdict.get('verdict') == 'PASSED',
        ))

        technical_path = full_task / 'evidence/review/review.json'
        forged = json.loads(technical_path.read_text(encoding='utf-8'))
        forged['agent_name'] = 'workspace_luna_high'
        refresh_receipt_hash(forged)
        write_json(technical_path, forged)
        rows.append((
            'forged_full_sol_role_rejected',
            run(project, 'final_verify.py', full_task).returncode != 0,
        ))

        restored_technical = run(
            project, 'write_review.py', '--task', full_task,
            '--kind', 'technical', '--input', review_input,
            '--thread-id', 'test-full-technical-001',
            '--event-log', full_events,
        )
        adversarial_path = full_task / 'evidence/review/adversarial.json'
        duplicate_review = json.loads(
            adversarial_path.read_text(encoding='utf-8')
        )
        duplicate_review['thread_id'] = 'test-full-technical-001'
        refresh_receipt_hash(duplicate_review)
        write_json(adversarial_path, duplicate_review)
        rows.append((
            'forged_duplicate_review_threads_rejected',
            restored_technical.returncode == 0
            and run(project, 'final_verify.py', full_task).returncode != 0,
        ))
        run(
            project, 'write_review.py', '--task', full_task,
            '--kind', 'adversarial', '--input', review_input,
            '--thread-id', 'test-full-adversarial-001',
            '--event-log', full_events,
        )

        forged_runtime_path = (
            full_task / 'evidence/runtime/complex_implementation.json'
        )
        forged_runtime = json.loads(
            forged_runtime_path.read_text(encoding='utf-8')
        )
        forged_runtime['attempts'][0]['receiver_thread_id'] = (
            'invented-valid-looking-thread-001'
        )
        refresh_receipt_hash(forged_runtime)
        write_json(forged_runtime_path, forged_runtime)
        rows.append((
            'forged_runtime_thread_absent_from_raw_events_rejected',
            run(project, 'final_verify.py', full_task).returncode != 0,
        ))

        false_observation = run(
            project, 'write_review.py', '--task', full_task,
            '--kind', 'technical', '--input', review_input,
            '--model-label', 'gpt-5.6-luna',
            '--thread-id', 'test-false-model-001',
            '--event-log', full_events,
        )
        rows.append((
            'false_observed_review_model_rejected',
            false_observation.returncode != 0,
        ))

        project_config_path = project / 'agent-system.config.json'
        project_config = json.loads(
            project_config_path.read_text(encoding='utf-8')
        )
        project_config['model_execution']['execution_mode'] = (
            'current-chat-only'
        )
        project_config['single_model'] = True
        project_config['model_policy']['execution_mode'] = (
            'current-chat-only'
        )
        write_json(project_config_path, project_config)
        single_task = create_task(project, 'TASK-905')
        single_contract = json.loads(
            (single_task / 'contract.json').read_text(encoding='utf-8')
        )
        single_contract['verification_level'] = 'standard'
        write_json(single_task / 'contract.json', single_contract)
        single_lock = run(project, 'lock_task.py', single_task)
        single_runtime_input = single_task / 'runtime-single-session.json'
        write_json(single_runtime_input, {
            'attempts': [{
                'agent_name': None,
                'execution_slot': None,
                'receiver_thread_id': None,
                'status': 'completed',
                'actual_model_observed': None,
            }],
        })
        single_runtime = run(
            project, 'record_agent_run.py', '--task', single_task,
            '--role', 'implementer', '--input', single_runtime_input,
        )
        single_checks = run(
            project, 'run_checks.py', '--task', single_task
        )
        single_review_input = single_task / 'review-input.json'
        write_json(single_review_input, {
            'verdict': 'APPROVED',
            'criteria': [{
                'criterion_id': 'AC-01',
                'verdict': 'approved',
            }],
        })
        single_review = run(
            project, 'write_review.py', '--task', single_task,
            '--kind', 'technical', '--input', single_review_input,
        )
        single_final = run(project, 'final_verify.py', single_task)
        single_verdict = json.loads(
            (single_task / 'final-verdict.json').read_text(encoding='utf-8')
        )
        rows.append((
            'current_chat_only_full_workflow_is_truthful',
            single_lock.returncode == 0
            and single_runtime.returncode == 0
            and single_checks.returncode == 0
            and single_review.returncode == 0
            and single_final.returncode == 0
            and single_verdict.get('verdict') == 'PASSED'
            and single_verdict.get('review_policy', {}).get('independence')
            == 'single-session',
        ))

    failures = [name for name, passed in rows if not passed]
    print(json.dumps({
        'verdict': 'PASSED' if not failures else 'FAILED',
        'scenarios': len(rows),
        'results': [{'id': name, 'passed': passed} for name, passed in rows],
        'failures': failures,
        'isolated_copy': True,
    }, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == '__main__':
    raise SystemExit(main())
