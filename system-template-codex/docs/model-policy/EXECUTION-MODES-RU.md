# Режимы исполнения

## agent-routing

Resolver выбирает полный effective profile и фиксирует 15 role routes. Root
вызывает exact `execution_slot`; Reasoning закреплён в TOML. Отсутствующий slot
или недоступная model блокирует route. Automatic escalation использует только
сохранённую upward chain и structured reason.

## current-chat-only

Profile сохраняется, но не участвует в исполнении. Все роли выполняет root
session. Receipt:

```json
{
  "execution_mode": "current-chat-only",
  "executor": "root-session",
  "selected_execution_slot": null,
  "receiver_thread_id": null,
  "actual_model_observed": null,
  "independence": "single-session"
}
```

Последнее поле требуется для review roles. Actual model заполняется только при
наличии runtime metadata.

## Изоляция lifecycle

Выбранный execution mode и пользовательские model/MCP-настройки переживают
`task-cleanup`, `workflow-reset`, repair и update. Сброс model settings возможен
только при явном `preserve_settings=false` и перечисленных `reset_sections`.
Routing и context packs дополнительно фиксируют `session_id`,
`session_generation` и incarnation конкретного TASK, поэтому артефакт старого
поколения не может быть молча использован в новом workflow.
