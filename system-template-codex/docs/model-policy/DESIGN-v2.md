# Model Execution v2 — design

## Цель

Добавить переносимый project-local слой выбора исполнителя для пятнадцати
логических ролей, не смешивая его с verification depth и не создавая
роль-специфичные копии custom agents.

Система остаётся чистым шаблоном: runtime-настройки, профили, contracts,
generated slots и history используют только относительные project paths.
LocalAppData, абсолютные пути и рабочие SPEC/TASK в комплект не входят.

## Границы

В этом репозитории присутствует Python control-plane, но отсутствуют исходники
Agent Control Center. Поэтому здесь реализуются:

- schema, templates, resolver, preview/apply и profile repository;
- role contracts и 36 deterministic execution slots;
- project/task-type/TASK scope, immutable routing snapshot и pending reroute;
- runtime receipts и честная `single-session` review semantics;
- CLI/API-ready service layer, Web Component и host API adapter;
- migration, audit, package manifest и regression tests.

Web Component и framework-neutral API готовы к подключению в существующем
репозитории Agent Control Center. Его host-исходников в этом дереве нет, поэтому
конкретный HTTP route binding и визуальный smoke внутри host-приложения остаются
интеграционным шагом принимающего проекта. Отдельное приложение рядом с текущей
системой не создаётся.

## Source of truth

`agent-system.config.json.model_execution` является единственным source of
truth для новых writes. `model_policy`, `single_model` и `execution_profile`
сохраняются как compatibility projection на один переходный release.

Resolver precedence:

```text
TASK override
→ task type assignment
→ project profile
→ portable global-default snapshot
→ builtin ordinary
```

Каждый effective profile содержит все 15 roles и получает SHA-256 от canonical
JSON. Partial maps допустимы только как override layer.

## Исполнение

`agent-routing` строит `role_routes` с exact model, reasoning, capability,
execution slot и разрешённой upward-only chain. Missing slot блокирует route.

`current-chat-only` формирует те же logical role contracts, но записывает
`execution_slot=null`, `executor=root-session`; model/reasoning не выдумываются.

Legacy process profile и `recommended_model_tier` остаются в route как
compatibility projection, но новые skills и runtime validation используют
конкретную role route.

## Slots

Generator создаёт 36 файлов:

```text
readonly|workspace|visual × luna|terra|sol × low|medium|high|xhigh
```

TOML содержит только capability, sandbox, model и reasoning. Role semantics
приходят в подписанном packet из `docs/agent-system/roles/*.json`.
Старые 10 agents сохраняются как legacy aliases.

## Безопасность и атомарность

- Все writes выполняются через atomic replace.
- Scope identifiers проходят allow-list validation и не становятся paths.
- Preview содержит plan id, base revision и payload hash.
- Apply отклоняет stale/unknown preview.
- Locked TASK никогда не переписывается: создаются pending override/reroute и
  stale marker; подтверждённый relock остаётся отдельным действием.
- Unknown future config fields сохраняются.

## Evidence

Receipt schema связывает role contract, input/output, selected slot, route и
receiver thread. `actual_model_observed` допускается только из runtime event.
Для review записывается `separate-thread` или `single-session`; независимость
без receiver evidence запрещена.

## Проверка

Новые self-tests покрывают exact presets, profiles CRUD/round-trip, resolver
precedence, current-chat-only, slots, escalation, locked TASK preview/apply,
receipts, migration/idempotency и deterministic generation.
