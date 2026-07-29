# CODEX COMPATIBILITY AUDITOR — аудит до миграции

Статус: `CODEX_NATIVE_CHANGES_REQUIRED`. Аудит выполнен только на чтение.

## Классификация

- `.github/agents/*.agent.md` — VS Code Copilot agents; архивировать после
  переноса инструкций в native TOML.
- `.github/prompts/*.prompt.md` — Copilot prompt/slash customizations; объединить
  в небольшое число Codex skills.
- `.github/instructions/**` и `.github/copilot-instructions.md` — перенести
  постоянные правила в `AGENTS.md`, процедуры в skills/references.
- `.vscode/settings.json` и `extensions.json` — удалить только Copilot discovery
  и extension recommendations; generic excludes/tasks сохранить.
- Детерминированные Python gates, locks, routing, context и evidence — сохранить
  и адаптировать.

## Проверенный native формат

Каждый `.codex/agents/*.toml` обязан содержать `name`, `description` и
`developer_instructions`. Допустимые ключи включают `model`,
`model_reasoning_effort` и `sandbox_mode`; сокращения `reasoning` и `sandbox`
из исходной инструкции использовать нельзя.

`.codex/config.toml` поддерживает `model`, `model_reasoning_effort`,
`[agents].max_depth` и `[agents].max_threads`. Так как этот пакет не имеет `.git`,
нужно явно задать `project_root_markers = []`.

Модельные ID `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna` присутствуют в
локальном каталоге Codex, но наличие в каталоге не доказывает runtime access.
Requested и actual model должны записываться раздельно.

Официальная snapshot-документация сохранена в
`docs/codex-migration/source-evidence/openai-docs-cache/` и не является активной
инструкцией проекта.

