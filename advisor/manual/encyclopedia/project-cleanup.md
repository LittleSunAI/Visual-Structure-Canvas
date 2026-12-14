# Очистка проекта

`tool_id: project-cleanup`

## Назначение и выбор

Исследование и контролируемая очистка выбранных категорий проекта. Не универсальная команда удаления каталогов/старых сборок и не право удалить пользовательские материалы.

## Вход, роли, документы

Сессия, scope whole-project/selected, includePaths/protectedPaths, категории и политика. Девять ролей: cleanupAdvisor, cleanupAnalyzer, cleanupSafetyReviewer, cleanupExecutionSpecifier, cleanupVerificationPlanner, cleanupExecutor, cleanupBatchVerifier, cleanupFinalVerifier, cleanupReconciler. Отдельные анализ, проверка безопасности, план/пакеты исполнения и итог.

## Действия и доступность

Продолжение после анализа в принятой сессии: advance_canvas_work читает границу по draftRef, затем принимает выданный stepRef для REVIEWING→PLANNING. Настройки не меняются, новая сессия не создаётся; сохраняется отдельная квитанция следующего native цикла. Фоновый вызов требует действующего inTool этой подготовки/проекта, а не только answerOwner или route. Локальные разрешения видны в preparation.policy/policyScope. Общая пауза проекта остаётся, ручная пауза/неизвестный эффект не обходятся. Принятие planning в очередь не доказывает очистку или удаление.

**Доступность Ассистенту:** чтение и допустимое управление — через read_canvas_control/detail и control_canvas_execution. Наличие запуска, условий и отдельных ответов проверяй по текущему descriptor/выданной команде; native методы ниже не вызывай как обход. См. [доступность команд](common.md#доступность-команд-и-управление).

Через launch-options/prepare_canvas_work/launch_canvas_work подключён вход создания native сессии очистки. Перед запуском явно задаются scopeKind, policy, confirmation и autoContinue; остальные параметры и модели — из текущих настроек Очистки. autoContinue относится к границам самой очистки, не к запуску следующего инструмента. Материалы отдельного комплекта этим входом не поддержаны; область задаётся путями проекта. Одна квитанция подтверждает принятие, а не анализ/удаление. Потерянная квитанция сверяется с сохранённой исходной сессией и очередью; ручная пауза или изменённое состояние не обходятся новым запуском.

Native ProjectCleanupService через ipc/project-cleanup.js: создать/обсудить, analyze/start/resume, принять нужные решения, pause/stopNow; конкретный accepted план и guarded-file-operation обязательны. Settings/read overview, которые создают каталог/восстанавливают сессию, не заменяют provider readonly.

## Значения и зависимости

searchPreset code/interface/dependencies/safe/full/custom. Категории: code/files/resources/styles/localization/dependencies/configuration/artifacts/test-leftovers/adapters/feature-flags/compatibility/public-contracts/migrations. custom использует явный categories; остальные preset вычисляют свой набор. depth fast/normal/deep; policy proven/verified/extended; confirmation basic/standard/full; executionStrategy automatic/batches/single-safe-pass. autoContinue относится к внутренним границам этой очистки; не отменяет явную паузу/проверку человека.

## Результат, события и реакция

Проверять фактически выполненные пакеты, summary/пропуски/ошибки и final verification. COMPLETED не означает, что удалён каждый кандидат. PAUSED/STOPPED/RECOVERY_REQUIRED требуют своего продолжения/сверки; unknown hold не освобождается. Не обещать очистку после одного отчёта Аналитика.

[Общее управление](common.md#доступность-команд-и-управление) относится к исполнению инструмента в проекте, независимо от открытого чата; доступные действия сверяются у владельца.

## Пример

«Найди неиспользуемые ресурсы, сначала покажи план» → анализ/проверка безопасности → предъявить подтверждённые кандидаты → применять только после положенного решения.
Смысл ролей: cleanupAdvisor — разговор; cleanupAnalyzer — кандидаты; cleanupSafetyReviewer — безопасность; cleanupExecutionSpecifier — исполнимое поручение; cleanupVerificationPlanner — проверки; cleanupExecutor — изменения; cleanupBatchVerifier — проверка пакета; cleanupFinalVerifier — итог; cleanupReconciler — сверка состояния. Отдельный worker result не вся очистка.

## Адресная реакция на события

Применяй [общие правила событий](common.md#общая-реакция-на-события); ниже — особенности этого источника. Смысловые ситуации ниже не гарантируют отдельное событие для каждого внутреннего шага: опирайся на фактически полученное событие и актуальное чтение владельца.

| Ситуация | Что читать | Вывод/действие |
|---|---|---|
| Готов план или пакет очистки | Принятый план/категории, actual batch journal, пропуски/ошибки и защищённые пути | Соблюдать confirmation/границу; не считать исследование выполненным удалением. |

## Настройки: исходные значения

Это исходные значения, **не текущий выбор пользователя**; см. [правила настроек](common.md#общие-правила-настроек).

| Поле | Default исходника | Значение и эффект |
|---|---|---|
| `searchPreset` | `"safe"` | Набор категорий поиска Очистки: code/interface/dependencies/safe/full/custom. |
| `categories` | `["code","files","resources","styles","localization","dependencies","configuration","artifacts","test-leftovers"]` | Включённые категории; область значений определяется владельцем. |
| `depth` | `"normal"` | Глубина разбора; enum конкретного инструмента см. ниже. |
| `policy` | `"verified"` | Очистка: proven/verified/extended — политика допуска кандидатов. |
| `confirmation` | `"standard"` | Очистка: basic/standard/full — уровень подтверждения. |
| `executionStrategy` | `"automatic"` | Очистка: automatic/batches/single-safe-pass. |
| `autoContinue` | `true` | Переход через внутренние границы Очистки; не разрешение следующего инструмента. |
| `scopeKind` | `"whole-project"` | Область: весь проект или явно выбранные объекты; точные enum зависят от owner. |
| `includePaths` | `[]` | Явно включённые относительные пути. |
| `protectedPaths` | `[]` | Пути, защищённые от изменения. |
| `roleProfiles.cleanupAdvisor.model` | `"gpt-5.6-luna"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.cleanupAdvisor.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.cleanupAdvisor.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.cleanupAnalyzer.model` | `"gpt-5.6-luna"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.cleanupAnalyzer.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.cleanupAnalyzer.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.cleanupSafetyReviewer.model` | `"gpt-6-astra"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.cleanupSafetyReviewer.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.cleanupSafetyReviewer.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.cleanupExecutionSpecifier.model` | `"gpt-6-astra"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.cleanupExecutionSpecifier.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.cleanupExecutionSpecifier.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.cleanupVerificationPlanner.model` | `"gpt-6-astra"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.cleanupVerificationPlanner.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.cleanupVerificationPlanner.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.cleanupExecutor.model` | `"gpt-5.6-luna"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.cleanupExecutor.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.cleanupExecutor.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.cleanupBatchVerifier.model` | `"gpt-5.6-luna"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.cleanupBatchVerifier.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.cleanupBatchVerifier.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.cleanupFinalVerifier.model` | `"gpt-5.6-luna"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.cleanupFinalVerifier.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.cleanupFinalVerifier.instructions` | `""` | Дополнительные указания роли. |
| `roleProfiles.cleanupReconciler.model` | `"gpt-6-astra"` | Точный сохранённый ID модели роли; исходный default не текущий пользовательский выбор. |
| `roleProfiles.cleanupReconciler.reasoningEffort` | `"high"` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.cleanupReconciler.instructions` | `""` | Дополнительные указания роли. |

## Источники и актуальность

Source baseline: 26.10.2026; подключение событий уточнено 30.10.2026. `project-cleanup/constants.js`, `project-cleanup/service.js`, `project-cleanup/store.js`, `project-cleanup/guarded-file-operation.js`, `ipc/project-cleanup.js`. Факты этой карточки сверены по коду, не по текущим пользовательским stores. Installed/runtime приёмка новых функций Ассистента этой редакцией не заявляется.

