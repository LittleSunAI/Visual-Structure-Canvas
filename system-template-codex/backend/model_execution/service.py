from __future__ import annotations

from pathlib import Path

from scripts.agentlib import read_json
from scripts.model_execution import (
    BUILTIN_TEMPLATES,
    apply_preview,
    create_preview,
    migrate_config,
    resolve_effective,
)

from .profile_repository import ProfileRepository


class ModelExecutionService:
    """Typed project-local service; no framework or LocalAppData dependency."""

    def __init__(self, root: Path):
        self.root = root.resolve()
        self.profiles = ProfileRepository(self.root)

    def config(self) -> dict:
        config, _ = migrate_config(
            read_json(self.root / 'agent-system.config.json')
        )
        return config

    def templates(self) -> dict:
        return BUILTIN_TEMPLATES

    def effective(
        self,
        *,
        task_id: str | None = None,
        task_type: str | None = None,
    ) -> dict:
        return resolve_effective(
            self.config(), task_id=task_id, task_type=task_type
        )

    def preview(self, payload: dict) -> dict:
        return create_preview(self.root, payload)

    def apply(self, plan_id: str) -> dict:
        return apply_preview(self.root, plan_id)
