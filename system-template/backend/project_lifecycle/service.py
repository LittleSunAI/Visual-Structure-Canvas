from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

from scripts.lifecyclelib import (
    LifecycleError,
    apply_plan,
    apply_rollback_plan,
    canonical_project,
    create_package_plan,
    create_rollback_plan,
    create_task_cleanup_plan,
    create_workflow_reset_plan,
    inspect_project,
    utc_now,
)


class ProjectLifecycleService:
    """Framework-neutral lifecycle service shared by API and host adapters."""

    def __init__(self, package_root: Path):
        self.package_root = canonical_project(package_root)
        self.active_project: Path | None = None
        self.read_only = False
        self._plans: dict[str, dict] = {}
        self._recent: dict[str, dict] = {}

    def inspect(self, folder: str | Path) -> dict:
        return inspect_project(Path(folder), self.package_root)

    def open(self, folder: str | Path, *, read_only: bool = False) -> dict:
        inspection = self.inspect(folder)
        if inspection.get('status') == 'UNSAFE_PATH':
            raise LifecycleError('UNSAFE_PATH', 'Unsafe project cannot be opened')
        self.active_project = canonical_project(folder)
        self.read_only = bool(read_only)
        identifier = hashlib.sha256(
            str(self.active_project).casefold().encode('utf-8')
        ).hexdigest()[:24]
        self._recent[identifier] = {
            'id': identifier,
            'display_name': self.active_project.name,
            'canonical_path': str(self.active_project),
            'last_opened_at': utc_now(),
            'last_observed_status': inspection.get('status'),
        }
        history = self.project_card().get('history', [])
        return {
            **inspection,
            'opened': True,
            'read_only': self.read_only,
            'recent_id': identifier,
            'history': history,
        }

    def recent(self) -> list[dict]:
        return sorted(
            self._recent.values(),
            key=lambda row: row['last_opened_at'],
            reverse=True,
        )

    def remove_recent(self, identifier: str) -> dict:
        removed = self._recent.pop(identifier, None)
        return {'removed': bool(removed), 'project_changed': False}

    def _root(self) -> Path:
        if self.active_project is None:
            raise LifecycleError('NO_ACTIVE_PROJECT', 'Open a project first')
        return self.active_project

    def preview(self, action: str, request: dict | None = None) -> dict:
        root = self._root()
        request = request or {}
        if action in {'install', 'repair', 'update'}:
            plan = create_package_plan(action, root, self.package_root)
        elif action == 'task-cleanup':
            plan = create_task_cleanup_plan(root, self.package_root, request)
        elif action == 'workflow-reset':
            plan = create_workflow_reset_plan(root, self.package_root, request)
        elif action == 'rollback':
            plan = create_rollback_plan(
                root, self.package_root, str(request.get('transaction_id') or '')
            )
        else:
            raise LifecycleError('INVALID_REQUEST', 'Unknown lifecycle action')
        self._plans[plan['plan_id']] = plan
        return plan

    def apply(self, plan_id: str, plan_sha256: str) -> dict:
        if self.read_only:
            raise LifecycleError('READ_ONLY', 'Apply is disabled in read-only mode')
        plan = self._plans.get(plan_id)
        if plan is None:
            raise LifecycleError('UNKNOWN_PLAN', 'Preview plan is unavailable')
        if plan.get('plan_sha256') != plan_sha256:
            raise LifecycleError('INVALID_PLAN', 'Plan binding mismatch')
        result = (
            apply_rollback_plan(self._root(), self.package_root, plan)
            if plan.get('action') == 'rollback'
            else apply_plan(self._root(), self.package_root, plan)
        )
        self._plans.pop(plan_id, None)
        return result

    def project_card(self) -> dict:
        root = self._root()
        inspection = self.inspect(root)
        receipts = root / 'docs/agent-system/receipts/lifecycle'
        history = []
        if receipts.is_dir():
            for path in sorted(
                receipts.glob('*.json'),
                key=lambda item: item.stat().st_mtime,
                reverse=True,
            ):
                try:
                    import json
                    data = json.loads(path.read_text(encoding='utf-8-sig'))
                except Exception:
                    continue
                history.append({
                    'transaction_id': data.get('transaction_id'),
                    'action': data.get('action'),
                    'status': data.get('status'),
                    'date': data.get('committed_at'),
                    'receipt': path.relative_to(root).as_posix(),
                    'backup': data.get('backup_manifest'),
                    'rollback_available': data.get('rollback_available'),
                })
        return {**inspection, 'read_only': self.read_only, 'history': history}
