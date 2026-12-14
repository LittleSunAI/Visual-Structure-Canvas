# Автотесты

`tool_id: project-autotests`

## Назначение и выбор

Обнаружение, выполнение, диагностика и подготовка тестов в проекте. Не заменяет проверку всего проекта и ручную визуальную приёмку.

## Вход, роли, документы

Выбор существующих paths/kind и фильтров failed/quick/excludeSlow/excludeUi/excludeReal. Роли author создаёт тесты, diagnostician объясняет сбои, reviewer проверяет. Профиль roleProfiles[role]: model/reasoningEffort/instructions. Запуск сохраняет selection, baseline, settings snapshot, отдельные результаты и summary.

## Действия и доступность

**Доступность Ассистенту:** чтение и допустимое управление — через read_canvas_control/detail и control_canvas_execution. Наличие запуска, условий и отдельных ответов проверяй по текущему descriptor/выданной команде; native методы ниже не вызывай как обход. См. [доступность команд](common.md#доступность-команд-и-управление).

Подключён launch-options → prepare_canvas_work → launch_canvas_work. В settingsOverride передаётся только явный selection по descriptor; остальные настройки и модели берутся из сохранённого снимка. Документы не заменяют выбор существующих тестов. При потере квитанции Canvas сверяет исходный native run и приём его ссылки общей очередью; отсутствующий приём восстанавливает для того же run, без нового выполнения.

Native project-autotests: refresh, run, run-state, conversation, control, update-settings, advisor-message, attachments, execution-context/command. overview вызывает recovery/refresh и не является чистым чтением. Для пассивного Центра — settingsReadonly и addressed native provider. Settings write проверяет expectedRevision; stale форма не перезаписывает новую.

## Зависимости

quickSeconds1–300; slowSeconds2–3600 и не меньше quickSeconds; historyLimit10–500. historyDays существует в settings, но не превращать его в доказательство уже выполненной очистки. Фильтры запуска и defaults excludeReal/excludeNetwork различаются; фактический selection snapshot важнее текущего переключателя UI. Набор tests нельзя расширять при чтении результата. Не запускать real/network из-за retry без разрешения.

## Результат, события и реакция

COMPLETED означает завершённый runner, не pass. Читать passed/failed/error/skipped/todo/blocked/canceled, selectionCount/finishedCount, partial/staleResult и exitCode. Изменившиеся baseline файлы делают прошлый результат stale. Остановка подтверждается для собственного Windows дерева; отсутствие процесса по одному списку не достаточная квитанция. Сообщение модели «проверил» не заменяет run results.

[Общее управление](common.md#доступность-команд-и-управление) относится к исполнению инструмента в проекте, независимо от открытого чата; доступные действия сверяются у владельца.

## Пример

«Запусти быстрые unit тесты, без real и UI» → точный selection → runner → summary с покрытием. Диагностика упавшего теста отдельным diagnostician не делает тест пройденным.
selection.kind: unit/integration/ui/smoke/real; selection.paths и флаги quick/failed/excludeSlow/excludeUi/excludeReal — разрешённый whitelist captureSelection. excludeNetwork находится в settings и не является допустимым произвольным полем selection. Нельзя передать вложенный envelope вместо selection.

excludeNetwork/historyDays найдены в сохранённых defaults, но их применение текущим runner/retention не подтверждено: поиск потребителей в project-autotests показывает только исходные settings. Поэтому поле не обещает запрет сети или очистку через30дней. historyLimit, quickSeconds и slowSeconds имеют реальные потребители.

Readonly owner явно маркирует unappliedSchemaFields: excludeUi/excludeReal/excludeNetwork/historyDays. Действующие excludeUi/excludeReal должны быть записаны в historical selection; пороги quick/slow — фильтры выбора по длительности, не таймаут runner.

## Адресная реакция на события

Применяй [общие правила событий](common.md#общая-реакция-на-события); ниже — особенности этого источника. Смысловые ситуации ниже не гарантируют отдельное событие для каждого внутреннего шага: опирайся на фактически полученное событие и актуальное чтение владельца.

| Ситуация | Что читать | Вывод/действие |
|---|---|---|
| Runner закончил набор | Сохранённый selection, результаты тестов, partial/staleResult/exitCode | Сообщить фактический итог; диагностика не подменяет повторный подтверждённый run. |

## Настройки: исходные значения

Это исходные значения, **не текущий выбор пользователя**; см. [правила настроек](common.md#общие-правила-настроек).

| Поле | Default исходника | Значение и эффект |
|---|---|---|
| `quickSeconds` | `2` | Порог быстрого теста, 1–300 секунд. |
| `slowSeconds` | `30` | Порог долгого теста, 2–3600 секунд, не меньше quickSeconds. |
| `excludeUi` | `false` | Поле schema defaults Автотестов; фактический фильтр берётся из selection.excludeUi, не из этого поля. |
| `excludeReal` | `true` | Поле schema defaults Автотестов; фактический фильтр берётся из selection.excludeReal, не из этого поля. |
| `excludeNetwork` | `true` | Сохранённое поле defaults Автотестов; в просмотренном runner нет потребителя этого флага, не доказательство сетевой изоляции. |
| `historyLimit` | `50` | Лимит выдачи истории Автотестов, 10–500; не доказательство физического удаления остальных запусков. |
| `historyDays` | `30` | Сохранённое поле defaults Автотестов; потребитель очистки по дням в текущем service не найден. |
| `roleProfiles.author.model` | `"gpt-5.6-luna"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.author.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.author.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.diagnostician.model` | `"gpt-5.6-luna"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.diagnostician.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.diagnostician.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.reviewer.model` | `"gpt-6-astra"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.reviewer.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.reviewer.instructions` | `""` | Дополнительные указания роли. |

## Источники и актуальность

Source baseline: 26.10.2026; подключение событий уточнено 30.10.2026. `project-autotests/store.js`, `project-autotests/service.js`, `ipc/project-autotests.js`, `ui/project-autotests-mode.js`, `project-autotests/control-center-readonly.js`. Факты этой карточки сверены по коду, не по текущим пользовательским stores. Installed/runtime приёмка новых функций Ассистента этой редакцией не заявляется.

