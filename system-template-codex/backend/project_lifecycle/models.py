from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ApiResult:
    status: int
    body: dict[str, Any]
