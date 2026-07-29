from __future__ import annotations

from pathlib import Path

from scripts.agentlib import read_json
from scripts.model_execution import (
    delete_profile,
    migrate_config,
    save_profile,
)


class ProfileRepository:
    def __init__(self, root: Path):
        self.root = root.resolve()

    def list(self) -> dict:
        config, _ = migrate_config(
            read_json(self.root / 'agent-system.config.json')
        )
        return config['model_execution']['custom_profiles']

    def create(self, profile: dict) -> dict:
        return save_profile(self.root, profile, replace=False)

    def update(self, profile_id: str, profile: dict) -> dict:
        value = {**profile, 'id': profile_id}
        return save_profile(self.root, value, replace=True)

    def delete(self, profile_id: str) -> dict:
        return delete_profile(self.root, profile_id)
