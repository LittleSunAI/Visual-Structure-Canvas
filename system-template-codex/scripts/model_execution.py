from __future__ import annotations

import hashlib
import json
import re
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

try:
    from agentlib import (
        atomic_write_text,
        canonical_json,
        read_json,
        write_json,
    )
except ModuleNotFoundError:  # Imported as scripts.model_execution.
    from scripts.agentlib import (
        atomic_write_text,
        canonical_json,
        read_json,
        write_json,
    )


SCHEMA_VERSION = 2
EXECUTION_MODES = ('agent-routing', 'current-chat-only')
MODELS = ('luna', 'terra', 'sol')
MODEL_IDS = {
    'luna': 'gpt-5.6-luna',
    'terra': 'gpt-5.6-terra',
    'sol': 'gpt-5.6-sol',
}
REASONING_LEVELS = ('low', 'medium', 'high', 'xhigh')
CAPABILITIES = ('readonly', 'workspace', 'visual')
ID_PATTERN = re.compile(r'^[a-z0-9][a-z0-9._-]{0,63}$')
PLAN_PATTERN = re.compile(r'^[a-f0-9]{64}$')
TASK_ID_PATTERN = re.compile(r'^TASK-\d{3,}$')
ESCALATION_REASONS = (
    'REQUIRED_DECISION_OUTSIDE_PACKET',
    'SCOPE_EXPANSION_REQUIRED',
    'CONTRACT_CONFLICT',
    'MISSING_ARCHITECTURAL_DECISION',
    'SECURITY_DECISION_REQUIRED',
    'DATA_MIGRATION_DECISION_REQUIRED',
    'AMBIGUOUS_ACCEPTANCE_CRITERIA',
    'IMPLEMENTATION_PLAN_INVALID',
    'CONTEXT_INSUFFICIENT',
    'UNSUPPORTED_TOOL_REQUIRED',
)


@dataclass(frozen=True)
class RoleSpec:
    role_id: str
    title: str
    capability: str
    purpose: str
    allowed_inputs: tuple[str, ...]
    required_outputs: tuple[str, ...]
    forbidden_actions: tuple[str, ...]


ROLE_SPECS: tuple[RoleSpec, ...] = (
    RoleSpec(
        'task_intake', 'Первичный разбор задания', 'readonly',
        'Build a source-anchored intake packet without deciding architecture.',
        ('user request', 'source brief', 'active workflow state'),
        ('goal', 'constraints', 'deliverables', 'source anchors', 'packet hash'),
        ('edit product code', 'make architecture decisions'),
    ),
    RoleSpec(
        'requirements_analysis', 'Анализ требований', 'readonly',
        'Extract requirements, criteria, contradictions, gaps and decisions.',
        ('intake packet', 'source brief'),
        ('requirement map', 'acceptance criteria', 'gaps', 'decisions needed'),
        ('edit product code', 'select implementation files'),
    ),
    RoleSpec(
        'context_inventory', 'Поиск файлов и инвентаризация', 'readonly',
        'Find relevant paths, symbols, usages, configuration and tests.',
        ('requirements', 'allowed search scope'),
        ('reviewed areas', 'relevant paths', 'anchors', 'unreviewed areas'),
        ('make architecture decisions', 'bulk-load unrelated repository data'),
    ),
    RoleSpec(
        'context_analysis', 'Анализ связей и контекста', 'readonly',
        'Trace execution paths, dependencies, data flow and integration points.',
        ('inventory', 'requirements'),
        ('system map', 'dependency map', 'affected surfaces', 'unresolved facts'),
        ('edit product code', 'treat assumptions as facts'),
    ),
    RoleSpec(
        'context_completeness', 'Проверка полноты контекста', 'readonly',
        'Independently verify that decision-critical context is complete.',
        ('requirements', 'inventory', 'system map', 'tests'),
        ('completeness receipt', 'evidence list', 'expansion questions'),
        ('edit product code', 'approve incomplete critical paths'),
    ),
    RoleSpec(
        'decision_owner', 'Принятие решения', 'readonly',
        'Own the technical decision and architecture boundaries.',
        ('requirements', 'complete context', 'gaps'),
        ('decision artifact', 'contract changes', 'source and context hashes'),
        ('edit product code', 'silently change requirements'),
    ),
    RoleSpec(
        'change_planning', 'Планирование изменений', 'readonly',
        'Turn the locked decision into file, step and verification packets.',
        ('decision artifact', 'requirements', 'system map'),
        ('implementation plan', 'packets', 'checks', 'forbidden scope'),
        ('edit product code', 're-decide architecture'),
    ),
    RoleSpec(
        'mechanical_implementation', 'Простые изменения', 'workspace',
        'Apply exact repetitive edits from a locked packet.',
        ('locked packet', 'allowed files', 'criteria'),
        ('changed-file manifest', 'targeted check results', 'deviations'),
        ('change architecture', 'expand scope', 'change locked contract'),
    ),
    RoleSpec(
        'standard_implementation', 'Обычная реализация', 'workspace',
        'Implement ordinary related multi-file work within a locked plan.',
        ('locked packet', 'direct dependencies', 'criteria'),
        ('changed-file manifest', 'targeted check results', 'deviations'),
        ('change locked contract', 'expand scope without escalation'),
    ),
    RoleSpec(
        'complex_implementation', 'Сложная реализация', 'workspace',
        'Implement architecture, security, migration or control-plane changes.',
        ('locked decision', 'complete context packet', 'criteria'),
        ('changed-file manifest', 'check evidence', 'blockers'),
        ('silently change architecture', 'weaken criteria', 'change contract'),
    ),
    RoleSpec(
        'test_analysis', 'Запуск и анализ тестов', 'workspace',
        'Run allowed checks and classify real product versus environment failures.',
        ('check policy', 'changed files', 'criteria'),
        ('full logs', 'receipts', 'failure classification', 'repair packet'),
        ('invent passing evidence', 'skip required checks', 'expand scope'),
    ),
    RoleSpec(
        'technical_review', 'Technical Review', 'readonly',
        'Review the diff, contract, regression risk, tests and scope.',
        ('locked contract', 'changed files', 'machine evidence'),
        ('review verdict', 'criteria verdicts', 'findings'),
        ('edit product code', 'trust implementer prose over evidence'),
    ),
    RoleSpec(
        'adversarial_review', 'Adversarial Review', 'readonly',
        'Search independently for bypasses, unsafe assumptions and missed cases.',
        ('locked contract', 'diff', 'fresh evidence summary'),
        ('severity findings', 'reproduction paths', 'verdict'),
        ('edit product code', 'read first reviewer conclusions'),
    ),
    RoleSpec(
        'visual_review', 'Visual Review', 'visual',
        'Inspect real image evidence, states, viewports, dimensions and hashes.',
        ('visual criteria', 'reference images', 'actual images'),
        ('image paths', 'dimensions', 'hashes', 'visual verdict'),
        ('edit product source', 'approve from HTML, DOM or prose'),
    ),
    RoleSpec(
        'final_verification', 'Final Verification', 'readonly',
        'Validate locks, routes, receipts, evidence freshness and every criterion.',
        ('locks', 'route', 'runtime receipts', 'checks', 'reviews', 'evidence'),
        ('machine-readable final verdict', 'criterion results', 'blockers'),
        ('edit product code', 'invent missing artifacts', 'weaken criteria'),
    ),
)
ROLE_IDS = tuple(item.role_id for item in ROLE_SPECS)
ROLE_BY_ID = {item.role_id: item for item in ROLE_SPECS}


SIMPLE_PAIRS = (
    ('medium',), ('high',), ('low',), ('medium',), ('high',),
    ('high',), ('high',), ('medium',), ('high',), ('xhigh',),
    ('medium',), ('high',), ('xhigh',), ('high',), ('high',),
)
ORDINARY_MODELS = (
    'terra', 'terra', 'luna', 'terra', 'terra',
    'terra', 'terra', 'luna', 'terra', 'terra',
    'terra', 'terra', 'terra', 'terra', 'terra',
)
ORDINARY_REASONING = (
    'high', 'high', 'medium', 'high', 'high',
    'high', 'high', 'medium', 'high', 'xhigh',
    'medium', 'high', 'xhigh', 'high', 'high',
)
COMPLEX_MODELS = (
    'sol', 'sol', 'terra', 'terra', 'sol',
    'sol', 'sol', 'terra', 'terra', 'sol',
    'terra', 'sol', 'sol', 'sol', 'sol',
)
COMPLEX_REASONING = (
    'high', 'high', 'high', 'xhigh', 'high',
    'xhigh', 'high', 'medium', 'high', 'high',
    'high', 'high', 'xhigh', 'high', 'xhigh',
)


def _roles(models: tuple[str, ...], reasoning: tuple[str, ...]) -> dict:
    return {
        role_id: {'model': model, 'reasoning': effort}
        for role_id, model, effort in zip(ROLE_IDS, models, reasoning)
    }


BUILTIN_TEMPLATES = {
    'simple': {
        'id': 'builtin-simple',
        'name': 'Простой',
        'builtin': True,
        'roles': _roles(
            tuple('luna' for _ in ROLE_IDS),
            tuple(item[0] for item in SIMPLE_PAIRS),
        ),
        'escalation': {
            'enabled': False, 'ceiling': 'sol', 'max_hops': 2,
            'preserve_reasoning': True,
        },
    },
    'ordinary': {
        'id': 'builtin-ordinary',
        'name': 'Обычный',
        'builtin': True,
        'roles': _roles(ORDINARY_MODELS, ORDINARY_REASONING),
        'escalation': {
            'enabled': True, 'ceiling': 'terra', 'max_hops': 1,
            'preserve_reasoning': True,
        },
    },
    'complex': {
        'id': 'builtin-complex',
        'name': 'Сложный',
        'builtin': True,
        'roles': _roles(COMPLEX_MODELS, COMPLEX_REASONING),
        'escalation': {
            'enabled': True, 'ceiling': 'sol', 'max_hops': 2,
            'preserve_reasoning': True,
        },
    },
}
BUILTIN_BY_ID = {
    value['id']: {'template': key, **value}
    for key, value in BUILTIN_TEMPLATES.items()
}


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def semantic_hash(value: Any) -> str:
    return hashlib.sha256(canonical_json(value)).hexdigest()


def validate_id(value: object, field: str) -> str:
    text = str(value or '')
    if not ID_PATTERN.fullmatch(text):
        raise ValueError(f'{field} must match {ID_PATTERN.pattern}')
    return text


def validate_pair(value: object, field: str) -> dict:
    if not isinstance(value, dict):
        raise ValueError(f'{field} must be an object')
    model = str(value.get('model', ''))
    reasoning = str(value.get('reasoning', ''))
    if model not in MODELS:
        raise ValueError(f'{field}.model must be one of {MODELS}')
    if reasoning not in REASONING_LEVELS:
        raise ValueError(
            f'{field}.reasoning must be one of {REASONING_LEVELS}'
        )
    return {'model': model, 'reasoning': reasoning}


def validate_profile(
    profile: object,
    *,
    require_complete: bool = True,
    allow_unknown_roles: bool = False,
) -> dict:
    if not isinstance(profile, dict):
        raise ValueError('profile must be an object')
    result = deepcopy(profile)
    if 'id' in result:
        result['id'] = validate_id(result['id'], 'profile.id')
    if not str(result.get('name', '')).strip():
        raise ValueError('profile.name is required')
    roles = result.get('roles')
    if not isinstance(roles, dict):
        raise ValueError('profile.roles must be an object')
    unknown = sorted(set(roles) - set(ROLE_IDS))
    if unknown and not allow_unknown_roles:
        raise ValueError(f'unknown profile roles: {unknown}')
    if require_complete:
        missing = sorted(set(ROLE_IDS) - set(roles))
        if missing:
            raise ValueError(f'profile is missing roles: {missing}')
    result['roles'] = {
        role_id: validate_pair(pair, f'profile.roles.{role_id}')
        for role_id, pair in roles.items()
    }
    if 'base_template' in result and result['base_template'] not in {
        *BUILTIN_TEMPLATES, None,
    }:
        raise ValueError('profile.base_template is invalid')
    return result


def profile_hash(profile: dict) -> str:
    stable = {
        key: profile.get(key)
        for key in ('id', 'name', 'base_template', 'roles')
        if key in profile
    }
    return semantic_hash(stable)


def default_model_execution() -> dict:
    return {
        'schema_version': SCHEMA_VERSION,
        'execution_mode': 'agent-routing',
        'active_template': 'complex',
        'active_profile_id': 'builtin-complex',
        'project_override': {},
        'custom_profiles': {},
        'task_type_assignments': {},
        'task_overrides': {},
        'global_default_snapshot': None,
        'escalation': deepcopy(BUILTIN_TEMPLATES['complex']['escalation']),
        'history_file': 'docs/model-policy/history.jsonl',
    }


def _legacy_full_sol_profile() -> dict:
    roles = deepcopy(BUILTIN_TEMPLATES['complex']['roles'])
    for pair in roles.values():
        pair['model'] = 'sol'
    return {
        'id': 'legacy-full-sol',
        'name': 'Legacy Full Sol',
        'base_template': 'complex',
        'description': 'Migrated from execution_profile=full-sol.',
        'roles': roles,
    }


def compatibility_projection(model_execution: dict) -> dict:
    return {
        'selection': (
            'current-chat-only'
            if model_execution.get('execution_mode') == 'current-chat-only'
            else 'codex-custom-agent-routing'
        ),
        'execution_mode': model_execution.get('execution_mode'),
        'active_profile_id': model_execution.get('active_profile_id'),
        'source_of_truth': 'model_execution',
        'fallback_direction': 'upward-only',
        'record_observed_model_when_available': True,
        'do_not_claim_cross_model_review_without_evidence': True,
    }


def migrate_config(config: dict) -> tuple[dict, dict]:
    before = deepcopy(config)
    migrated = deepcopy(config)
    existing = migrated.get('model_execution')
    model_execution = (
        deepcopy(existing) if isinstance(existing, dict)
        else default_model_execution()
    )
    defaults = default_model_execution()
    for key, value in defaults.items():
        model_execution.setdefault(key, deepcopy(value))

    changes: list[dict] = []
    if before.get('single_model') is True:
        if model_execution.get('execution_mode') != 'current-chat-only':
            changes.append({
                'field': 'single_model',
                'old': True,
                'new': 'execution_mode=current-chat-only',
            })
        model_execution['execution_mode'] = 'current-chat-only'

    if (
        before.get('execution_profile') == 'full-sol'
        and 'legacy-full-sol'
        not in model_execution.setdefault('custom_profiles', {})
    ):
        model_execution['custom_profiles']['legacy-full-sol'] = (
            _legacy_full_sol_profile()
        )
        model_execution['active_template'] = 'custom'
        model_execution['active_profile_id'] = 'legacy-full-sol'
        changes.append({
            'field': 'execution_profile',
            'old': 'full-sol',
            'new': 'profile=legacy-full-sol',
        })

    validate_model_execution(model_execution)
    migrated['model_execution'] = model_execution
    migrated['single_model'] = (
        model_execution['execution_mode'] == 'current-chat-only'
    )
    migrated.setdefault('execution_profile', 'smart')
    projection = compatibility_projection(model_execution)
    legacy_policy = migrated.get('model_policy')
    if not isinstance(legacy_policy, dict):
        legacy_policy = {}
    legacy_policy.update(projection)
    migrated['model_policy'] = legacy_policy
    migrated['version'] = max(int(migrated.get('version', 0)), 12)
    receipt = {
        'schema_version': 1,
        'old_config_sha256': semantic_hash(before),
        'new_config_sha256': semantic_hash(migrated),
        'changes': changes,
        'compatibility_projection': projection,
    }
    return migrated, receipt


def validate_escalation(value: object) -> dict:
    if not isinstance(value, dict):
        raise ValueError('escalation must be an object')
    result = deepcopy(value)
    result['enabled'] = bool(result.get('enabled', False))
    ceiling = str(result.get('ceiling', 'sol'))
    if ceiling not in MODELS:
        raise ValueError('escalation.ceiling is invalid')
    result['ceiling'] = ceiling
    max_hops = int(result.get('max_hops', 2))
    if max_hops not in {0, 1, 2}:
        raise ValueError('escalation.max_hops must be 0, 1 or 2')
    result['max_hops'] = max_hops
    if result.get('preserve_reasoning') is not True:
        raise ValueError('escalation.preserve_reasoning must be true')
    return result


def validate_model_execution(value: object) -> dict:
    if not isinstance(value, dict):
        raise ValueError('model_execution must be an object')
    result = deepcopy(value)
    if int(result.get('schema_version', 0)) != SCHEMA_VERSION:
        raise ValueError(f'model_execution.schema_version must be {SCHEMA_VERSION}')
    if result.get('execution_mode') not in EXECUTION_MODES:
        raise ValueError('model_execution.execution_mode is invalid')
    active_template = result.get('active_template')
    if active_template not in {*BUILTIN_TEMPLATES, 'custom'}:
        raise ValueError('model_execution.active_template is invalid')
    validate_id(result.get('active_profile_id'), 'active_profile_id')
    custom = result.get('custom_profiles', {})
    if not isinstance(custom, dict):
        raise ValueError('custom_profiles must be an object')
    for profile_id, profile in custom.items():
        validate_id(profile_id, 'custom profile key')
        validated = validate_profile(profile)
        if validated.get('id') != profile_id:
            raise ValueError(f'custom profile {profile_id} has mismatched id')
    for field in ('task_type_assignments', 'task_overrides'):
        if not isinstance(result.get(field, {}), dict):
            raise ValueError(f'{field} must be an object')
    history_file = str(result.get('history_file', ''))
    if (
        not history_file.startswith('docs/model-policy/')
        or '..' in Path(history_file).parts
        or Path(history_file).is_absolute()
    ):
        raise ValueError('history_file must be project-relative under docs/model-policy')
    validate_escalation(result.get('escalation', {}))
    return result


def _profile_from_ref(model_execution: dict, profile_id: str) -> dict:
    if profile_id in BUILTIN_BY_ID:
        return deepcopy(BUILTIN_BY_ID[profile_id])
    custom = model_execution.get('custom_profiles', {})
    if profile_id in custom:
        return validate_profile(custom[profile_id])
    raise ValueError(f'unknown profile: {profile_id}')


def _apply_role_override(profile: dict, override: object) -> dict:
    if not isinstance(override, dict):
        return profile
    roles = override.get('roles')
    if not isinstance(roles, dict):
        return profile
    merged = deepcopy(profile)
    for role_id, pair in roles.items():
        if role_id not in ROLE_BY_ID:
            raise ValueError(f'unknown role override: {role_id}')
        merged['roles'][role_id] = validate_pair(
            pair, f'override.roles.{role_id}'
        )
    return validate_profile(merged)


def _scope_choice(
    model_execution: dict,
    *,
    task_id: str | None,
    task_type: str | None,
) -> tuple[str, str, dict | None]:
    task_override = (
        model_execution.get('task_overrides', {}).get(task_id)
        if task_id else None
    )
    if isinstance(task_override, dict):
        profile_id = task_override.get('profile_id')
        return (
            str(
                profile_id
                or model_execution.get('active_profile_id')
                or 'builtin-ordinary'
            ),
            'task',
            task_override,
        )

    assignment = (
        model_execution.get('task_type_assignments', {}).get(task_type)
        if task_type else None
    )
    if isinstance(assignment, str):
        return assignment, 'task-type', None
    if isinstance(assignment, dict) and assignment.get('profile_id'):
        return str(assignment['profile_id']), 'task-type', assignment
    if isinstance(assignment, dict):
        return (
            str(
                model_execution.get('active_profile_id')
                or 'builtin-ordinary'
            ),
            'task-type',
            assignment,
        )

    project_id = model_execution.get('active_profile_id')
    if project_id:
        layer = model_execution.get('project_override')
        return (
            str(project_id),
            'project',
            layer if isinstance(layer, dict) and layer else None,
        )

    snapshot = model_execution.get('global_default_snapshot')
    if isinstance(snapshot, dict) and snapshot.get('id'):
        return str(snapshot['id']), 'global-default-snapshot', snapshot
    return 'builtin-ordinary', 'builtin-default', None


def escalation_chain(model: str, settings: dict) -> list[str]:
    settings = validate_escalation(settings)
    if not settings['enabled'] or settings['max_hops'] == 0:
        return []
    current = MODELS.index(model)
    ceiling = MODELS.index(settings['ceiling'])
    if current >= ceiling:
        return []
    return list(MODELS[current + 1:min(
        ceiling + 1, current + settings['max_hops'] + 1
    )])


def slot_name(capability: str, model: str, reasoning: str) -> str:
    if capability not in CAPABILITIES:
        raise ValueError(f'unsupported capability: {capability}')
    validate_pair(
        {'model': model, 'reasoning': reasoning},
        'execution slot',
    )
    return f'{capability}_{model}_{reasoning}'


def resolve_effective(
    config: dict,
    *,
    task_id: str | None = None,
    task_type: str | None = None,
) -> dict:
    migrated, _ = migrate_config(config)
    model_execution = migrated['model_execution']
    task_override = (
        model_execution.get('task_overrides', {}).get(task_id, {})
        if task_id else {}
    )
    execution_mode = (
        task_override.get('execution_mode')
        if isinstance(task_override, dict)
        else None
    ) or model_execution['execution_mode']
    if execution_mode not in EXECUTION_MODES:
        raise ValueError('effective execution_mode is invalid')

    if execution_mode == 'current-chat-only':
        routes = {
            role_id: {
                'model': None,
                'reasoning': None,
                'capability': ROLE_BY_ID[role_id].capability,
                'execution_slot': None,
                'executor': 'root-session',
                'allowed_escalation': [],
            }
            for role_id in ROLE_IDS
        }
        return {
            'execution_mode': execution_mode,
            'effective_profile': None,
            'role_routes': routes,
            'escalation': deepcopy(model_execution['escalation']),
        }

    profile_id, source, layer = _scope_choice(
        model_execution, task_id=task_id, task_type=task_type
    )
    if source == 'global-default-snapshot':
        profile = validate_profile(layer)
    else:
        profile = _profile_from_ref(model_execution, profile_id)
    profile = _apply_role_override(profile, layer)
    settings = deepcopy(model_execution['escalation'])
    if isinstance(layer, dict) and isinstance(layer.get('escalation'), dict):
        settings.update(layer['escalation'])
    settings = validate_escalation(settings)
    effective = {
        'profile_id': profile['id'],
        'profile_hash': profile_hash(profile),
        'source': source,
        'roles': deepcopy(profile['roles']),
    }
    routes = {}
    for role_id, pair in profile['roles'].items():
        capability = ROLE_BY_ID[role_id].capability
        routes[role_id] = {
            **pair,
            'model_id': MODEL_IDS[pair['model']],
            'capability': capability,
            'execution_slot': slot_name(
                capability, pair['model'], pair['reasoning']
            ),
            'executor': 'custom-agent',
            'allowed_escalation': [
                {
                    'model': candidate,
                    'model_id': MODEL_IDS[candidate],
                    'reasoning': pair['reasoning'],
                    'execution_slot': slot_name(
                        capability, candidate, pair['reasoning']
                    ),
                }
                for candidate in escalation_chain(pair['model'], settings)
            ],
        }
    return {
        'execution_mode': execution_mode,
        'effective_profile': effective,
        'role_routes': routes,
        'escalation': settings,
    }


def validate_escalation_request(value: object) -> dict:
    if not isinstance(value, dict):
        raise ValueError('escalation request must be an object')
    reason = str(value.get('reason_code', ''))
    if reason not in ESCALATION_REASONS:
        raise ValueError('invalid escalation reason_code')
    facts = value.get('facts')
    criteria = value.get('affected_criteria')
    safe_state = value.get('safe_continuation_state')
    if not isinstance(facts, list) or not facts:
        raise ValueError('escalation facts are required')
    if not isinstance(criteria, list):
        raise ValueError('affected_criteria must be a list')
    if not isinstance(safe_state, dict):
        raise ValueError('safe_continuation_state must be an object')
    return deepcopy(value)


def role_contract(role_id: str) -> dict:
    spec = ROLE_BY_ID.get(role_id)
    if spec is None:
        raise ValueError(f'unknown role: {role_id}')
    contract = {
        'schema_version': 1,
        'role_id': spec.role_id,
        'title': spec.title,
        'purpose': spec.purpose,
        'capability': spec.capability,
        'allowed_inputs': list(spec.allowed_inputs),
        'required_outputs': list(spec.required_outputs),
        'forbidden_actions': list(spec.forbidden_actions),
        'escalation_reason_codes': list(ESCALATION_REASONS),
        'receipt_required_fields': [
            'execution_mode',
            'role_id',
            'role_contract_sha256',
            'configured_model',
            'configured_reasoning',
            'selected_execution_slot',
            'receiver_thread_id',
            'actual_model_observed',
            'attempts',
            'escalation_chain',
            'input_packet_sha256',
            'output_artifact_sha256',
        ],
    }
    contract['contract_sha256'] = semantic_hash(contract)
    return contract


def config_revision(config: dict) -> str:
    return semantic_hash(config)


def history_append(root: Path, model_execution: dict, row: dict) -> None:
    relative = Path(model_execution['history_file'])
    path = root / relative
    existing = path.read_text(encoding='utf-8') if path.exists() else ''
    line = json.dumps(row, ensure_ascii=False, sort_keys=True)
    atomic_write_text(path, existing + line + '\n')


def preview_path(root: Path, plan_id: str) -> Path:
    if not PLAN_PATTERN.fullmatch(plan_id):
        raise ValueError('invalid plan id')
    return root / 'artifacts' / 'model-execution' / 'previews' / f'{plan_id}.json'


def create_preview(root: Path, payload: dict) -> dict:
    config_path = root / 'agent-system.config.json'
    config = read_json(config_path)
    validate_change(payload)
    stable = {
        'base_revision': config_revision(config),
        'payload': payload,
    }
    plan_id = semantic_hash(stable)
    before = resolve_effective(
        config,
        task_id=payload.get('target') if payload.get('scope') == 'task' else None,
        task_type=(
            payload.get('target')
            if payload.get('scope') == 'task-type' else None
        ),
    )
    candidate = candidate_config(config, payload)
    after = resolve_effective(
        candidate,
        task_id=payload.get('target') if payload.get('scope') == 'task' else None,
        task_type=(
            payload.get('target')
            if payload.get('scope') == 'task-type' else None
        ),
    )
    result = {
        'schema_version': 1,
        'plan_id': plan_id,
        'source_revision': stable['base_revision'],
        'payload_sha256': semantic_hash(payload),
        'payload': deepcopy(payload),
        'effective_before': before,
        'effective_after': after,
        'effective_diff': {
            'execution_mode': {
                'before': before.get('execution_mode'),
                'after': after.get('execution_mode'),
            },
            'profile_id': {
                'before': (
                    (before.get('effective_profile') or {}).get('profile_id')
                ),
                'after': (
                    (after.get('effective_profile') or {}).get('profile_id')
                ),
            },
            'profile_hash': {
                'before': (
                    (before.get('effective_profile') or {}).get('profile_hash')
                ),
                'after': (
                    (after.get('effective_profile') or {}).get('profile_hash')
                ),
            },
        },
    }
    write_json(preview_path(root, plan_id), result)
    return result


def validate_change(payload: object) -> dict:
    if not isinstance(payload, dict):
        raise ValueError('change payload must be an object')
    action = payload.get('action', 'apply')
    if action not in {'apply', 'reset'}:
        raise ValueError('action must be apply or reset')
    scope = payload.get('scope')
    if scope not in {'project', 'task-type', 'task'}:
        raise ValueError('scope is invalid')
    if scope == 'task':
        if not TASK_ID_PATTERN.fullmatch(str(payload.get('target', ''))):
            raise ValueError('task target must match TASK-XXX')
    elif scope == 'task-type':
        validate_id(payload.get('target'), 'target')
    if action == 'apply':
        if 'profile_id' in payload:
            validate_id(payload['profile_id'], 'profile_id')
        if 'execution_mode' in payload and payload['execution_mode'] not in EXECUTION_MODES:
            raise ValueError('execution_mode is invalid')
        if not any(
            key in payload
            for key in ('profile_id', 'execution_mode', 'roles', 'escalation')
        ):
            raise ValueError('apply payload has no changes')
        if 'roles' in payload:
            _apply_role_override(
                {
                    'id': 'validation',
                    'name': 'validation',
                    'roles': deepcopy(BUILTIN_TEMPLATES['ordinary']['roles']),
                },
                {'roles': payload['roles']},
            )
        if 'escalation' in payload:
            base = deepcopy(default_model_execution()['escalation'])
            base.update(payload['escalation'])
            validate_escalation(base)
    return deepcopy(payload)


def candidate_config(config: dict, payload: dict) -> dict:
    payload = validate_change(payload)
    candidate, _ = migrate_config(config)
    model_execution = candidate['model_execution']
    scope = payload['scope']
    action = payload.get('action', 'apply')
    target = payload.get('target')
    if scope == 'project':
        if action == 'reset':
            model_execution['execution_mode'] = 'agent-routing'
            model_execution['active_template'] = 'ordinary'
            model_execution['active_profile_id'] = 'builtin-ordinary'
            model_execution['project_override'] = {}
            model_execution['escalation'] = deepcopy(
                BUILTIN_TEMPLATES['ordinary']['escalation']
            )
        else:
            if 'execution_mode' in payload:
                model_execution['execution_mode'] = payload['execution_mode']
            if 'profile_id' in payload:
                _profile_from_ref(model_execution, payload['profile_id'])
                model_execution['active_profile_id'] = payload['profile_id']
                model_execution['active_template'] = (
                    BUILTIN_BY_ID.get(payload['profile_id'], {})
                    .get('template', 'custom')
                )
                model_execution['project_override'] = {}
            if 'roles' in payload:
                model_execution['project_override'] = {
                    'roles': deepcopy(payload['roles'])
                }
            if 'escalation' in payload:
                model_execution['escalation'].update(payload['escalation'])
                model_execution['escalation'] = validate_escalation(
                    model_execution['escalation']
                )
    else:
        field = (
            'task_type_assignments'
            if scope == 'task-type' else 'task_overrides'
        )
        entries = model_execution.setdefault(field, {})
        if action == 'reset':
            entries.pop(target, None)
        else:
            current = entries.get(target, {})
            if not isinstance(current, dict):
                current = {'profile_id': current}
            for key in ('profile_id', 'execution_mode', 'roles', 'escalation'):
                if key in payload:
                    current[key] = deepcopy(payload[key])
            if current.get('profile_id'):
                _profile_from_ref(model_execution, current['profile_id'])
            entries[target] = current
    validate_model_execution(model_execution)
    return candidate


def _task_locked(root: Path, task_id: str) -> tuple[bool, str | None]:
    for parent in ('active', 'completed'):
        folder = root / 'docs' / 'tasks' / parent / task_id
        lock = folder / 'lock.json'
        route = folder / 'routing.json'
        if lock.is_file():
            route_hash = hashlib.sha256(route.read_bytes()).hexdigest() if route.is_file() else None
            return True, route_hash
    return False, None


def apply_preview(root: Path, plan_id: str) -> dict:
    plan = read_json(preview_path(root, plan_id))
    config_path = root / 'agent-system.config.json'
    config = read_json(config_path)
    if plan.get('source_revision') != config_revision(config):
        raise ValueError('stale preview: source revision changed')
    payload = validate_change(plan.get('payload'))
    migrated, _ = migrate_config(config)
    model_execution = migrated['model_execution']
    action = payload.get('action', 'apply')
    scope = payload['scope']
    target = payload.get('target')

    if scope == 'project':
        if action == 'reset':
            model_execution['execution_mode'] = 'agent-routing'
            model_execution['active_template'] = 'ordinary'
            model_execution['active_profile_id'] = 'builtin-ordinary'
            model_execution['project_override'] = {}
            model_execution['escalation'] = deepcopy(
                BUILTIN_TEMPLATES['ordinary']['escalation']
            )
        else:
            if 'execution_mode' in payload:
                model_execution['execution_mode'] = payload['execution_mode']
            if 'profile_id' in payload:
                _profile_from_ref(model_execution, payload['profile_id'])
                model_execution['active_profile_id'] = payload['profile_id']
                model_execution['active_template'] = (
                    BUILTIN_BY_ID.get(payload['profile_id'], {})
                    .get('template', 'custom')
                )
                model_execution['project_override'] = {}
            if 'roles' in payload:
                model_execution['project_override'] = {
                    'roles': deepcopy(payload['roles'])
                }
            if 'escalation' in payload:
                model_execution['escalation'].update(payload['escalation'])
                model_execution['escalation'] = validate_escalation(
                    model_execution['escalation']
                )
    else:
        field = (
            'task_type_assignments'
            if scope == 'task-type' else 'task_overrides'
        )
        entries = model_execution.setdefault(field, {})
        if action == 'reset':
            entries.pop(target, None)
        else:
            current = entries.get(target, {})
            if not isinstance(current, dict):
                current = {'profile_id': current}
            for key in ('profile_id', 'execution_mode', 'roles', 'escalation'):
                if key in payload:
                    current[key] = deepcopy(payload[key])
            if current.get('profile_id'):
                _profile_from_ref(model_execution, current['profile_id'])
            if scope == 'task':
                locked, route_hash = _task_locked(root, target)
                if locked:
                    current['pending_reroute'] = True
                    current['locked_routing_sha256'] = route_hash
                    current['evidence_stale'] = False
            entries[target] = current

    validate_model_execution(model_execution)
    migrated['model_execution'] = model_execution
    migrated['single_model'] = (
        model_execution['execution_mode'] == 'current-chat-only'
    )
    migrated['model_policy'].update(compatibility_projection(model_execution))
    write_json(config_path, migrated)
    effective = resolve_effective(
        migrated,
        task_id=target if scope == 'task' else None,
        task_type=target if scope == 'task-type' else None,
    )
    receipt = {
        'schema_version': 1,
        'applied_at': utc_now(),
        'plan_id': plan_id,
        'source_revision': plan['source_revision'],
        'new_revision': config_revision(migrated),
        'scope': scope,
        'target': target,
        'action': action,
        'payload_sha256': plan['payload_sha256'],
        'effective_profile_hash': (
            effective.get('effective_profile') or {}
        ).get('profile_hash'),
    }
    history_append(root, model_execution, receipt)
    return {'receipt': receipt, 'effective': effective}


def save_profile(root: Path, profile: dict, *, replace: bool = False) -> dict:
    validated = validate_profile(profile)
    profile_id = validated['id']
    if profile_id in BUILTIN_BY_ID:
        raise ValueError('built-in profiles cannot be overwritten')
    config_path = root / 'agent-system.config.json'
    config, _ = migrate_config(read_json(config_path))
    profiles = config['model_execution']['custom_profiles']
    if profile_id in profiles and not replace:
        raise ValueError('profile already exists')
    profiles[profile_id] = validated
    write_json(config_path, config)
    receipt = {
        'schema_version': 1,
        'event': 'profile-saved',
        'recorded_at': utc_now(),
        'profile_id': profile_id,
        'profile_hash': profile_hash(validated),
        'applied': False,
    }
    history_append(root, config['model_execution'], receipt)
    return receipt


def delete_profile(root: Path, profile_id: str) -> dict:
    validate_id(profile_id, 'profile_id')
    if profile_id in BUILTIN_BY_ID:
        raise ValueError('built-in profiles cannot be deleted')
    config_path = root / 'agent-system.config.json'
    config, _ = migrate_config(read_json(config_path))
    model_execution = config['model_execution']
    if model_execution.get('active_profile_id') == profile_id:
        raise ValueError('active profile cannot be deleted')
    referenced = []
    for field in ('task_type_assignments', 'task_overrides'):
        for target, value in model_execution.get(field, {}).items():
            selected = value if isinstance(value, str) else value.get('profile_id')
            if selected == profile_id:
                referenced.append(f'{field}:{target}')
    if referenced:
        raise ValueError(f'profile is referenced by {referenced}')
    if profile_id not in model_execution['custom_profiles']:
        raise ValueError('profile does not exist')
    del model_execution['custom_profiles'][profile_id]
    write_json(config_path, config)
    receipt = {
        'schema_version': 1,
        'event': 'profile-deleted',
        'recorded_at': utc_now(),
        'profile_id': profile_id,
    }
    history_append(root, model_execution, receipt)
    return receipt


def build_runtime_receipt(
    *,
    route: dict,
    role_id: str,
    role_contract_sha256: str,
    input_packet_sha256: str,
    output_artifact_sha256: str,
    attempts: list[dict],
    actual_model_observed: str | None = None,
) -> dict:
    if role_id not in ROLE_BY_ID:
        raise ValueError('unknown runtime role')
    role_route = route.get('role_routes', {}).get(role_id)
    if not isinstance(role_route, dict):
        raise ValueError('route has no requested role')
    mode = route.get('execution_mode')
    if mode not in EXECUTION_MODES:
        raise ValueError('route execution_mode is invalid')
    selected = attempts[-1] if attempts else {}
    receiver = selected.get('receiver_thread_id')
    if mode == 'agent-routing' and not receiver:
        raise ValueError('agent-routing receipt requires receiver_thread_id')
    if mode == 'current-chat-only' and receiver is not None:
        raise ValueError('current-chat-only receiver_thread_id must be null')
    if actual_model_observed is not None and not selected.get('runtime_observed'):
        raise ValueError('actual model requires runtime metadata evidence')
    independence = None
    if role_id in {'technical_review', 'adversarial_review', 'visual_review'}:
        independence = (
            'separate-thread'
            if mode == 'agent-routing' else 'single-session'
        )
    receipt = {
        'schema_version': 2,
        'execution_mode': mode,
        'executor': (
            'custom-agent' if mode == 'agent-routing' else 'root-session'
        ),
        'role_id': role_id,
        'role_contract_sha256': role_contract_sha256,
        'configured_model': role_route.get('model'),
        'configured_reasoning': role_route.get('reasoning'),
        'selected_execution_slot': selected.get(
            'execution_slot', selected.get('agent_name')
        ),
        'receiver_thread_id': receiver,
        'actual_model_observed': actual_model_observed,
        'attempts': deepcopy(attempts),
        'escalation_chain': [
            item.get('model') for item in attempts[1:]
        ],
        'input_packet_sha256': input_packet_sha256,
        'output_artifact_sha256': output_artifact_sha256,
    }
    if independence is not None:
        receipt['independence'] = independence
    receipt['receipt_hash'] = semantic_hash(receipt)
    return receipt
