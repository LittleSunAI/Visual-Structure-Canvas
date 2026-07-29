# CONTROL-PLANE ARCHITECT — аудит до миграции

Статус: `CODEX_NATIVE_CHANGES_REQUIRED`. Аудит выполнен только на чтение.

## Сохранить

- SPEC/TASK schemas, source anchors, coverage и dependency gates.
- Независимые оси verification depth и implementation model tier.
- Safety escalation, receipts, full logs, workspace fingerprints и final verifier.
- Visual hashes/dimensions, запрет defer/waive для critical criteria.
- Role-specific context packs и изоляцию adversarial review.

## Блокеры

1. Активная оболочка целиком привязана к `.github/agents`, `.github/prompts`,
   `.github/skills`, VS Code и `vscode/current-model-picker`.
2. `lock_task.py` создаёт lock до routing и не фиксирует hash маршрута. Изменённый
   после lock `routing.json` может понизить verification level, которому доверяет
   final verifier.
3. Изменение project/TASK verification policy переписывает routing, но оставляет
   старые locks и создаёт внутренне противоречивое состояние.
4. Model config хранит `null`/пустые fallbacks, тогда как gate и tests ожидают
   конкретные Luna/Terra/Sol модели и upward-only fallbacks.
5. Status/report scripts показывают найденный verdict без полной проверки его
   свежести.
6. Context-pack и reviewer identity hashes не связаны с final verifier.
7. Write-capable entrypoints принимают произвольные внешние TASK/SPEC paths.

## Проектное решение

- Создать native Codex shell: короткий `AGENTS.md`, `.codex/config.toml`, десять
  custom agents и девять skills.
- Генерировать canonical route до lock; включать `routing.json` в lock и
  повторно проверять маршрут перед final verdict.
- Разнести requested/resolved/observed model state; никогда не выводить actual
  model из prose label.
- Ввести один symlink/junction-aware project boundary API.
- Считать текущую миграцию locks no-op: active/completed SPEC/TASK отсутствуют.

