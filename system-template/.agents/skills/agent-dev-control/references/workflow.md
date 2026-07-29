# Control mappings

- Project level: `set_project_verification_policy.py --mode auto|quick|standard|full`.
- TASK override: `set_task_verification_override.py --task-id TASK-XXX --level auto|quick|standard|full|inherit`.
- Status: `workflow_status.py --detail compact|full` and `task_report.py`.
- Stop/continue/retry: `workflow_control.py` with the exact action and reason.
- Defer/waive: `record_quality_exception.py`; require explicit user authorization,
  reason, and a follow-up TASK for defer.
- Change: return to planning, record the decision, invalidate affected locks and
  evidence, and stop by default.
- Model execution preview/apply:
  `model_profile.py preview --input <change.json>`, then
  `model_profile.py apply --plan-id <sha256>`. Save profile and Apply are
  separate operations. Locked TASK apply creates pending reroute.

Precedence: TASK override → project policy → contract → automatic risk → safety
escalation. Never lower the mandatory minimum.

Model profile precedence is separate: TASK → task type → project → portable
global snapshot → builtin Ordinary.
# Lifecycle controls

`task-cleanup` closes exactly one selected incarnation. `workflow-reset`
archives all active work and creates a new session/generation. Both start with
Preview through `scripts/project_lifecycle.py`; product restore is a separate
baseline plan and is off by default.
