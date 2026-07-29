from __future__ import annotations

import argparse
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from agentlib import (
    ROOT,
    load_config,
    read_json,
    receipt_hash,
    resolve_active_spec,
    sha256_file,
    write_json,
)
from spec_gate import cycle_nodes, ready_errors


def locked_errors(spec: Path) -> list[str]:
    errors = ready_errors(spec)
    lock_path = spec / 'spec-lock.json'
    if not lock_path.exists():
        return errors + ['spec-lock.json is missing']
    lock = read_json(lock_path)
    for name in (
        'source.md',
        'overview.md',
        'requirements.json',
        'gaps.json',
        'task-map.json',
        'system-impact.md',
        'test-strategy.md',
        'decisions.md',
        'routing.json',
    ):
        path = spec / name
        if not path.exists():
            errors.append(f'{name} is missing')
        elif lock.get('files', {}).get(name) != sha256_file(path):
            errors.append(f'{name} changed after lock')
    return errors


def longest_path(dependencies: dict[str, list[str]]) -> list[str]:
    memo: dict[str, list[str]] = {}

    def visit(node: str) -> list[str]:
        if node in memo:
            return memo[node]
        parents = dependencies.get(node, [])
        best = max(
            (visit(parent) for parent in parents),
            key=len,
            default=[],
        )
        memo[node] = [*best, node]
        return memo[node]

    return max(
        (visit(node) for node in dependencies),
        key=len,
        default=[],
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--spec', required=True, type=Path)
    args = parser.parse_args()
    spec = resolve_active_spec(args.spec)

    errors = locked_errors(spec)
    warnings = []

    def safe_json(name: str, fallback: dict) -> dict:
        path = spec / name
        if not path.exists():
            if f'{name} is missing' not in errors:
                errors.append(f'{name} is missing')
            return fallback
        try:
            return read_json(path)
        except Exception as exc:
            errors.append(f'{name} is invalid: {exc}')
            return fallback

    requirements = safe_json(
        'requirements.json',
        {'requirements': [], 'spec_id': spec.name},
    )
    task_map = safe_json(
        'task-map.json',
        {'tasks': [], 'spec_id': spec.name},
    )
    gaps = safe_json(
        'gaps.json',
        {'gaps': [], 'spec_id': spec.name},
    )
    routing = safe_json(
        'routing.json',
        {'routes': [], 'spec_id': spec.name},
    )
    lock = safe_json(
        'spec-lock.json',
        {'files': {}, 'spec_id': spec.name},
    )

    requirement_rows = requirements.get('requirements', [])
    req_ids = {
        str(item.get('id'))
        for item in requirement_rows
    }
    in_scope_req_ids = {
        str(item.get('id'))
        for item in requirement_rows
        if item.get('priority') != 'wont'
    }
    coverage: dict[str, list[str]] = {
        req_id: [] for req_id in in_scope_req_ids
    }
    dependencies = {}
    tasks = task_map.get('tasks', [])
    task_ids = {
        str(task.get('id')) for task in tasks
    }

    for task in tasks:
        task_id = str(task.get('id'))
        dependencies[task_id] = list(
            task.get('depends_on', [])
        )
        for requirement_id in task.get('requirement_ids', []):
            coverage.setdefault(str(requirement_id), []).append(task_id)

    missing = sorted(
        req_id
        for req_id, owners in coverage.items()
        if not owners
    )
    duplicates = {
        req_id: owners
        for req_id, owners in coverage.items()
        if len(owners) > 1
    }
    if missing:
        errors.append(
            f'{len(missing)} requirements are not assigned to TASK'
        )
    if duplicates:
        warnings.append(
            f'{len(duplicates)} requirements are assigned to multiple TASK'
        )

    cycles = sorted(cycle_nodes(dependencies))
    if cycles:
        errors.append(f'dependency cycle: {cycles}')

    route_by_task = {
        str(item.get('task_id')): item
        for item in routing.get('routes', [])
    }
    missing_routes = sorted(task_ids - set(route_by_task))
    extra_routes = sorted(set(route_by_task) - task_ids)
    if missing_routes:
        errors.append(f'missing routing for {missing_routes}')
    if extra_routes:
        errors.append(f'extra routing entries {extra_routes}')

    level_distribution = Counter()
    task_rows = []
    for task in tasks:
        task_id = str(task.get('id'))
        route = route_by_task.get(task_id, {})
        level = route.get('verification_level')
        if level:
            level_distribution[level] += 1
        task_rows.append({
            'task_id': task_id,
            'title': task.get('title'),
            'depends_on': task.get('depends_on', []),
            'requirement_count': len(task.get('requirement_ids', [])),
            'requested': route.get('verification_level_requested'),
            'resolved': level,
            'source': route.get('verification_level_source'),
            'escalated': route.get('verification_escalated'),
            'reasons': route.get('verification_reasons', []),
        })

    unresolved_blocking = [
        gap.get('id')
        for gap in gaps.get('gaps', [])
        if gap.get('impact') == 'blocking'
        and gap.get('resolution') == 'open'
    ]
    if unresolved_blocking:
        errors.append(
            f'unresolved blocking gaps: {unresolved_blocking}'
        )

    config = load_config()
    project_mode = (
        config.get('project_verification_policy', {})
        .get('mode', 'auto')
    )
    if project_mode == 'full':
        not_full = [
            row['task_id']
            for row in task_rows
            if row.get('resolved') != 'full'
        ]
        if not_full:
            errors.append(
                f'project mode is full but TASK are not full: {not_full}'
            )

    report = {
        'schema_version': 1,
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'spec_id': requirements.get('spec_id', spec.name),
        'verdict': (
            'PRE_BUILD_PASSED'
            if not errors
            else 'PRE_BUILD_CHANGES_REQUIRED'
        ),
        'errors': errors,
        'warnings': warnings,
        'source': {
            'path': 'source.md',
            'sha256': (
                sha256_file(spec / 'source.md')
                if (spec / 'source.md').exists()
                else None
            ),
            'lock_sha256': lock.get('files', {}).get('source.md'),
            'matches_lock': (
                (spec / 'source.md').exists()
                and sha256_file(spec / 'source.md')
                == lock.get('files', {}).get('source.md')
            ),
        },
        'requirements': {
            'total': len(in_scope_req_ids),
            'out_of_scope': len(req_ids - in_scope_req_ids),
            'covered': len(in_scope_req_ids) - len(missing),
            'missing': missing,
            'duplicates': duplicates,
        },
        'tasks': {
            'total': len(tasks),
            'level_distribution': dict(level_distribution),
            'rows': task_rows,
        },
        'dependencies': {
            'edge_count': sum(
                len(items) for items in dependencies.values()
            ),
            'cycles': cycles,
            'critical_path': longest_path(dependencies),
        },
        'gaps': {
            'total': len(gaps.get('gaps', [])),
            'blocking_open': unresolved_blocking,
            'rows': gaps.get('gaps', []),
        },
        'project_mode': project_mode,
        'semantic_review_required': [
            'requirement-to-acceptance-criterion quality',
            'security completeness',
            'packaging feasibility',
            'UX contradictions',
            'assumption risk',
        ],
    }
    report['receipt_hash'] = receipt_hash(report)
    out = spec / 'pre-build-audit.json'
    write_json(out, report)

    compact = {
        'verdict': report['verdict'],
        'spec_id': report['spec_id'],
        'requirements': {
            'covered': report['requirements']['covered'],
            'total': report['requirements']['total'],
            'duplicates': len(duplicates),
        },
        'tasks': {
            'total': len(tasks),
            'levels': dict(level_distribution),
        },
        'dependencies': {
            'cycles': cycles,
            'critical_path': report['dependencies']['critical_path'],
        },
        'gaps': {
            'total': report['gaps']['total'],
            'blocking_open': unresolved_blocking,
        },
        'errors': errors,
        'warnings': warnings,
        'full_report': out.relative_to(ROOT).as_posix(),
        'note': (
            'Run a fresh read-only semantic SPEC review using this report. '
            'The deterministic audit does not replace semantic review.'
        ),
    }
    print(json.dumps(compact, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


if __name__ == '__main__':
    raise SystemExit(main())
