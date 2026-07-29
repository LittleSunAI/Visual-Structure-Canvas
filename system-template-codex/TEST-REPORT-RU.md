# Test report 2.1.0-codex

Статус локальной project-level проверки: **PASSED**. Команды и итоговая сводка
зафиксированы в `docs/model-policy/MODEL-EXECUTION-FINAL-REPORT.md`.

Проверяются model execution core, Project Lifecycle, lifecycle security,
миграция схемы, routing, Preview/Apply,
профили и scope, generated slots, role contracts, UI store, native structure,
SPEC flow, security, migration/rollback, adoption, context optimization, полный
workflow, skill manifests, strict system audit и package manifest.

В новой части отдельно проверены 22 Model Execution core-сценария,
42 lifecycle, 16 lifecycle-security, 14 lifecycle UI/store, 7 миграционных,
12 routing и полный workflow из 27 сценариев. Регрессионные наборы проверяют
также malformed TOML/agent/SKILL/openai.yaml, traversal/drive/UNC и junction,
command injection, secret redaction, rollback, stale/tampered receipts,
критические исключения, независимость review, verified baseline restore и
отсутствие `.git/`, активных SPEC/TASK и runtime-истории в переносимом пакете.

Структура версии 2.1 содержит 36 generated execution slots, 15 role contracts и
10 сохранённых legacy alias-файлов для обратной совместимости.

Ограничения внешней среды: native folder picker и визуальная интеграция в
реальном Agent Control Center не проверены, потому что его host-исходников нет
в репозитории и браузерный runtime не предоставил браузер; строгий live CLI
probe требует действующей внешней авторизации. Локальные тесты не подменяют эти
проверки.
