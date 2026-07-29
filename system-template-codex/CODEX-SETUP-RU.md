# Настройка Codex

1. Перенесите весь чистый комплект в корень проекта с сохранением относительных
   путей. Не копируйте `artifacts/model-execution`, runtime history, active
   SPEC/TASK или test-run directories.
2. Откройте корень как проект. Codex загрузит `AGENTS.md`,
   `.codex/config.toml`, legacy aliases и 36 generated slots.
3. Root model/reasoning выбираются в текущем чате. Project config не
   переписывается при выборе шаблона.
4. Проверьте:

```text
python -B scripts/generate_execution_slots.py --check
python -B scripts/system_audit.py --strict
python -B scripts/model_execution_self_test.py
```

5. Для Agent Control Center подключите
   `frontend/model-execution/model-execution-settings.mjs` к существующему
   backend host через `backend/model_execution/api.py`. Отдельный сервер не
   требуется.

Комплект не содержит API keys, credentials, персональных абсолютных путей или
зависимости от LocalAppData. Global Codex config системой не изменяется.

## Lifecycle проекта

Выбранная папка сначала проходит read-only inspection. Установка, repair и
update выполняются через `scripts/project_lifecycle.py` и никогда не
распаковывают package поверх проекта вслепую. Абсолютный путь используется
только локальным host UI и не записывается как identity в install state.

Runtime, backups и baselines хранятся в `.agent-system/` и не переносятся.
Tracked `current-session.json` в чистом шаблоне содержит generation `0` и
пустые active IDs.
