# Project Lifecycle v2 — design

## Цель

Добавить переносимый lifecycle layer, который безопасно выбирает и исследует
проект, устанавливает/восстанавливает control plane и очищает активный workflow,
не удаляя product files и не сбрасывая Model Execution v2.

Реализация выполняется project-local. Абсолютный путь выбранного проекта
используется только runtime API и никогда не становится portable identity.

## Три независимые операции

1. `task-cleanup` закрывает ровно одну выбранную incarnation TASK, сохраняет её
   в completed/archived и при необходимости создаёт pristine TASK.
2. `workflow-reset` архивирует весь active workflow, создаёт новый session UUID
   и увеличивает generation.
3. `install|repair|update` меняет только package-owned/managed-block entries по
   manifest. Blind extraction запрещён.

Каждая mutation использует одну схему:

```text
read-only scan → deterministic preview → plan hash/fingerprint
→ lifecycle lock → verified affected-path backup → staging/validation
→ atomic apply → post-checks → receipt
                         ↘ failure → verified rollback
```

## Source of truth

- `PACKAGE-MANIFEST.json` — clean package и path-level ownership;
- `docs/agent-system/install-state.json` — portable installation state;
- `docs/agent-system/current-session.json` — current workflow identity;
- `docs/agent-system/runtime-ownership.json` — единственный delete allowlist;
- TASK `contract.json`/lock — explicit SPEC binding и incarnation;
- lifecycle receipts — transaction, archive и rollback evidence.

## Status resolver

Scanner возвращает один из:

```text
EMPTY_PROJECT
PRODUCT_ONLY
PARTIAL_CONTROL_PLANE
INSTALLED_HEALTHY
INSTALLED_UPDATE_AVAILABLE
INSTALLED_MODIFIED
INSTALLED_DAMAGED
INSTALL_CONFLICT
READ_ONLY
UNSAFE_PATH
```

Scan read-only: не создаёт probes, locks, plans либо receipts.

## Package operations

Package root и target project root разделены. Package self-integrity проверяется
до планирования. Target operations строятся только из manifest entries.
`AGENTS.md` и `.gitignore` используют managed blocks; JSON/TOML — structured
merge; остальные system entries — exact replace-owned либо namespace-add.

Modified managed entries не перезаписываются молча. Repair/update блокируется
конфликтом либо требует exact supported resolution.

## Workflow isolation

Context pack и runtime receipt связываются с:

```text
session_id + generation + task_incarnation_id + task_id
+ source_spec_id + contract/lock/route/input hashes
```

Completed/archived work исключено из automatic resolver. Legacy TASK→SPEC
fallback допустим только при единственном candidate; ambiguity блокирует gate.

## Чистая поставка

Шаблон содержит пустые active/archived namespaces, generation `0` и no active
session. Runtime, plans, backups, baselines и transaction locks хранятся в
`.agent-system/` либо excluded receipt roots и не входят в package manifest.
Commit/push lifecycle layer никогда не выполняет.

## Host integration

Backend предоставляет framework-neutral API dispatcher, frontend — Web
Component и store. Native folder picker, recent-project persistence и route
binding принадлежат host Agent Control Center; произвольные delete paths от UI
не принимаются.
