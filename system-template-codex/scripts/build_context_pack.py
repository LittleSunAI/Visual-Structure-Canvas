from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from agentlib import (
    ROOT,
    atomic_write_text,
    load_config,
    read_json,
    receipt_hash,
    resolve_active_task,
    sha256_file,
    write_json,
)
from model_execution import ROLE_IDS
from lifecyclelib import CURRENT_SESSION, semantic_hash


ROLES = {'planner', 'implementer', 'reviewer', 'adversarial', 'visual', *ROLE_IDS}
ROLE_CATEGORY = {
    **{role: 'planner' for role in (
        'task_intake', 'requirements_analysis', 'context_inventory',
        'context_analysis', 'context_completeness', 'decision_owner',
        'change_planning',
    )},
    **{role: 'implementer' for role in (
        'mechanical_implementation', 'standard_implementation',
        'complex_implementation', 'test_analysis',
    )},
    'technical_review': 'reviewer',
    'adversarial_review': 'adversarial',
    'visual_review': 'visual',
    'final_verification': 'reviewer',
}


def compact_text(value: str, limit: int) -> str:
    value = re.sub(r'\s+', ' ', value).strip()
    if len(value) <= limit:
        return value
    return value[: max(0, limit - 1)].rstrip() + '…'


def heading_slug(title: str) -> str:
    slug = re.sub(r'[^\w\s-]', '', title.lower(), flags=re.UNICODE)
    return re.sub(r'[\s_]+', '-', slug).strip('-')


def markdown_sections(text: str) -> dict[str, str]:
    lines = text.splitlines()
    result: dict[str, list[str]] = {}
    current = ''
    for line in lines:
        if line.lstrip().startswith('#'):
            title = line.lstrip('#').strip()
            current = heading_slug(title)
            result.setdefault(current, []).append(line)
        elif current:
            result[current].append(line)
    return {
        key: '\n'.join(value).strip()
        for key, value in result.items()
    }


def source_excerpt(
    source_path: Path,
    refs: list[str],
    per_requirement_limit: int,
    maximum_sections: int,
) -> list[dict[str, Any]]:
    if not source_path.exists():
        return []

    sections = markdown_sections(
        source_path.read_text(
            encoding='utf-8',
            errors='replace',
        )
    )
    excerpts = []
    seen = set()
    for ref in refs:
        if not str(ref).startswith('source.md#'):
            continue
        anchor = str(ref).split('#', 1)[1]
        if anchor in seen:
            continue
        seen.add(anchor)
        text = sections.get(anchor)
        if text:
            excerpts.append({
                'anchor': anchor,
                'text': compact_text(
                    text,
                    per_requirement_limit,
                ),
            })
        else:
            excerpts.append({
                'anchor': anchor,
                'text': None,
                'note': 'Anchor exists in requirements but no excerpt was parsed.',
            })
        if len(excerpts) >= maximum_sections:
            break
    return excerpts


def find_linked_spec(
    task_id: str,
    contract: dict,
) -> tuple[Path | None, dict | None]:
    explicit = contract.get('source_spec_id')
    roots = [ROOT / 'docs/specs/active']
    if explicit:
        roots.extend([
            ROOT / 'docs/specs/completed',
            ROOT / 'docs/specs/archived',
        ])
    matches = []
    for base in roots:
        if not base.exists():
            continue
        for spec in sorted(base.iterdir()):
            if explicit and spec.name != explicit:
                continue
            task_map_path = spec / 'task-map.json'
            if not task_map_path.exists():
                continue
            try:
                task_map = read_json(task_map_path)
            except Exception:
                continue
            for item in task_map.get('tasks', []):
                if str(item.get('id')) == task_id:
                    matches.append((spec, item))
                    break
    if not matches:
        return None, None
    if len(matches) > 1:
        raise ValueError('AMBIGUOUS_SOURCE_SPEC')
    return matches[0]


def select_requirements(
    spec: Path | None,
    task_map_item: dict | None,
) -> list[dict]:
    if not spec or not task_map_item:
        return []
    path = spec / 'requirements.json'
    if not path.exists():
        return []
    data = read_json(path)
    wanted = set(task_map_item.get('requirement_ids', []))
    return [
        requirement
        for requirement in data.get('requirements', [])
        if requirement.get('id') in wanted
    ]


def select_gaps(
    spec: Path | None,
    requirement_ids: set[str],
) -> list[dict]:
    if not spec:
        return []
    path = spec / 'gaps.json'
    if not path.exists():
        return []
    data = read_json(path)
    return [
        gap
        for gap in data.get('gaps', [])
        if requirement_ids.intersection(
            gap.get('affected_requirement_ids', [])
        )
    ]


def relevant_markdown_sections(
    path: Path,
    needles: set[str],
    char_limit: int,
) -> list[dict]:
    if not path.exists() or not needles:
        return []
    text = path.read_text(
        encoding='utf-8',
        errors='replace',
    )
    sections = markdown_sections(text)
    selected = []
    remaining = char_limit
    for anchor, content in sections.items():
        if not any(
            needle in content
            for needle in needles
        ):
            continue
        excerpt = compact_text(
            content,
            min(remaining, 1800),
        )
        selected.append({
            'anchor': anchor,
            'excerpt': excerpt,
        })
        remaining -= len(excerpt)
        if remaining <= 0:
            break
    return selected


def changed_file_manifest(task: Path) -> list[dict]:
    report = task / 'implementation-report.md'
    if not report.exists():
        return []

    result = []
    in_changed = False
    for raw in report.read_text(
        encoding='utf-8',
        errors='replace',
    ).splitlines():
        line = raw.strip()
        if line.lower().startswith('## changed files'):
            in_changed = True
            continue
        if in_changed and line.startswith('## '):
            break
        if not in_changed or not line.startswith('- '):
            continue
        item = line[2:].strip()
        rel = re.split(r'\s+[—-]\s+', item, maxsplit=1)[0].strip('` ')
        candidate = (ROOT / rel).resolve()
        try:
            candidate.relative_to(ROOT.resolve())
        except Exception:
            candidate = None
        result.append({
            'path': rel,
            'exists': bool(candidate and candidate.is_file()),
            'sha256': (
                sha256_file(candidate)
                if candidate and candidate.is_file()
                else None
            ),
        })
    return result


def summarize_check_receipt(task: Path) -> dict | None:
    path = task / 'evidence/machine/check-receipt.json'
    if not path.exists():
        return None
    data = read_json(path)
    results = []
    for result in data.get('results', []):
        results.append({
            'criterion_id': result.get('criterion_id'),
            'check_id': result.get('check_id'),
            'scope': result.get('scope'),
            'command': result.get('command'),
            'passed': result.get('passed'),
            'skipped': result.get('skipped'),
            'exit_code': result.get('exit_code'),
            'minimum_level': result.get('minimum_level'),
            'stdout_sha256': result.get('stdout_sha256'),
            'stderr_sha256': result.get('stderr_sha256'),
            'stdout_log': result.get('stdout_log'),
            'stderr_log': result.get('stderr_log'),
        })
    return {
        'path': path.relative_to(ROOT).as_posix(),
        'receipt_hash': data.get('receipt_hash'),
        'overall': data.get('overall'),
        'verification_level': data.get('verification_level'),
        'source_fingerprint': data.get('source', {}).get('fingerprint'),
        'results': results,
    }


def summarize_visual(task: Path, contract: dict) -> list[dict]:
    states = []
    for criterion in contract.get('criteria', []):
        verification = criterion.get('verification', {})
        if verification.get('type') != 'visual':
            continue
        for state in verification.get('required_states', []):
            entry = {
                'criterion_id': criterion.get('id'),
                'state': state.get('name'),
                'viewport': state.get('viewport'),
                'reference': state.get('reference'),
                'actual': state.get('actual'),
            }
            for key in ('reference', 'actual'):
                rel = state.get(key)
                path = task / rel if rel else None
                entry[f'{key}_exists'] = bool(path and path.exists())
                entry[f'{key}_sha256'] = (
                    sha256_file(path)
                    if path and path.is_file()
                    else None
                )
            states.append(entry)
    return states


def failure_summary(task: Path) -> dict | None:
    state_path = task / 'state.json'
    state = read_json(state_path) if state_path.exists() else {}
    verdict_path = task / 'final-verdict.json'
    verdict = read_json(verdict_path) if verdict_path.exists() else {}
    failures = verdict.get('failures', [])
    return {
        'phase': state.get('phase'),
        'fix_cycle': state.get('fix_cycle', 0),
        'last_error': compact_text(
            str(state.get('last_error') or ''),
            1200,
        ) or None,
        'final_failures': [
            compact_text(str(item), 600)
            for item in failures[:8]
        ],
    } if (
        state.get('last_error')
        or failures
        or state.get('phase') in {
            'checks_failed',
            'failed',
            'blocked',
            'retry_requested',
        }
    ) else None


def estimate_tokens(value: Any) -> int:
    encoded = json.dumps(
        value,
        ensure_ascii=False,
        separators=(',', ':'),
    )
    return max(1, len(encoded) // 4)


def trim_to_budget(
    pack: dict,
    budget: int,
) -> tuple[dict, list[str]]:
    warnings = []
    if estimate_tokens(pack) <= budget:
        return pack, warnings

    # Remove optional source excerpts first; paths and anchors remain.
    excerpts = pack.get('spec', {}).get('source_excerpts', [])
    for excerpt in excerpts:
        if excerpt.get('text'):
            excerpt['text'] = None
            excerpt['note'] = (
                'Excerpt omitted to stay inside the role context budget. '
                'Read only this anchor if genuinely needed.'
            )
    warnings.append('source excerpts were reduced to anchors')

    # Reduce decision excerpts.
    decisions = pack.get('spec', {}).get('decision_sections', [])
    if estimate_tokens(pack) > budget and decisions:
        pack['spec']['decision_sections'] = [
            {
                'anchor': item.get('anchor'),
                'excerpt': compact_text(
                    item.get('excerpt', ''),
                    500,
                ),
            }
            for item in decisions[:4]
        ]
        warnings.append('decision excerpts were shortened')

    # Keep only essential check fields when still over budget.
    checks = pack.get('evidence', {}).get('machine')
    if estimate_tokens(pack) > budget and checks:
        checks['results'] = [
            {
                'criterion_id': item.get('criterion_id'),
                'check_id': item.get('check_id'),
                'passed': item.get('passed'),
                'skipped': item.get('skipped'),
                'exit_code': item.get('exit_code'),
                'stdout_log': item.get('stdout_log'),
                'stderr_log': item.get('stderr_log'),
            }
            for item in checks.get('results', [])
        ]
        warnings.append('machine evidence was compacted')

    if estimate_tokens(pack) > budget:
        warnings.append(
            'pack still exceeds the configured estimate; '
            'do not expand context without recording a reason'
        )
    return pack, warnings


def render_markdown(pack: dict) -> str:
    task = pack['task']
    lines = [
        f"# Context pack — {task['task_id']} / {pack['role']}",
        '',
        f"- Generated: {pack['generated_at']}",
        f"- Estimated tokens: {pack['estimated_tokens']}",
        f"- Budget: {pack['budget_estimated_tokens']}",
        f"- Contract: `{task['contract_path']}`",
        f"- Brief: `{task['brief_path']}`",
        f"- Routing: `{task['routing_path']}`",
        '',
        "## Scope",
        '',
        "Use this pack first. Read files outside the listed scope only when "
        "a concrete missing fact blocks the role, then record the expansion.",
        '',
        "## Linked requirements",
        '',
    ]
    for requirement in pack.get('spec', {}).get('requirements', []):
        lines.append(
            f"- **{requirement.get('id')}** — "
            f"{requirement.get('statement')}"
        )
    if not pack.get('spec', {}).get('requirements'):
        lines.append('- No linked SPEC requirements were found.')

    lines.extend(['', '## Direct dependencies', ''])
    dependencies = pack.get('spec', {}).get('depends_on', [])
    lines.append(
        '- ' + ', '.join(dependencies)
        if dependencies
        else '- None'
    )

    lines.extend(['', '## Changed files', ''])
    changed = pack.get('implementation', {}).get('changed_files', [])
    for item in changed:
        lines.append(f"- `{item.get('path')}`")
    if not changed:
        lines.append('- Not recorded yet.')

    lines.extend(['', '## Evidence', ''])
    machine = pack.get('evidence', {}).get('machine')
    if machine:
        lines.append(
            f"- Machine receipt: `{machine.get('path')}` "
            f"({machine.get('overall')})"
        )
    visual = pack.get('evidence', {}).get('visual_states', [])
    if visual:
        lines.append(f"- Visual states: {len(visual)}")
    if not machine and not visual:
        lines.append('- No evidence is available yet.')

    if pack.get('warnings'):
        lines.extend(['', '## Context warnings', ''])
        lines.extend(
            f"- {warning}"
            for warning in pack['warnings']
        )
    lines.append('')
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--task', required=True, type=Path)
    parser.add_argument('--role', required=True, choices=sorted(ROLES))
    args = parser.parse_args()

    task = resolve_active_task(args.task)
    contract_path = task / 'contract.json'
    brief_path = task / 'brief.md'
    if not contract_path.exists() or not brief_path.exists():
        print('TASK contract.json and brief.md are required.')
        return 2

    contract = read_json(contract_path)
    task_id = str(contract.get('task_id', task.name))
    config = load_config()
    policy = config.get('context_policy', {})
    category = ROLE_CATEGORY.get(args.role, args.role)
    budget = int(
        policy.get(
            'role_budgets_estimated_tokens',
            {},
        ).get(category, 7000)
    )
    try:
        spec, task_map_item = find_linked_spec(task_id, contract)
    except ValueError as exc:
        print(str(exc))
        return 2
    requirements = select_requirements(spec, task_map_item)
    requirement_ids = {
        str(item.get('id'))
        for item in requirements
    }
    source_refs = [
        str(ref)
        for requirement in requirements
        for ref in requirement.get('source_refs', [])
    ]
    needles = requirement_ids | {task_id}
    role = args.role

    criteria = contract.get('criteria', [])
    if category == 'visual':
        criteria = [
            criterion
            for criterion in criteria
            if criterion.get('verification', {}).get('type') == 'visual'
        ]

    session_path = ROOT / CURRENT_SESSION
    session = read_json(session_path) if session_path.exists() else {
        'session_id': None, 'generation': 0,
    }
    plan_lock = task / 'plan-lock.json'
    routing_path = task / 'routing.json'
    pack = {
        'schema_version': 3,
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'session_id': session.get('session_id'),
        'generation': session.get('generation', 0),
        'task_incarnation_id': contract.get('task_incarnation_id'),
        'task_id': task_id,
        'source_spec_id': contract.get('source_spec_id'),
        'contract_sha256': sha256_file(contract_path),
        'plan_lock_sha256': (
            sha256_file(plan_lock) if plan_lock.exists() else None
        ),
        'routing_sha256': (
            sha256_file(routing_path) if routing_path.exists() else None
        ),
        'source_fingerprint': semantic_hash({
            'source_spec_id': contract.get('source_spec_id'),
            'source_spec_lock_sha256': contract.get('source_spec_lock_sha256'),
            'task_map_entry_sha256': contract.get('task_map_entry_sha256'),
        }),
        'role': role,
        'role_category': category,
        'role_contract': (
            {
                'path': (
                    Path('docs/agent-system/roles') / f'{role}.json'
                ).as_posix(),
                'sha256': sha256_file(
                    ROOT / 'docs' / 'agent-system' / 'roles' / f'{role}.json'
                ),
            }
            if role in ROLE_IDS else None
        ),
        'budget_estimated_tokens': budget,
        'task': {
            'task_id': task_id,
            'title': contract.get('title'),
            'task_folder': task.relative_to(ROOT).as_posix(),
            'brief_path': brief_path.relative_to(ROOT).as_posix(),
            'brief_sha256': sha256_file(brief_path),
            'contract_path': contract_path.relative_to(ROOT).as_posix(),
            'contract_sha256': sha256_file(contract_path),
            'routing_path': (
                (task / 'routing.json').relative_to(ROOT).as_posix()
                if (task / 'routing.json').exists()
                else None
            ),
            'routing': (
                read_json(task / 'routing.json')
                if (task / 'routing.json').exists()
                else None
            ),
            'risk': contract.get('risk', {}),
            'criteria': criteria,
        },
        'execution': (
            (
                read_json(task / 'routing.json')
                .get('role_routes', {})
                .get(role)
            )
            if role in ROLE_IDS and (task / 'routing.json').exists()
            else None
        ),
        'spec': {
            'folder': (
                spec.relative_to(ROOT).as_posix()
                if spec
                else None
            ),
            'task_map_item': task_map_item,
            'depends_on': (
                task_map_item.get('depends_on', [])
                if task_map_item
                else []
            ),
            'requirements': requirements,
            'gaps': select_gaps(spec, requirement_ids),
            'decision_sections': (
                relevant_markdown_sections(
                    spec / 'decisions.md',
                    needles,
                    int(policy.get('decision_excerpt_chars', 5000)),
                )
                if spec
                else []
            ),
            'source_excerpts': (
                source_excerpt(
                    spec / 'source.md',
                    source_refs,
                    int(
                        policy.get(
                            'source_excerpt_chars_per_requirement',
                            1400,
                        )
                    ),
                    int(
                        policy.get(
                            'max_active_spec_sections_per_pass',
                            8,
                        )
                    ),
                )
                if spec
                else []
            ),
        },
        'implementation': {
            'changed_files': changed_file_manifest(task),
        },
        'evidence': {
            'machine': summarize_check_receipt(task),
            'visual_states': summarize_visual(task, contract),
            'failure': failure_summary(task),
        },
        'expansion_policy': {
            'whole_spec_read_requires_reason': bool(
                policy.get('whole_spec_read_requires_reason', True)
            ),
            'whole_repository_read_requires_reason': bool(
                policy.get('whole_repository_read_requires_reason', True)
            ),
            'expansion_log': policy.get(
                'expansion_log',
                'context/expansions.jsonl',
            ),
        },
    }
    pack['context_input_fingerprint'] = semantic_hash({
        key: pack.get(key)
        for key in (
            'session_id', 'generation', 'task_incarnation_id', 'task_id',
            'source_spec_id', 'contract_sha256', 'plan_lock_sha256',
            'routing_sha256', 'source_fingerprint',
        )
    })

    # Role-specific minimization without removing required evidence.
    if category == 'planner':
        pack['implementation']['changed_files'] = []
        pack['evidence'] = {
            'machine': None,
            'visual_states': [],
            'failure': None,
        }
    elif category == 'implementer':
        # Review conclusions are deliberately absent.
        pass
    elif category == 'reviewer':
        pack['task'].pop('brief_sha256', None)
        pack['spec']['source_excerpts'] = []
    elif category == 'adversarial':
        # Do not expose the first review's prose; evidence stays available.
        pack['spec']['source_excerpts'] = []
        pack['implementation']['note'] = (
            'Assess independently; do not read the first reviewer prose.'
        )
    elif category == 'visual':
        pack['spec']['gaps'] = [
            gap
            for gap in pack['spec']['gaps']
            if any(
                rid in requirement_ids
                for rid in gap.get('affected_requirement_ids', [])
            )
        ]
        pack['evidence']['machine'] = None
        pack['evidence']['failure'] = None

    pack, warnings = trim_to_budget(pack, budget)
    pack['warnings'] = warnings
    pack['estimated_tokens'] = estimate_tokens(pack)
    pack['receipt_hash'] = receipt_hash(pack)

    folder = task / policy.get('context_pack_directory', 'context')
    folder.mkdir(parents=True, exist_ok=True)
    json_path = folder / f'{role}.json'
    md_path = folder / f'{role}.md'
    write_json(json_path, pack)
    atomic_write_text(md_path, render_markdown(pack))

    print(json.dumps({
        'task_id': task_id,
        'role': role,
        'estimated_tokens': pack['estimated_tokens'],
        'budget_estimated_tokens': budget,
        'within_budget': pack['estimated_tokens'] <= budget,
        'requirements': len(requirements),
        'source_sections': len(pack['spec']['source_excerpts']),
        'changed_files': len(pack['implementation']['changed_files']),
        'context_json': json_path.relative_to(ROOT).as_posix(),
        'context_md': md_path.relative_to(ROOT).as_posix(),
        'warnings': warnings,
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
