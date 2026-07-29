# Модели и выполнение

Model Execution v2 управляет тем, кто выполняет каждый этап. Quick / Standard /
Full отдельно определяют обязательные проверки и evidence.

## Режимы

- `agent-routing` — проект использует явный profile и generated custom-agent
  slots. Каждая из 15 ролей получает собственные Model + Reasoning.
- `current-chat-only` — project custom agents не вызываются; все role contracts
  последовательно выполняет текущий чат Codex. Review помечается
  `single-session`, а фактическая модель остаётся `null`, если runtime её не
  сообщил.

Переключение режима не удаляет сохранённый профиль.

## Шаблоны

- **Простой** — Luna на всех 15 этапах, escalation по умолчанию выключен.
- **Обычный** — Terra для смысловой работы, Luna только для inventory и
  mechanical implementation; потолок escalation Terra.
- **Сложный** — Terra для context/обычной реализации, Sol для требований,
  решений, критической реализации и review; Luna отсутствует.
- **Свой** — любая явная пара Luna/Terra/Sol + Low/Medium/High/XHigh для каждой
  роли. Система не оценивает и не исправляет ручной выбор.

Save сохраняет reusable profile, но не применяет его. Apply сначала создаёт
preview с source revision и effective diff. Изменение locked TASK создаёт
pending reroute и не переписывает старый route.

Automatic escalation отделён от шаблона и допускает только Luna → Terra → Sol с
тем же Reasoning. Основанием служит только structured reason, не фраза
«задача сложная».

Подробные exact matrices: `docs/model-policy/SCHEMA.md`.
