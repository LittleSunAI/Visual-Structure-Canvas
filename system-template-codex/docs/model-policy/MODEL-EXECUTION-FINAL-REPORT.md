# Model Execution v2 — финальный отчёт

Дата локальной проверки: 2026-07-25.

## Итог

Project-local модель исполнения версии `2.0.0-codex` внедрена вручную, без
запуска agent-dev workflow. Реализованы:

- режимы `agent-routing` и `current-chat-only`;
- встроенные профили Simple, Ordinary и Complex, Custom-профили и scope
  `TASK → task type → project → global snapshot → Ordinary`;
- 15 логических ролевых контрактов;
- 36 детерминированных execution slots
  (`3 capabilities × 3 models × 4 reasoning levels`);
- Preview/Apply со stale revision protection, Save/Delete профилей и pending
  reroute для locked TASK;
- upward-only escalation с сохранением reasoning;
- immutable route snapshot, runtime receipts и честная single-session
  семантика для `current-chat-only`;
- миграция v11/v1 полей с backup, rollback, сохранением неизвестных полей и
  идемпотентностью;
- framework-neutral backend API и встраиваемый Web Component для Agent Control
  Center;
- обновлённые команды, skills, документация, аудит и package manifest.

## Проверки

| Набор | Результат |
|---|---:|
| Model execution core | PASS 22/22 |
| Model execution migration | PASS 7/7 |
| Model routing | PASS 12/12 |
| Полный workflow | PASS 27/27 |
| Context optimization | PASS 21/21 |
| Security negatives | PASS 19/19 |
| Native structure | PASS 11/11 |
| Legacy migration/rollback | PASS 6/6 |
| Existing-project adoption | PASS 5/5, один privilege-dependent symlink case skipped |
| SPEC flow | PASS 3/3 |
| UI store | PASS 10/10 |
| Generated slots/contracts | PASS, 36/15 |
| Skill manifest | PASS, 9 skills |
| Strict system audit | PASS, без warnings |
| Python compile / JavaScript syntax | PASS |
| Чистая копия по package manifest | PASS: audit, manifest, core 22/22 |

Параллельный тестовый запуск один раз столкнулся с временной блокировкой файла
Windows (`WinError 32`). Результат не засчитывался: наборы были повторены
последовательно и прошли. Тест переведён в изолированную runtime-зону, оставшийся
временный каталог удалён.

## Чистота и переносимость

- Глобальная конфигурация Codex и пользовательские каталоги не изменялись.
- В `docs/specs/active` и `docs/tasks/active` находятся только `.gitkeep`.
- Runtime logs, history, migration backups, test runs, `.git` и Python cache не
  входят в package manifest.
- Новые config/contracts/slots используют только относительные project paths.
- Commit и push не выполнялись.
- Перенос выполняется копированием project tree по `PACKAGE-MANIFEST.json`.
- Копия из 234 manifest-файлов развёрнута в отдельной временной папке и там
  независимо прошла strict audit, package check и model execution core 22/22.

## Непроверенные внешние интеграции

Исходников host-приложения Agent Control Center в репозитории нет. Поэтому
Web Component, store и API-контракт проверены отдельно, но HTTP binding и
визуальное поведение внутри реального host не могут быть подтверждены здесь.
Подключённый браузер в текущей среде также отсутствует, поэтому реальный
скриншотный smoke не выполнен.

Строгий live Codex CLI probe требует действующей внешней авторизации; baseline
probe получил HTTP 401. Код не выдаёт requested model за observed runtime и
остаётся fail-closed при отсутствии receiver/model metadata.

Локальный переносимый комплект готов, но полный acceptance исходного ТЗ требует
двух внешних подтверждений: host-интеграции Agent Control Center и
авторизованного live CLI runtime.

MODEL_EXECUTION_SYSTEM_CHANGES_REQUIRED
