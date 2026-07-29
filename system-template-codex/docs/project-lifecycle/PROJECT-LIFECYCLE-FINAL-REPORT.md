# Project Lifecycle v2 — финальный отчёт

Дата проверки: 2026-07-25  
Версия control plane: `2.1.0-codex`  
Исходное ТЗ: `TZ_02_PROJECT_LIFECYCLE_FINAL_RU_v2.0 (1).md`  
SHA-256 исходного ТЗ:
`528FB3BBE7F501F56C06B606778D961B41A08478810B2777044713F1BD19E9BB`

## Результат

В репозитории реализован единый безопасный lifecycle-контур для inspect,
install, repair, update, task cleanup, workflow reset, baseline restore и
rollback. Реализация выполнена вручную, без запуска agent-dev workflow. Commit
и push не выполнялись.

Исходная папка оставлена переносимым шаблоном:

- `installation_id` отсутствует, `portable_template=true`;
- `session_id` отсутствует, generation равен `0`;
- active/completed/archived TASK/SPEC не содержат рабочих экземпляров;
- lifecycle receipts, locks, backups и runtime-test output не входят в пакет;
- package manifest не содержит product code, абсолютных путей или истории
  исполнения.

## Реализованные гарантии

- read-only inspection и детерминированные lifecycle statuses;
- ownership/merge matrix и безопасное сохранение пользовательских
  `AGENTS.md`, `.gitignore`, checks, model execution, current-chat-only,
  custom profiles, MCP servers и неизвестных config fields;
- Preview/Apply с SHA-256 binding, project fingerprint и package revision;
- защита от traversal, drive/UNC paths, reserved names, case collisions,
  symlink/reparse/junction escape и произвольных shell-команд;
- verified backup до первой записи, project lock, failure injection,
  транзакционный Apply, автоматический rollback и проверяемый ручной rollback;
- отдельные install, repair и update;
- session generation, task incarnation и точная TASK → locked SPEC binding;
- архивирование invalid/cancelled work без ложного completed status;
- terminal status pending requests и runtime cleanup только по versioned
  ownership manifest;
- verified task baseline, result proof от final verification, безопасный
  optional restore и `RESTORE_CONFLICT` при неоднозначности;
- backend API, framework-neutral service и Web Component раздела
  «Проект → Управление проектом» с native-picker event contract, Preview,
  Apply, status-aware actions, history и rollback metadata;
- CLI-обёртки используют одну библиотеку и типизированные JSON plans.

## Проверки

- общий регресс: 16/16 наборов;
- lifecycle: 42/42 сценария;
- lifecycle security: 16/16 сценариев;
- lifecycle UI/store: 14/14 сценариев;
- Model Execution core: 22/22;
- полный workflow: 27/27;
- package manifest: `PASSED`;
- strict system audit: `PASSED`;
- отдельная копия, собранная только из `PACKAGE-MANIFEST.json`: package,
  strict audit, lifecycle, security и UI — `PASSED`.

Security-набор подтвердил stale-plan rejection, lock contention, package и
backup tamper rejection, rollback после injected failure, сохранение unknown
runtime и отсутствие absolute project path в receipt. Проверка реального
symlink/junction не была выполнена на этом Windows host из-за отсутствия
привилегии создания symlink; соответствующая блокировка реализована и покрыта
детерминированной проверкой reparse attributes.

## Внешний блокер

В этом репозитории нет исходников desktop host приложения Agent Control Center.
Поэтому Web Component предоставляет контракт события `project-folder-requested`
для native folder picker, но реальный системный picker нельзя подключить и
проверить end-to-end здесь. Доступный браузерный runtime также не предоставил ни
одного браузера, поэтому screenshot/render verification фактического host UI не
получена. Для полного приёмочного статуса host должен обработать это событие,
передать выбранный путь в `selectProject()` и пройти визуальную проверку.

PROJECT_LIFECYCLE_SYSTEM_CHANGES_REQUIRED

