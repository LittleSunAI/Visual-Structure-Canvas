from __future__ import annotations

import json
import sys
import tempfile
from copy import deepcopy
from pathlib import Path

from lifecyclelib import (
    CURRENT_SESSION,
    LifecycleError,
    _backup_paths,
    _io_path,
    _remove_path,
    apply_plan,
    apply_rollback_plan,
    create_package_plan,
    create_baseline_restore_plan,
    create_rollback_plan,
    create_task_baseline,
    create_task_cleanup_plan,
    create_workflow_reset_plan,
    inspect_project,
    read_json,
    semantic_hash,
    sha256_file,
    tree_sha256,
    validate_context_identity,
    write_json,
)


ROOT = Path(__file__).resolve().parents[1]


def install(project: Path) -> dict:
    plan = create_package_plan('install', project, ROOT)
    if plan['conflicts']:
        raise AssertionError(plan['conflicts'])
    return apply_plan(project, ROOT, plan)


def add(rows: list[tuple[str, bool]], name: str, passed: bool) -> None:
    rows.append((name, bool(passed)))


def main() -> int:
    rows: list[tuple[str, bool]] = []
    with tempfile.TemporaryDirectory(prefix='lc-') as temporary:
        base = Path(temporary)

        empty = base / 'empty'
        empty.mkdir()
        before = tree_sha256(empty)
        inspection = inspect_project(empty, ROOT)
        add(rows, 'empty_scan_status', inspection['status'] == 'EMPTY_PROJECT')
        add(rows, 'scan_is_read_only', tree_sha256(empty) == before)
        first_plan = create_package_plan('install', empty, ROOT)
        add(rows, 'install_preview_has_no_writes', tree_sha256(empty) == before)
        first = apply_plan(empty, ROOT, first_plan)
        add(rows, 'empty_install_applies', first['verdict'] == 'APPLIED')
        add(
            rows,
            'installed_state_is_portable',
            bool(read_json(empty / 'docs/agent-system/install-state.json').get(
                'installation_id'
            ))
            and 'canonical_path' not in read_json(
                empty / 'docs/agent-system/install-state.json'
            ),
        )
        add(
            rows,
            'installed_project_is_healthy',
            inspect_project(empty, ROOT)['status'] == 'INSTALLED_HEALTHY',
        )
        repeated = create_package_plan('install', empty, ROOT)
        add(rows, 'repeated_install_is_noop', repeated['operations'] == [])

        long_root = (
            base
            / f"long-root-{'x' * 64}"
            / f"project-{'y' * 44}"
        )
        long_relative = 'docs/tasks/active/TASK-001'
        long_target = (
            long_root / long_relative
            / 'evidence/machine/task-baseline-receipt.json'
        )
        long_target.parent.mkdir(parents=True)
        long_target.write_text('long-path-backup\n', encoding='utf-8')
        long_records = _backup_paths(
            long_root,
            [long_relative],
            long_root / '.agent-system/t/0123456789ab/b',
        )
        long_backup = (
            long_root / str(long_records[0]['backup_path'])
            / 'evidence/machine/task-baseline-receipt.json'
        )
        add(rows, 'long_windows_path_backup_is_supported', (
            _io_path(long_backup).is_file()
            and _io_path(long_backup).read_text(
                encoding='utf-8'
            ) == 'long-path-backup\n'
        ))
        _remove_path(long_root)

        product = base / 'product'
        (product / 'src').mkdir(parents=True)
        (product / 'tests').mkdir()
        (product / 'docs').mkdir()
        (product / '.codex').mkdir()
        (product / 'src/app.py').write_text('print("product")\n', encoding='utf-8')
        (product / 'tests/test_app.py').write_text('assert True\n', encoding='utf-8')
        (product / 'docs/user.md').write_text('user docs\n', encoding='utf-8')
        (product / 'AGENTS.md').write_text('# User rules\nKeep this.\n', encoding='utf-8')
        (product / '.gitignore').write_text('user-cache/\n', encoding='utf-8')
        (product / '.codex/config.toml').write_text(
            'model = "user-model"\n[mcp_servers.keep]\ncommand = "safe"\n',
            encoding='utf-8',
        )
        custom_config = {
            'version': 11,
            'platform': 'codex',
            'checks': [{'id': 'user', 'command': 'python tests/test_app.py'}],
            'unknown_future': {'keep': True},
            'model_execution': {
                'schema_version': 2,
                'execution_mode': 'current-chat-only',
                'active_template': 'ordinary',
                'active_profile_id': 'builtin-ordinary',
                'project_override': {},
                'custom_profiles': {'mine': {'profile_id': 'mine'}},
                'task_type_assignments': {'docs': 'mine'},
                'task_overrides': {'TASK-999': {'profile_id': 'mine'}},
                'global_default_snapshot': None,
                'escalation': {
                    'enabled': True, 'ceiling': 'sol',
                    'max_hops': 2, 'preserve_reasoning': True,
                },
                'history_file': 'docs/model-policy/history.jsonl',
            },
        }
        write_json(product / 'agent-system.config.json', custom_config)
        product_hashes = {
            rel: tree_sha256(product / rel)
            for rel in ('src', 'tests', 'docs/user.md')
        }
        product_plan = create_package_plan('install', product, ROOT)
        add(rows, 'product_only_detected', product_plan['inspection']['status'] == 'PRODUCT_ONLY')
        add(rows, 'product_install_has_no_conflicts', not product_plan['conflicts'])
        apply_plan(product, ROOT, product_plan)
        add(rows, 'product_files_byte_identical', all(
            tree_sha256(product / rel) == digest
            for rel, digest in product_hashes.items()
        ))
        add(rows, 'agents_user_text_preserved', '# User rules' in (
            product / 'AGENTS.md'
        ).read_text(encoding='utf-8-sig'))
        add(rows, 'agents_managed_block_added_once', (
            product / 'AGENTS.md'
        ).read_text(encoding='utf-8-sig').count(
            '<!-- AGENT-DEV-SYSTEM:BEGIN -->'
        ) == 1)
        add(rows, 'gitignore_user_text_preserved', 'user-cache/' in (
            product / '.gitignore'
        ).read_text(encoding='utf-8-sig'))
        merged_config = read_json(product / 'agent-system.config.json')
        add(rows, 'unknown_config_preserved', merged_config['unknown_future']['keep'])
        add(rows, 'checks_preserved', merged_config['checks'] == custom_config['checks'])
        add(rows, 'current_chat_only_preserved', (
            merged_config['model_execution']['execution_mode']
            == 'current-chat-only'
        ))
        add(rows, 'custom_profiles_preserved', (
            merged_config['model_execution']['custom_profiles']
            == custom_config['model_execution']['custom_profiles']
        ))
        add(rows, 'mcp_toml_preserved', '[mcp_servers.keep]' in (
            product / '.codex/config.toml'
        ).read_text(encoding='utf-8'))

        task_project = base / 'task'
        task_project.mkdir()
        install(task_project)
        reset = create_workflow_reset_plan(task_project, ROOT, {
            'preserve_settings': True,
            'create_new_task': True,
            'new_task_title': 'Первая чистая TASK',
        })
        apply_plan(task_project, ROOT, reset)
        task_id = reset['new_task_id']
        task = task_project / f'docs/tasks/active/{task_id}'
        contract = read_json(task / 'contract.json')
        incarnation = contract['task_incarnation_id']
        (task / 'evidence/machine/proof.txt').write_text('evidence', encoding='utf-8')
        runtime = task_project / f'.agent-system/task-runtime/{incarnation}'
        runtime.mkdir(parents=True)
        (runtime / 'cache.txt').write_text('runtime', encoding='utf-8')
        request_path = task_project / 'docs/control-center/requests/request.json'
        write_json(request_path, {
            'task_id': task_id, 'scope': f'task:{task_id}', 'status': 'pending'
        })
        cleanup = create_task_cleanup_plan(task_project, ROOT, {
            'task_id': task_id,
            'task_incarnation_id': incarnation,
            'reason': 'invalid',
            'create_new_task': True,
            'new_task_title': 'Следующая чистая TASK',
        })
        apply_plan(task_project, ROOT, cleanup)
        archived = task_project / f'docs/tasks/archived/{task_id}'
        add(rows, 'invalid_task_archived_not_completed', archived.is_dir())
        add(rows, 'task_evidence_preserved', (
            archived / 'evidence/machine/proof.txt'
        ).is_file())
        add(rows, 'archive_receipt_written', (
            archived / 'archive-receipt.json'
        ).is_file())
        add(rows, 'owned_task_runtime_removed', not runtime.exists())
        add(rows, 'pending_request_cancelled', read_json(request_path)['status'] == (
            'cancelled_by_task_cleanup'
        ))
        new_task = task_project / f"docs/tasks/active/{cleanup['new_task_id']}"
        add(rows, 'new_task_from_pristine_template', (
            new_task.is_dir()
            and not (new_task / 'evidence/machine/proof.txt').exists()
        ))
        add(rows, 'new_incarnation_unique', read_json(
            new_task / 'contract.json'
        )['task_incarnation_id'] != incarnation)

        write_json(new_task / 'final-verdict.json', {'verdict': 'PASSED'})
        next_contract = read_json(new_task / 'contract.json')
        completed_plan = create_task_cleanup_plan(task_project, ROOT, {
            'task_id': cleanup['new_task_id'],
            'task_incarnation_id': next_contract['task_incarnation_id'],
            'reason': 'completed-confirmed',
            'create_new_task': False,
        })
        apply_plan(task_project, ROOT, completed_plan)
        add(rows, 'verified_task_moves_to_completed', (
            task_project / f"docs/tasks/completed/{cleanup['new_task_id']}"
        ).is_dir())

        cycle = create_workflow_reset_plan(task_project, ROOT, {
            'preserve_settings': True,
            'create_new_spec': True,
            'new_spec_title': 'Fresh SPEC',
            'create_new_task': True,
            'new_task_title': 'Fresh TASK',
            'link_new_task_to_new_spec': True,
        })
        apply_plan(task_project, ROOT, cycle)
        old_session = deepcopy(read_json(task_project / CURRENT_SESSION))
        old_task = task_project / f"docs/tasks/active/{cycle['new_task_id']}"
        old_contract = read_json(old_task / 'contract.json')
        old_pack = {
            'session_id': old_session['session_id'],
            'generation': old_session['generation'],
            'task_incarnation_id': old_contract['task_incarnation_id'],
            'task_id': old_contract['task_id'],
            'source_spec_id': old_contract.get('source_spec_id'),
        }
        config_before = read_json(task_project / 'agent-system.config.json')
        reset_all = create_workflow_reset_plan(task_project, ROOT, {
            'preserve_settings': True,
            'create_new_spec': False,
            'create_new_task': False,
        })
        apply_plan(task_project, ROOT, reset_all)
        session_after = read_json(task_project / CURRENT_SESSION)
        add(rows, 'clean_cycle_creates_new_session', (
            session_after['session_id'] != old_session['session_id']
        ))
        add(rows, 'clean_cycle_increments_generation', (
            session_after['generation'] == old_session['generation'] + 1
        ))
        add(rows, 'clean_cycle_archives_all_active_work', (
            not any((task_project / 'docs/tasks/active').glob('TASK-*'))
            and not any((task_project / 'docs/specs/active').glob('SPEC-*'))
        ))
        valid, failures = validate_context_identity(
            task_project,
            task_project / f"docs/tasks/archived/{cycle['new_task_id']}",
            old_pack,
        )
        add(rows, 'old_context_rejected', not valid and bool(failures))
        config_after = read_json(task_project / 'agent-system.config.json')
        add(rows, 'model_execution_survives_reset', (
            config_after['model_execution'] == config_before['model_execution']
        ))
        add(rows, 'verification_policy_survives_reset', (
            config_after['project_verification_policy']
            == config_before['project_verification_policy']
        ))

        baseline_cycle = create_workflow_reset_plan(task_project, ROOT, {
            'create_new_task': True,
            'new_task_title': 'Baseline TASK',
        })
        apply_plan(task_project, ROOT, baseline_cycle)
        baseline_task = baseline_cycle['new_task_id']
        product_file = task_project / 'product.txt'
        product_file.write_text('before\n', encoding='utf-8')
        baseline = create_task_baseline(
            task_project, baseline_task, ['product.txt'], task_project
        )
        add(rows, 'task_baseline_verified', baseline['verified'])
        add(rows, 'task_baseline_idempotent', create_task_baseline(
            task_project, baseline_task, ['product.txt'], task_project
        ).get('idempotent') is True)
        product_file.write_text('after\n', encoding='utf-8')
        task_dir = task_project / f'docs/tasks/active/{baseline_task}'
        contract = read_json(task_dir / 'contract.json')
        verdict = {
            'schema_version': 7,
            'task_id': baseline_task,
            'verdict': 'PASSED',
            'contract_sha256': 'contract-proof',
            'source_fingerprint': 'source-proof',
        }
        verdict['receipt_hash'] = semantic_hash(verdict)
        write_json(task_dir / 'final-verdict.json', verdict)
        baseline_receipt = (
            task_project
            / f".agent-system/task-baselines/{contract['task_incarnation_id']}"
            / 'receipt.json'
        )
        result_manifest = {
            'schema_version': 1,
            'task_id': baseline_task,
            'task_incarnation_id': contract['task_incarnation_id'],
            'session_id': contract['session_id'],
            'session_generation': contract['session_generation'],
            'contract_sha256': 'contract-proof',
            'source_fingerprint': 'source-proof',
            'baseline_receipt_sha256': sha256_file(baseline_receipt),
            'records': [{
                'path': 'product.txt',
                'baseline_sha256': baseline['records'][0]['original_sha256'],
                'result_sha256': tree_sha256(product_file),
                'result_kind': 'file',
            }],
            'verified': True,
        }
        result_manifest['receipt_hash'] = semantic_hash(result_manifest)
        write_json(
            task_dir / 'evidence/machine/task-result-manifest.json',
            result_manifest,
        )
        restore_plan = create_baseline_restore_plan(
            task_project, ROOT, baseline_task
        )
        add(rows, 'verified_baseline_restore_available', (
            not restore_plan['conflicts']
            and any(
                op.get('product_restore')
                for op in restore_plan['operations']
            )
        ))
        apply_plan(task_project, ROOT, restore_plan)
        add(rows, 'verified_baseline_restore_applies', (
            product_file.read_text(encoding='utf-8') == 'before\n'
        ))
        product_file.write_text('unexpected\n', encoding='utf-8')
        conflict_plan = create_baseline_restore_plan(
            task_project, ROOT, baseline_task
        )
        add(rows, 'baseline_restore_conflict_blocks', (
            not conflict_plan['apply_allowed']
            and conflict_plan['conflicts'][0]['code'] == 'RESTORE_CONFLICT'
        ))

        split_product = base / 'split-product'
        split_control = split_product / 'memory-control-plane'
        split_control.mkdir(parents=True)
        install(split_control)
        split_cycle = create_workflow_reset_plan(split_control, ROOT, {
            'create_new_task': True,
            'new_task_title': 'Split root baseline TASK',
        })
        apply_plan(split_control, ROOT, split_cycle)
        split_task = split_cycle['new_task_id']
        split_file = split_product / 'calculator.txt'
        split_file.write_text('outside-control-plane\n', encoding='utf-8')
        split_baseline = create_task_baseline(
            split_control,
            split_task,
            ['calculator.txt'],
            split_product,
        )
        add(rows, 'split_product_root_baseline_verified', (
            split_baseline['verified']
            and split_baseline['product_root'] == '..'
            and split_baseline['records'][0]['original_sha256']
            == tree_sha256(split_file)
        ))

        rollback_project = base / 'rollback'
        rollback_project.mkdir()
        rollback_plan = create_package_plan('install', rollback_project, ROOT)
        applied = apply_plan(rollback_project, ROOT, rollback_plan)
        reverse = create_rollback_plan(
            rollback_project, ROOT, applied['transaction_id']
        )
        rolled = apply_rollback_plan(rollback_project, ROOT, reverse)
        add(rows, 'committed_transaction_rolls_back', (
            rolled['verified'] and not (rollback_project / 'VERSION.txt').exists()
        ))

        failure_project = base / 'failure'
        failure_project.mkdir()
        failure_plan = create_package_plan('install', failure_project, ROOT)
        original = tree_sha256(failure_project)
        failed = False
        try:
            apply_plan(failure_project, ROOT, failure_plan, fail_after=3)
        except LifecycleError as exc:
            failed = exc.code == 'APPLY_FAILED'
        add(rows, 'failure_injection_rolls_back', (
            failed and not (failure_project / 'VERSION.txt').exists()
        ))
        add(rows, 'rollback_does_not_touch_product', (
            original == tree_sha256(failure_project)
            or not any(
                p.name not in {'.agent-system'} for p in failure_project.iterdir()
            )
        ))

        if str(ROOT) not in sys.path:
            sys.path.insert(0, str(ROOT))
        from backend.project_lifecycle.api import ProjectLifecycleApi
        api = ProjectLifecycleApi(ROOT)
        inspected = api.handle(
            'POST', '/api/projects/inspect', {'folder': str(empty)}
        )
        opened = api.handle(
            'POST', '/api/projects/open',
            {'folder': str(empty), 'read_only': True},
        )
        denied = api.handle(
            'POST', '/api/project-lifecycle/repair/apply',
            {'plan_id': 'missing', 'plan_sha256': 'missing'},
        )
        add(rows, 'api_inspect_and_open', (
            inspected.status == 200 and opened.status == 200
        ))
        add(rows, 'readonly_api_blocks_apply', (
            denied.status == 400 and denied.body['error']['code'] == 'READ_ONLY'
        ))

    failures = [name for name, passed in rows if not passed]
    print(json.dumps({
        'verdict': 'PASSED' if not failures else 'FAILED',
        'scenarios': len(rows),
        'results': [{'id': name, 'passed': passed} for name, passed in rows],
        'failures': failures,
    }, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == '__main__':
    raise SystemExit(main())
