from __future__ import annotations

import re
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from .models import ApiResponse
from .service import ModelExecutionService


PROFILE_PATH = re.compile(r'^/api/model-execution/profiles/([^/]+)$')
TASK_PATH = re.compile(
    r'^/api/tasks/(TASK-\d{3,})/model-execution'
    r'(?:/(preview|apply|override))?$'
)


class ModelExecutionApi:
    """Framework-neutral binding for the endpoints defined by TZ №1."""

    def __init__(self, root: Path):
        self.service = ModelExecutionService(root)

    def handle(
        self,
        method: str,
        target: str,
        body: dict | None = None,
    ) -> ApiResponse:
        method = method.upper()
        body = body or {}
        parsed = urlsplit(target)
        path = parsed.path
        query = parse_qs(parsed.query)
        try:
            return self._dispatch(method, path, query, body)
        except ValueError as exc:
            return ApiResponse(409, {
                'error': 'MODEL_EXECUTION_CONFLICT',
                'message': str(exc),
            })
        except Exception as exc:
            return ApiResponse(500, {
                'error': 'MODEL_EXECUTION_INTERNAL',
                'message': str(exc),
            })

    def _dispatch(
        self,
        method: str,
        path: str,
        query: dict[str, list[str]],
        body: dict,
    ) -> ApiResponse:
        if method == 'GET' and path == '/api/model-execution/templates':
            return ApiResponse(200, self.service.templates())
        if method == 'GET' and path == '/api/model-execution/profiles':
            return ApiResponse(200, self.service.profiles.list())
        if method == 'GET' and path == '/api/model-execution/effective':
            return ApiResponse(200, self.service.effective(
                task_id=(query.get('task_id') or [None])[0],
                task_type=(query.get('task_type') or [None])[0],
            ))
        if method == 'POST' and path == '/api/model-execution/preview':
            return ApiResponse(200, self.service.preview(body))
        if method == 'POST' and path == '/api/model-execution/apply':
            return ApiResponse(200, self.service.apply(str(body['plan_id'])))
        if method == 'POST' and path == '/api/model-execution/profiles':
            return ApiResponse(201, self.service.profiles.create(body))

        profile_match = PROFILE_PATH.fullmatch(path)
        if profile_match and method == 'PUT':
            return ApiResponse(
                200,
                self.service.profiles.update(profile_match.group(1), body),
            )
        if profile_match and method == 'DELETE':
            return ApiResponse(
                200,
                self.service.profiles.delete(profile_match.group(1)),
            )

        task_match = TASK_PATH.fullmatch(path)
        if task_match:
            task_id, action = task_match.groups()
            if method == 'GET' and action is None:
                return ApiResponse(
                    200, self.service.effective(task_id=task_id)
                )
            if method == 'POST' and action == 'preview':
                return ApiResponse(200, self.service.preview({
                    **body, 'scope': 'task', 'target': task_id,
                }))
            if method == 'POST' and action == 'apply':
                return ApiResponse(
                    200, self.service.apply(str(body['plan_id']))
                )
            if method == 'DELETE' and action == 'override':
                plan = self.service.preview({
                    'action': 'reset',
                    'scope': 'task',
                    'target': task_id,
                })
                return ApiResponse(
                    200, self.service.apply(plan['plan_id'])
                )
        return ApiResponse(404, {
            'error': 'NOT_FOUND',
            'method': method,
            'path': path,
        })
