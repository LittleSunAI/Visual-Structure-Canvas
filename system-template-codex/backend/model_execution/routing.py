from scripts.model_execution import resolve_effective, semantic_hash


def immutable_snapshot(config: dict, **scope: str | None) -> dict:
    route = resolve_effective(config, **scope)
    return {**route, 'snapshot_sha256': semantic_hash(route)}


__all__ = ['immutable_snapshot']
