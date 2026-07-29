# Как это работает

```text
ТЗ → SPEC → TASK/contract → verification route
                    └→ Model Execution resolver
                       → immutable 15-role snapshot
                       → signed role packet
                       → exact generated slot или root-session
   → checks/evidence → review passes → deterministic final verifier
```

`model_execution` в `agent-system.config.json` — source of truth.
`model_policy`, `single_model` и `execution_profile` временно сохраняются как
compatibility projection.

Profile precedence:

```text
TASK → task type → project → portable global snapshot → builtin Ordinary
```

В `agent-routing` route содержит model, reasoning, capability, slot и разрешённую
upward chain для каждой роли. В `current-chat-only` slot/thread равны `null`, а
executor равен `root-session`.

Quick / Standard / Full не меняют модель. Final verifier проверяет locks,
profile hash, role contract hash, receiver binding либо честную single-session
семантику, checks, images, reviews и freshness.

## Жизненный цикл проекта

`task-cleanup` закрывает одну выбранную TASK incarnation.
`workflow-reset` архивирует весь active workflow и создаёт новый session.
`install/repair/update` меняет только managed system files.

Каждая операция проходит Preview → plan hash/fingerprint → verified backup →
atomic Apply → post-checks. При ошибке выполняется hash-verified rollback.
Completed и archived работа не попадает в новый context автоматически.
