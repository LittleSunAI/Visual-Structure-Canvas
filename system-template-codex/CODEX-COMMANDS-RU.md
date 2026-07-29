# Команды и skills Codex

В Codex нет созданных этой системой custom slash-команд. Откройте `/skills`,
упомяните `$skill-name` или напишите обычную фразу.

| Старый workflow | Native Codex |
|---|---|
| `/resume-project` | `$agent-dev-resume` |
| `/spec`, `/idea` | `$agent-dev-spec` |
| `/pre-build-audit` | `$agent-dev-prebuild` |
| `/build` | `$agent-dev-build-smart` |
| `/build-full` | `$agent-dev-build-full` |
| `/check`, `/visual-check`, `/review` | `$agent-dev-quality` |
| `/status`, `/stop`, `/continue`, `/retry`, `/defer`, `/waive`, `/change`, levels | `$agent-dev-control` |
| `/setup-project`, `/upgrade-system`, `/audit-system` | `$agent-dev-audit` |
| помощь/model guide | `$agent-dev-help` |

Примеры: `Проверь по полной`, `Быстро проверь TASK-123`, `Остановись`,
`Продолжай`, `Попробуй ещё раз`, `Отложи эту проверку`, `Принимаю риск`,
`Я ошибся, измени решение`. Skill control распознаёт эти фразы, но не начинает
реализацию только из-за смены verification level.

