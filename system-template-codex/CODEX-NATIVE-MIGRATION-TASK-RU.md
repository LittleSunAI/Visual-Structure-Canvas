# Задание для OpenAI Codex: нативная миграция управляющей системы

## Контекст

Эта папка содержит самостоятельную исходную версию агентной управляющей
системы, ранее адаптированную для VS Code customizations.

Она не содержит продукт Agent Control Center, его исходный код, продуктовые
tests, active SPEC/TASK или evidence. Codex должен работать только над самой
управляющей системой.

## Главная задача

Преобразуй систему в нативную проектную систему OpenAI Codex, используя:

```text
AGENTS.md
.codex/config.toml
.codex/agents/*.toml
.agents/skills/*/SKILL.md
```

Сохрани:

- SPEC/TASK gates и locks;
- project verification policy;
- TASK overrides;
- Auto / Quick / Standard / Full;
- Luna / Terra / Sol routing;
- context packs;
- source anchors;
- receipts и полные command logs;
- Visual / Technical / Adversarial Review;
- stale evidence protection;
- retry/defer/waive;
- deterministic pre-build и final verification;
- безопасную миграцию существующих проектов.

## Модельная схема

```text
Sol   → ТЗ, решения, архитектура, планирование и review
Luna  → узкая механическая low-risk реализация
Terra → обычная хорошо спланированная многофайловая реализация
Sol   → security, migration, control plane и высокий риск
```

Fallback разрешён только вверх:

```text
Luna → Terra → Sol
Terra → Sol
Sol → BLOCKED
```

Не утверждай, что фактически использована конкретная модель, без runtime
подтверждения.

## Обязательные требования

1. Сначала создай backup и SHA-256 manifest текущей системы.
2. Проведи независимые read-only аудиты:
   - control-plane architecture;
   - Codex compatibility;
   - security/migration;
   - tests/quality.
3. Не начинай реализацию какого-либо продукта.
4. Не упрощай критерии, checks, locks, evidence или reviews.
5. Сделай корневой AGENTS.md коротким; подробности вынеси в skills/references.
6. Создай небольшое число хорошо разделённых skills:
   - resume;
   - spec;
   - prebuild;
   - build-smart;
   - build-full;
   - quality;
   - control;
   - audit;
   - help.
7. Создай read-only custom agents для анализа/review и write agents только для
   Luna/Terra/Sol implementation.
8. Ограничь глубину subagents единицей и запрети параллельное редактирование
   одних файлов.
9. Адаптируй Python scripts под platform=`codex`; не заменяй их текстовыми
   обещаниями.
10. Добавь structural, model-routing, migration, security и rollback tests.
11. Все тесты выполняй во временной копии.
12. После реализации проведи новый независимый read-only аудит.
13. Исправь найденные ошибки и повтори затронутые тесты.
14. Сохрани полный финальный отчёт.

## Целевая конфигурация

Проектная `.codex/config.toml` должна быть локальной для репозитория, не
содержать secrets и не менять пользовательский глобальный config.

Рекомендуемые ограничения:

```toml
model_reasoning_effort = "high"

[agents]
max_depth = 1
max_threads = 4
```

Фактические model IDs и поддерживаемые поля сначала проверь по доступной
локальной документации/CLI текущей версии Codex. Не выдумывай неподдерживаемую
схему TOML.

## Безопасность

Проверь:

- project-root boundary;
- traversal и абсолютные пути;
- symlink/junction escape;
- malformed JSON/TOML/YAML;
- duplicate skills/agents;
- unavailable model;
- forbidden downgrade;
- recursive subagents;
- write conflicts;
- stale/fake evidence;
- critical defer/waive;
- corrupted lock;
- partial migration и rollback;
- secret leakage.

## Финал

Покажи:

- созданную Codex-структуру;
- список skills и custom agents;
- модельные маршруты;
- результаты всех test suites;
- найденные и исправленные ошибки;
- SHA-256 системы до и после;
- следующий шаг пользователя.

Финальная строка:

```text
CODEX_NATIVE_READY
```

или:

```text
CODEX_NATIVE_CHANGES_REQUIRED
```

После отчёта остановись. Не начинай продуктовую разработку.
