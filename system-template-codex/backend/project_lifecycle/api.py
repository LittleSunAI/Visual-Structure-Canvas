from __future__ import annotations

from pathlib import Path

from scripts.lifecyclelib import LifecycleError

from .models import ApiResult
from .service import ProjectLifecycleService


class ProjectLifecycleApi:
    def __init__(self, package_root: Path):
        self.service = ProjectLifecycleService(package_root)

    def handle(self, method: str, path: str, body: dict | None = None) -> ApiResult:
        body = body or {}
        try:
            if method == 'POST' and path == '/api/projects/inspect':
                return ApiResult(200, self.service.inspect(body['folder']))
            if method == 'POST' and path == '/api/projects/open':
                return ApiResult(200, self.service.open(
                    body['folder'], read_only=bool(body.get('read_only'))
                ))
            if method == 'GET' and path == '/api/projects/recent':
                return ApiResult(200, {'projects': self.service.recent()})
            if method == 'DELETE' and path.startswith('/api/projects/recent/'):
                return ApiResult(
                    200, self.service.remove_recent(path.rsplit('/', 1)[-1])
                )
            if method == 'GET' and path == '/api/project-lifecycle/status':
                return ApiResult(200, self.service.project_card())
            prefix = '/api/project-lifecycle/'
            if method == 'POST' and path.startswith(prefix):
                remainder = path[len(prefix):]
                action, phase = remainder.split('/', 1)
                if phase == 'preview':
                    return ApiResult(
                        200, self.service.preview(action, body.get('request', body))
                    )
                if phase == 'apply':
                    return ApiResult(200, self.service.apply(
                        str(body.get('plan_id') or ''),
                        str(body.get('plan_sha256') or ''),
                    ))
            return ApiResult(404, {'error': {'code': 'NOT_FOUND'}})
        except KeyError as exc:
            return ApiResult(400, {
                'error': {'code': 'INVALID_REQUEST', 'message': f'Missing {exc}'}
            })
        except LifecycleError as exc:
            status = 409 if exc.code in {
                'STALE_PLAN', 'PLAN_BLOCKED', 'LIFECYCLE_BUSY',
                'INSTALL_CONFLICT', 'ROLLBACK_CONFLICT',
            } else 400
            return ApiResult(status, {'error': exc.as_dict()})
        except Exception:
            return ApiResult(500, {
                'error': {
                    'code': 'INTERNAL_ERROR',
                    'message': 'Lifecycle operation failed',
                }
            })
