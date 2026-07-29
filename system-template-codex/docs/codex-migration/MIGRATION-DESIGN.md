# Codex-native migration design

## Scope

Миграция меняет только control plane. Этот source package не содержит
продуктового кода, tests или active/completed SPEC/TASK; их baseline SHA-256 —
hash пустого набора.

## Target

- `AGENTS.md` — короткие постоянные инварианты.
- `.codex/config.toml` — project-local model/sandbox/subagent defaults.
- `.codex/agents/*.toml` — десять узких ролей.
- `.agents/skills/*` — девять повторяемых workflows с progressive disclosure.
- Python scripts — единственный источник deterministic gates, locks, routing,
  receipts, evidence freshness и final verdict.

## Correctness changes

1. Route создаётся до TASK lock и его SHA-256 включается в lock.
2. Routing хранит verification и model axes раздельно, включая requested,
   resolved, fallbacks, reasoning, availability и observed metadata.
3. Control-plane risk всегда маршрутизируется в Sol.
4. Project paths проходят единый root/reparse guard; JSON writes атомарны.
5. Check commands выполняются без shell; logs redacted до сохранения.
6. Manual artifacts и stored logs получают hashes, проверяемые final verifier.
7. Status не показывает stale verdict как текущий.

## Migration safety

Backup `docs/migration-backups/codex-native-20260721T182056Z/` содержит полный
verified snapshot 130 исходных файлов. Legacy Copilot files удаляются из active
tree только после создания native files; rollback восстанавливает snapshot и
проверяет `baseline/inventory.json`.

Текущая lock migration является no-op: active SPEC=0, active TASK=0. Historical
examples и completed work не изменяются.
