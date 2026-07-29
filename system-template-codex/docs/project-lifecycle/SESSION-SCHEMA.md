# Session и incarnation schema

`docs/agent-system/current-session.json`:

```json
{
  "schema_version": 1,
  "session_id": null,
  "generation": 0,
  "created_at": null,
  "active_spec_id": null,
  "active_task_id": null,
  "lifecycle_transaction_id": null
}
```

Clean workflow reset создаёт новый UUID и увеличивает generation. Обычная новая
TASK может сохранить session, но всегда получает новый UUID
`task_incarnation_id`.

TASK contract/lock binding:

```text
task_incarnation_id
session_id
session_generation
source_spec_id
source_spec_lock_sha256
task_map_entry_sha256
source_spec_generation
```

Context gate принимает pack только при exact match session, generation,
incarnation, contract, plan-lock и routing hashes. Historical TASK/SPEC
разрешены только через explicit source reference с reason.
