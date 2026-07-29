# Продолжение существующего проекта

В новом Codex chat напишите:

`Используй $agent-dev-resume и безопасно продолжи этот проект.`

Workflow сначала создаёт/проверяет backup, строит cleanup plan, определяет тип
проекта, выполняет strict audit, проверяет active SPEC/TASK и locks. Он может
переиздать lock только при доказанно неизменном продуктовом содержимом. Старые
receipts остаются историей; active evidence получает статус revalidation.

Backup находится в `docs/migration-backups/codex-native-<UTC>/`. Для rollback
напишите: `Используй $agent-dev-resume и восстанови систему из backup <path>.`
Codex восстановит `full-control-plane/`, проверит baseline hashes и запустит
исходный strict audit. Не копируйте файлы вручную, если можно поручить проверку
workflow.

## Project Lifecycle v2

Сначала используйте `project_lifecycle.py --action inspect`. При
`PRODUCT_ONLY` доступен Install preview; при `PARTIAL_CONTROL_PLANE`,
`INSTALLED_MODIFIED` или `INSTALLED_DAMAGED` — Repair preview. Existing
product, unknown docs, custom profiles, current-chat-only, checks и MCP settings
сохраняются.

Продолжение active work допустимо только если `current-session.json`, active
TASK/SPEC, generation и task incarnation согласованы. Historical context не
возобновляется автоматически.
