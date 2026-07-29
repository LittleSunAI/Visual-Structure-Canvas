from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal


ExecutionMode = Literal['agent-routing', 'current-chat-only']
Scope = Literal['project', 'task-type', 'task']


@dataclass(frozen=True)
class ApiResponse:
    status: int
    body: dict[str, Any]


@dataclass(frozen=True)
class ApplyRequest:
    plan_id: str


@dataclass(frozen=True)
class EffectiveQuery:
    task_id: str | None = None
    task_type: str | None = None
