# Логирование проекта

`tool_id: project-logging`

## Назначение и выбор

Планирование, установка и проверка проектного логирования; отдельно — настройка уже установленного runtime. Для чтения общего журнала Canvas не требуется устанавливать логирование в проект.

## Вход, роли, документы

Scope, preset/уровни/категории, выбранные преобразования существующих логов, план и ревизия установленного manifest. Четыре роли: loggingAnalyzer, loggingPlanReviewer, loggingVerifier, loggingAdvisor; roleProfiles имеют model/reasoningEffort/instructions.

## Действия и доступность

**Доступность Ассистенту:** чтение и допустимое управление — через read_canvas_control/detail и control_canvas_execution. Наличие запуска, условий и отдельных ответов проверяй по текущему descriptor/выданной команде; native методы ниже не вызывай как обход. См. [доступность команд](common.md#доступность-команд-и-управление).

Native service/IPC: анализ/план/применение, чтение операций и событий, profile update, pause/stop/resume. Для пассивного чтения использовать preferencesReadonly/manifestReadonly/profileSnapshotReadonly/operationReadonly/operationsReadonly/eventsReadonly и native provider; обычные варианты методов могут иметь иной lifecycle.

Продолжение принятой операции: `advance_canvas_work` читает ближайшую границу по её draftRef и принимает только выданный stepRef. Подключён переход после проверенного плана REVIEWING к штатному apply writer в той же operationId. Для служебного обращения требуется отдельное inTool=automatic этой подготовки/проекта; политика конкретной подготовки находится в её policy/policyScope. Это не общий resume и не новая установка. Новый invocation фиксируется native квитанцией, повтор не начинает второй цикл. Ручная пауза/unknown эффект и потерянная primary receipt при сохранённом job не обходятся. Приём в paused queue не означает применения файлов или проверки результата.

Обычному Codex подключён prepare/launch через project-logging launch-options. Подготовка фиксирует полный снимок текущих native preferences и сохранённых моделей; явно определяются scopeKind, reviewBeforeApply и convertExisting. Для изменения preset передай соответствующие level/categories/categoryMode из текущего descriptor. Модели этим входом не переопределяются. Цель передаётся работникам как адресное userRequest. Приём возвращает operationId/queueJobId, не подтверждение установки. Повтор сверяет fingerprint, settings, native cycle и очередь; восстановить разрешено только неизменённый начальный допуск, без обхода ручной паузы. Комплекты материалов этим входом не поддержаны.

## Значения и зависимости

preset errors/behavior/performance/full; level essential/normal/detailed/complete; categories errors/lifecycle/actions/data/external/performance/security/domain, допускаются объявленные дополнительные категории. categoryMode explicit/all, perCategory и excludedCategories. reviewBeforeApply=true переводит к REVIEWING до применения. reconcileBeforeStart и convertExisting/conversionIds — отдельные изменения/предварительные операции, не чтение.

## Результат, события и реакция

COMPLETED outcome installed/partial/empty различаются. empty: поддержанных новых мест нет, исходники не изменены. UNVERIFIED/evidence-gap: добавление сохранено выключенным; не выдавать за успешно включённое логирование. После применения проверять actual manifest/profile и результат verifier. Изменение activeLevel задаёт порог для уже установленных точек и не создаёт отсутствующие точки. normalizeProfile выбирает допустимый level, но не гарантирует clamp к installed.maxLevel. pointRuleEdits/editRevision — служебные следы изменений; public updateProfile принимает enabled/activeLevel/categories/perCategory/maxPerMinute/pointRules/runtimeLimits.

[Общее управление](common.md#доступность-команд-и-управление) относится к исполнению инструмента в проекте, независимо от открытого чата; доступные действия сверяются у владельца.

## Пример

«Добавь логирование ошибок, план сначала согласуем» → errors preset/reviewBeforeApply → план → разрешённое применение → verifier → показать подтверждённый outcome и активность runtime.
## Адресная реакция на события

Применяй [общие правила событий](common.md#общая-реакция-на-события); ниже — особенности этого источника. Смысловые ситуации ниже не гарантируют отдельное событие для каждого внутреннего шага: опирайся на фактически полученное событие и актуальное чтение владельца.

| Ситуация | Что читать | Вывод/действие |
|---|---|---|
| План/установка/проверка завершены | Операция outcome, actual manifest/profile, проверка и включённость | Различить installed/partial/empty/UNVERIFIED и не включать неподтверждённое по общему completed. |

## Настройки установки логирования

Это исходные значения, **не текущий выбор пользователя**; см. [правила настроек](common.md#общие-правила-настроек).

| Поле | Default исходника | Значение и эффект |
|---|---|---|
| `preset` | `"behavior"` | Сохранённый preset данного владельца; не универсальная настройка. |
| `level` | `"normal"` | Уровень устанавливаемого логирования: essential/normal/detailed/complete. |
| `categoryMode` | `"explicit"` | explicit — выбранные категории; all — все категории. |
| `categories` | `["errors","lifecycle","actions","data","external"]` | Включённые категории; область значений определяется владельцем. |
| `excludedCategories` | `[]` | Категории, исключённые из логирования. |
| `perCategory` | `{}` | Уровень логирования конкретной категории. |
| `scopeKind` | `"whole-project"` | Область: весь проект или явно выбранные объекты; точные enum зависят от owner. |
| `includePaths` | `[]` | Явно включённые относительные пути. |
| `reviewBeforeApply` | `false` | Перед применением логирования предъявить план и ждать разрешения. |
| `reconcileBeforeStart` | `false` | Сверка ранее установленного логирования до нового запуска. |
| `convertExisting` | `false` | Преобразовывать выбранные существующие записи логирования. |
| `conversionIds` | `[]` | Точные кандидаты преобразования. |
| `roleProfiles.loggingAnalyzer.model` | `"gpt-5.6-luna"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.loggingAnalyzer.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.loggingAnalyzer.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.loggingPlanReviewer.model` | `"gpt-5.6-luna"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.loggingPlanReviewer.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.loggingPlanReviewer.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.loggingVerifier.model` | `"gpt-5.6-luna"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.loggingVerifier.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.loggingVerifier.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.loggingAdvisor.model` | `"gpt-5.6-luna"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.loggingAdvisor.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.loggingAdvisor.instructions` | `""` | Дополнительные указания роли. |

## Настройки работающего логирования

Этот профиль управляет установленными точками логирования и не заменяет настройки новой установки.

Это исходные значения, **не текущий выбор пользователя**; см. [правила настроек](common.md#общие-правила-настроек).

| Поле | Default исходника | Значение и эффект |
|---|---|---|
| `enabled` | `true` | Включённость данного контура, не статус фактического выполнения. |
| `activeLevel` | `"essential"` | Порог отбора уже установленных точек; повышение уровня не создаёт отсутствующие точки логирования. |
| `categories` | `[]` | Включённые категории; область значений определяется владельцем. |
| `perCategory` | `{}` | Уровень логирования конкретной категории. |
| `maxPerMinute` | `600` | Лимит сообщений одной точки логирования за минуту, 1–100000. |
| `pointRules` | `{}` | Правила конкретной точки: all/off/changes/summary. |
| `pointRuleEdits` | `{}` | Текстовые изменения правил точек. |
| `runtimeLimits.queueRecords` | `4096` | Максимум записей очереди логирования. |
| `runtimeLimits.recordBytes` | `16384` | Лимит байтов одной записи. |
| `runtimeLimits.segmentBytes` | `4194304` | Лимит байтов сегмента, не больше totalBytes. |
| `runtimeLimits.totalBytes` | `268435456` | Общий лимит данных логирования. |
| `runtimeLimits.retentionDays` | `14` | Хранение логов в днях. |
| `runtimeLimits.messageChars` | `2048` | Лимит длины сообщения. |
| `runtimeLimits.fields` | `32` | Лимит числа полей записи. |
| `runtimeLimits.depth` | `4` | Глубина вложенности полей записи, максимум4. |

## Источники и актуальность

Source baseline: 26.10.2026; подключение событий уточнено 30.10.2026. `project-logging/config.js`, `project-logging/service.js`, `project-logging/runtime-limits.js`, `ipc/project-logging.js`, `project-logging/runtime.cjs`. Факты этой карточки сверены по коду, не по текущим пользовательским stores. Installed/runtime приёмка новых функций Ассистента этой редакцией не заявляется.

