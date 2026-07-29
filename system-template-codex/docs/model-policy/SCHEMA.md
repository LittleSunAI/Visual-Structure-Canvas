# Model Execution schema v2

Source of truth:

```json
{
  "schema_version": 2,
  "execution_mode": "agent-routing",
  "active_template": "complex",
  "active_profile_id": "builtin-complex",
  "project_override": {},
  "custom_profiles": {},
  "task_type_assignments": {},
  "task_overrides": {},
  "global_default_snapshot": null,
  "escalation": {
    "enabled": true,
    "ceiling": "sol",
    "max_hops": 2,
    "preserve_reasoning": true
  },
  "history_file": "docs/model-policy/history.jsonl"
}
```

Roles, in stable order:

```text
task_intake requirements_analysis context_inventory context_analysis
context_completeness decision_owner change_planning
mechanical_implementation standard_implementation complex_implementation
test_analysis technical_review adversarial_review visual_review
final_verification
```

Models: `luna`, `terra`, `sol`. Reasoning: `low`, `medium`, `high`, `xhigh`.
Effective profile всегда содержит все roles. Partial `roles` допустим только как
scope override.

Generated slot name:

```text
readonly|workspace|visual _ luna|terra|sol _ low|medium|high|xhigh
```

Всего 36 slots. Exact builtin matrices кодируются и snapshot-тестируются в
`scripts/model_execution.py`.

Preview содержит `plan_id`, `source_revision`, before/after и effective diff.
Apply отклоняет stale revision и записывает history receipt атомарно.
