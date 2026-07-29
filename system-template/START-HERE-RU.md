# Начните здесь

Это переносимый project-local OpenAI Codex control plane версии
**2.1.0-codex**.

Перед первым workflow выберите режим исполнения в Agent Control Center:

- `agent-routing` — роли запускаются через project-local execution slots;
- `current-chat-only` — вся работа остаётся в текущем чате без custom agents.

Профиль `Ordinary` используется по умолчанию. `Simple`, `Complex` и Custom
можно предварительно проверить через Preview и только затем применить через
Apply. Настройки находятся в `agent-system.config.json`; глобальная конфигурация
Codex и пользовательские каталоги не изменяются.

Для новой или существующей папки сначала выполните read-only inspection:
`python -B scripts/project_lifecycle.py --action inspect --project <ПАПКА>`.
Install/Repair/Update, cleanup TASK и reset цикла всегда начинаются с Preview.

1. Откройте папку проекта в VS Code.
2. Откройте **Codex Sidebar** и новый chat в этой папке.
3. Для существующего или скопированного проекта напишите:
   `Используй $agent-dev-resume и безопасно продолжи проект.`
4. Для нового ТЗ: `Используй $agent-dev-spec и создай locked SPEC.`
5. Перед кодом: `Используй $agent-dev-prebuild.`
6. Для обычной реализации: `Используй $agent-dev-build-smart.`
7. Для максимального режима: `Используй $agent-dev-build-full.`

Список workflows открывается через `/skills`. Статус можно спросить обычной
фразой: `Используй $agent-dev-control и покажи статус.`

Подробнее: `README-RU.md`, `MODEL-PROFILES-RU.md`,
`docs/model-policy/EXECUTION-MODES-RU.md`, `CODEX-SETUP-RU.md` и
`CODEX-COMMANDS-RU.md`.
