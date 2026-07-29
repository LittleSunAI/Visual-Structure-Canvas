# Codex-native migration — final report

Дата: 21 июля 2026. Версия: `1.6.0-codex`.

## Результат

Существующая проектная управляющая система улучшена и адаптирована к нативным
механизмам Codex. Продуктовая реализация не запускалась. Product, product tests
и active/completed SPEC/TASK до и после миграции имеют 0 файлов и одинаковый
SHA-256 пустого набора:
`e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.

## Сохранность и legacy

До изменений создан и проверен backup
`docs/migration-backups/codex-native-20260721T182056Z/`: 185 записей, включая
полный snapshot 130 исходных control-plane файлов. Активные Copilot/VS Code
agent, prompt, instruction и skill artifacts перенесены из active tree после
проверенного transactional cleanup. Receipt:
`docs/codex-migration/legacy-cleanup-receipt.json`.

Исходный aggregate SHA-256 snapshot:
`3da61fc3826609b8e61d0ec4a092578c2e9ef882924add1c57c724242402cb80`.
Финальный tree SHA-256 записан в `PACKAGE-MANIFEST.json` и продублирован после
source freeze в исключённом из дерева
`docs/codex-migration/system-hashes.json`, чтобы не создавать циклический hash.

## Нативная структура

- `AGENTS.md` содержит постоянные инварианты и фазовые границы.
- `.codex/config.toml` задаёт Sol parent, workspace-write, on-request и пределы
  orchestration `max_depth=1`, `max_threads=4`.
- `.codex/agents/` содержит 10 узких custom agents: architects, analyst,
  planner, Luna/Terra/Sol implementers и три Sol reviewers.
- `.agents/skills/` содержит 9 workflow skills с progressive disclosure.
- 42 Python scripts реализуют deterministic route, lock, context, evidence,
  review, migration, audit и final verdict.

## Routing и verification

Quick / Standard / Full определяют глубину проверки; Luna / Terra / Sol — tier
реализации. Эти оси независимы. Smart применяет только upward fallback
Luna→Terra→Sol или Terra→Sol. Full verification не означает Full Sol: например,
Terra может реализовать TASK, а Sol — проверить. `/build-full` принудительно
фиксирует Full verification и Sol для planner, implementer и reviewers; отсутствие
Sol даёт `BLOCKED`.

Locked recommendation не переписывается после fallback. Фактические попытки,
статусы, причины и receiver IDs записываются отдельно. Runtime/review receipts
принимаются только при наличии ID в хэшированном raw Codex JSONL под
`TASK/evidence/runtime/`. Финальный верификатор независимо повторяет schema,
route chain, config/model hashes, статусы, уникальность потоков и свежесть всего
evidence tree. Это структурно проверенное root-captured evidence, а не
криптографическая аттестация сервиса; receipt не заявляет обратного.

## Модели и ограничение runtime

Реальные read-only ephemeral probes Codex CLI приняли
`gpt-5.6-luna`, `gpt-5.6-terra` и `gpt-5.6-sol`; model catalog содержит все три
slug. CLI JSONL не раскрыл backend model metadata, поэтому
`actual_model_observed` честно остаётся `null`.

Custom-agent child-spawn smoke текущей CLI-сессии не доказан: события `wait`
вернули пустой receiver list. Root prose не принят за доказательство. Receipt
имеет `UNVERIFIED/PARTIAL`, а `final_verify.py` fail-closed блокирует completion
любой реальной TASK, пока новый Sidebar chat не сохранит настоящий receiver ID
и child completion. Это внешний runtime gate, а не скрытый PASS.

## Аудиты и проверки

До миграции выполнены control-plane, Codex compatibility, security/migration и
tests/quality audits. После трёх repair cycles устранены критические замечания:
неатомарные writes, unsafe paths/reparse, shell/command injection, secret leaks,
неполный rollback, stale evidence, неверный route/lock порядок, нестрогая model
availability, доверие writer receipts и включение `.git/` в package inventory.

Финальный aggregate запускает 12 suites. В них 100 явных поведенческих и
негативных сценария; подробные stdout/stderr и SHA-256 находятся в
`docs/codex-migration/test-results/summary.json`. Реальный Windows junction
проверен. Создание file symlink было честно пропущено из-за отсутствия OS
privilege; тот же reparse guard покрыт junction test.

## Следующий шаг

Закрыть текущий chat, открыть новый Codex Sidebar chat в этой папке и выполнить
`$agent-dev-audit`, включая реальный custom-agent child smoke с
`fork_turns="none"`. После появления проверенного receiver ID обновить
`docs/model-routing/codex-cli-compatibility.json` машинным receipt. Продуктовую
реализацию не начинать, пока этот runtime gate не пройден.

Статус: `CODEX_NATIVE_CHANGES_REQUIRED`. Причина одна и внешняя: после
разрешённых correction cycles реальный custom-agent child smoke не предоставил
receiver ID/completion. Пакет и проверки собраны, но операционная completion
TASK до этого smoke безопасно заблокирована.
