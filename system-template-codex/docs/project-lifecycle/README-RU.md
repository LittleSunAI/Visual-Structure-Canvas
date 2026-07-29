# Project Lifecycle v2

Контур управляет жизненным циклом Codex control plane внутри выбранной папки
проекта, не затрагивая продуктовые файлы. Исходная папка этого репозитория
остаётся переносимым шаблоном: в ней нет installation ID, активной сессии,
активных TASK/SPEC, receipt выполнения или runtime-lock.

## Операции

- `install`, `repair`, `update` — устанавливают только записи из
  `PACKAGE-MANIFEST.json` с учётом ownership и merge strategy;
- `task-cleanup` — архивирует текущую работу, очищает принадлежащие ей runtime
  данные и при необходимости создаёт новый TASK из чистого шаблона;
- `workflow-reset` — архивирует незавершённую работу, создаёт новую session ID
  и увеличивает generation;
- `rollback` — восстанавливает проверенную резервную копию конкретной
  транзакции;
- `inspect` — только читает проект и возвращает состояние без записи.

Изменяющая операция всегда состоит из двух отдельных шагов:

```powershell
python -B scripts/project_lifecycle.py --action inspect --project <PROJECT>
python -B scripts/project_lifecycle.py --action install --project <PROJECT> --package <PACKAGE> --preview > plan.json
python -B scripts/project_lifecycle.py --project <PROJECT> --package <PACKAGE> --apply-plan plan.json
```

Перед применением проверяются SHA-256 плана, ревизия пакета и свежий отпечаток
проекта. Затем создаётся verified backup, операции применяются атомарно, а при
ошибке выполняется автоматический rollback.

## Изоляция и переносимость

- абсолютные пути не сохраняются в переносимых state/receipt;
- traversal, UNC/drive-пути, reserved Windows names, case collisions и выход
  через symlink/junction блокируются;
- runtime удаляется только по точному allowlist из
  `docs/agent-system/runtime-ownership.json`;
- `.git`, продуктовые файлы и неизвестные пользовательские файлы не удаляются;
- `git reset`, `git clean` и распаковка архива поверх проекта не используются;
- TASK связан с конкретными session ID, generation, incarnation ID и,
  когда применимо, с точным locked SPEC.

Схема плана описана в [PLAN-SCHEMA.md](PLAN-SCHEMA.md), правила владения — в
[OWNERSHIP-MERGE-MATRIX.md](OWNERSHIP-MERGE-MATRIX.md).

