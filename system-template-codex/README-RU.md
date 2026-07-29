# Система памяти и управления для Codex

Версия **2.1.0-codex** — переносимый project-local control plane с Model
Execution v2:

- два режима: exact custom-agent routing и только текущий чат Codex;
- три immutable templates и полностью ручной profile;
- 15 role contracts, отделённых от 36 generated execution slots;
- явные Model + Reasoning, upward-only structured escalation;
- project/task-type/TASK scopes, preview/apply и immutable locked snapshots;
- Quick / Standard / Full как независимая verification axis;
- hashed runtime receipts, single-session truthfulness и final verifier;
- framework-neutral backend/API и Web Component для Agent Control Center.
- безопасный Project Lifecycle: inspection, install/repair/update, TASK cleanup,
  clean workflow cycle, verified backup и rollback.

Переносите комплект целиком с относительными путями. Active work, runtime
previews/history, test runs и migration backups не являются частью чистой
установки.

Начало: `CODEX-SETUP-RU.md`. Модели: `MODEL-PROFILES-RU.md`. Команды:
`COMMANDS-RU.md`. Lifecycle: `docs/project-lifecycle/README-RU.md`.

## Интеграция с приложением капсул

Это полная отдельная копия системы для Codex. Она предназначена для установки
внутрь каждого выбранного пользователем проекта в папку
`Система памяти и управления`; исходная система при этом не изменяется.

Приложение Visual Structure Canvas создаёт рядом только пустые папки
`capsules` и `capsules/documents`. Самих капсул и `capsules/project.json` при
выборе проекта оно не создаёт: они появляются исключительно после действия
пользователя в приложении.

Поведение встроенного Codex определено в
`capsule-app.integration.json` и `CAPSULE-APP-CODEX-CONTEXT-RU.md`. Это
внутренняя интеграция одного приложения, без отдельного моста или второй
программы. Проверка комплекта: `python -B scripts/check_capsule_integration.py
--strict`.
