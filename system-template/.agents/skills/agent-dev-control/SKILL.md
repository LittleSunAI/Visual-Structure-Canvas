---
name: agent-dev-control
description: Control verification levels and workflow/lifecycle state: project/TASK level, status, cleanup, clean cycle, stop, continue, retry, defer, waive, change, and revalidation. Use for phrases such as “подготовить к новой TASK”, “начать чистый рабочий цикл”, “проверь по полной”, “остановись”, “продолжай”, “отложи”, or “измени решение”; changing depth alone never starts implementation.
---

# Workflow control

1. Read `references/workflow.md` completely.
2. Map the user's phrase to one explicit control action.
3. Preserve verification/model-execution separation. Profile changes use
   preview then atomic apply; Save never implies Apply.
4. Require explicit authorization for defer/waive/change; reject critical or
   required-check exceptions.
5. A locked TASK profile change creates pending reroute and preserves the old
   snapshot. Only confirmed reroute/relock makes dependent evidence stale.
   Do not start a build unless separately requested.
6. TASK cleanup and workflow reset are distinct lifecycle Preview plans.
   Never accept a frontend delete list; use the runtime ownership manifest and
   preserve completed/archived history.
