# Model Execution v2 — migration design

## Вход

Поддерживается config v11 и более новый config с частично добавленным
`model_execution`. Migration не удаляет неизвестные поля.

## Правила

1. `single_model=true` преобразуется в
   `model_execution.execution_mode=current-chat-only`.
2. Иначе execution mode по умолчанию `agent-routing`.
3. `execution_profile=full-sol` создаёт immutable copy
   `legacy-full-sol` со всеми ролями `sol` и reasoning из прежних defaults.
4. Старый smart routing преобразуется в builtin `ordinary`; прежние значения
   сохраняются в migration receipt.
5. `model_policy` пересчитывается как compatibility projection, но custom
   profiles, assignments, overrides и unknown fields не заменяются defaults.
6. Повторный запуск byte-semantically idempotent: меняется только receipt
   timestamp, если вызывающий явно просит новый receipt.

## Транзакция

До replace создаётся sibling backup с SHA-256. Сначала валидируется migrated
document, затем выполняется atomic replace. При любой ошибке исходный config
остаётся на месте. Receipt содержит old/new semantic hashes, transformed fields
и backup hash.

## Locked TASK

Существующие `routing.json` и lock не переписываются. Они остаются legacy
snapshot. При следующем явном reroute система создаёт v2 route, помечает
зависимое evidence stale и сохраняет старый route в history. Простое изменение
project profile создаёт только pending reroute.

## Переносимость

Migration не читает LocalAppData и не требует установленного Agent Control
Center. Все profile snapshots и contracts находятся внутри переносимого
project tree.

