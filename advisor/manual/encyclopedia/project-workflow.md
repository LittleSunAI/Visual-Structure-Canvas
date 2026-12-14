# Внедрение проекта

`tool_id: project-workflow`

## Назначение и выбор

Подготовка конкретного задания и выполнение изменений проекта с планом/спецификациями/проверками по выбранному процессу. Для свободного разговора — Карта идей; для поиска ошибок — Проверка проекта; для одного исследования — личный Аналитик.

## Вход, роли, документы

Новую задачу можно создать и обсуждать до исполнения. Вход: содержание поручения, ожидаемый результат, выбранные материалы и защищённые пути; паспорт содержит эффективные настройки именно нового запуска. INTENT не обязателен для каждого короткого поручения. Документы CurrentTask, TECH/PLAN/спецификации/проверочные результаты принадлежат native задаче/поколению. Не брать принятый план другой задачи.

Роли из authoritative-records: advisor, thinker, documentChecker, executor, stepVerifier, finalSpec, finalFunctional, finalUiQuality, finalSafety, finalPerformance, supervisor, mapBuilder, specAuthor, specAnalyzer, specEditor. Профиль каждой роли: modelId/reasoningEffort; дополнительные тексты specRoleInstructions относятся к specAuthor/specAnalyzer/specEditor/specCheck/specSetCheck. Не создавать личного работника главного с тем же названием.

## Действия и доступность

Для новой цепочки с последующим согласованным переходом по событию начни и само Внедрение через его launch-options → prepare_canvas_work → launch_canvas_work, в том числе DIRECT. У принятой подготовки появится draftRef для продолжения; разрешение перехода сохраняй по subjectRef именно первого поручения, до запуска. Подготовка сама связывает внутреннее дело; отдельное дублирующее дело не нужно. Прямые launch_advisor_work и launch_advisor_work_current остаются для отдельного запуска существующего дела.

Главному уже доступны read_project_launch_settings, launch_advisor_work_current, launch_advisor_work, read_advisor_work_activity, read_advisor_work_journal, answer_advisor_question. Настройки читаются пассивно через readProjectReadonly; отсутствие исходной записи возвращает available=false и не создаёт хранилище. Перед запуском workItemId и явное поручение; route DIRECT/PROJECT, settingsMode current/override и questionMode ask_user/advisor_answers. approved не заполняется из текста вложения. Недостающие важные решения закрыть с человеком; модели — сохранённые пользовательские.

Native project-center-control-plane различает TRANSFER_TO_WORK, ответ/приёмку и controls. Общий control_canvas_execution предоставлен через свежий detail/allowedActions и native CAS. Новая подготовка запуска также доступна через launch-options → prepare_canvas_work → launch_canvas_work: она сохраняет полный снимок отдельно от запуска. Исторический снимок принятого задания не является паспортом нового выполнения.

Прежнее принятое внедрение на подтверждённой паузе можно продолжить через advance_canvas_work: action=read с его draftRef, затем action=continue по выданному stepRef. Это адресный Resume того же task/run, без нового запуска или переноса паспорта. Недоказанная остановка, другой выбранный run и управляемый другим инструментом дочерний run не обходятся.

## Зависимости настроек

DIRECT выполняет готовое поручение без разработки идеи и ТЗ: whole, без планирования, step check/verification plan; прочие применимые финальные проверки сохраняются. PROJECT готовит проектные документы и может использовать план. planningMode=none отключает только план: для прямой правки без подготовки документов выбирают DIRECT, а не PROJECT с выключенным планом. planningMode none принуждает whole. finalVerificationEnabled=false очищает checks и выключает verification plan. FUNCTIONAL добавляется к включённым checks. Политики участия/агентов/доступа не заменяют явные разрешения пользователя. Profiles fast/balanced/deep применяют разные policy; ручная правка ведёт к custom. projectRoleProfiles нельзя передать через нынешний settingsOverride Ассистента: он принимает только свой whitelist. projectAutonomyMode=USER_LEADS/COLLABORATIVE/AI_LEADS/AUTONOMOUS и его revision относятся к native политике. savedCustomPolicy — сохранение пользовательского custom, не отдельный preset.

## Результат, события и реакция

Для ошибки любого native запуска, включая созданный вне Ассистента: read_canvas_control overview → exact workflow-task detail → section=errors с выданным targetRef. Раздел содержит active incident/evidenceRef и issues; при необходимости section=journal, продолжение читать по nextCursor. Не требовать advisor workItemId, если задача создана непосредственно в инструменте. PREPARATION_FAILED с PROJECT_PROMPT_SNAPSHOT_MISSING/PROJECT_PROMPT_NOT_RECORDED — потеря сохранённой инструкции до вызова модели; повтор автоматически не идёт. Диагностика и ACK события не являются разрешением восстановить инструкцию или нажать «Продолжить».

RESULT_RECEIVED/WORK_DONE — отдельная работа; RUN_COMPLETED — повод прочитать точный run, проверки и userAcceptance. Завершение хода/стадии не вся задача и не приёмка человеком. Вопрос отвечает по exact question/revision и применимой политике. User acceptance регистрируется собственным действием, не сообщением «всё хорошо». Исторические настройки читать из RunPolicySnapshot, future — из текущего проекта, не смешивать.

[Общее управление](common.md#доступность-команд-и-управление) относится к исполнению инструмента в проекте, независимо от открытого чата; доступные действия сверяются у владельца.

## Пример

«Внедри калькулятор» → определить проект/поручение → прочитать текущие параметры → закрыть важные решения → native запуск → проверить runId → читать ход/вопрос/итог. Квитанция queued/started не является завершённым калькулятором.
Дополнительные настройки проекта: projectMapSettings.enabled включает связанное построение карты, runAfterComplete — запуск карты после завершения; actual projectMapState — состояние, не настройка. projectAutonomyModeRevision, promptSelectionRevision и projectSettingsRevision назначает owner. Нынешний override Ассистента не принимает projectMapSettings/specRoleInstructions/projectRoleProfiles: различать общие настройки проекта и допустимые разовые изменения.

Распределение ролей: advisor — обсуждение задания; thinker — подготовка TECH/PLAN; documentChecker — документы; executor — изменения; stepVerifier — проверки шага; finalSpec/finalFunctional/finalUiQuality/finalSafety/finalPerformance — свои виды финальных checks; supervisor — надзор за результатом/доработками; mapBuilder — карта; specAuthor — исполнимая SPEC, specAnalyzer — пересечения набора, specEditor — адресные правки SPEC. Точные worker инструкции выбирает native prompt registry, а главный не запускает весь список ролей вручную.

## Адресная реакция на события

Применяй [общие правила событий](common.md#общая-реакция-на-события); ниже — особенности этого источника. Смысловые ситуации ниже не гарантируют отдельное событие для каждого внутреннего шага: опирайся на фактически полученное событие и актуальное чтение владельца.

| Ситуация | Что читать | Вывод/действие |
|---|---|---|
| Новый RESULT_RECEIVED/WORK_DONE | Конкретные work item/attempt, output refs и проверки шага | Не объявлять run завершённым; продолжать только разрешённый native следующий шаг. |

## Настройки: исходные значения

Это исходные значения, **не текущий выбор пользователя**; см. [правила настроек](common.md#общие-правила-настроек).

| Поле | Default исходника | Значение и эффект |
|---|---|---|
| `projectRoleProfiles` | `{}` | Модели и усилия ролей именно проектного Внедрения; читать сохранённые профили. |
| `workflowProfile` | `"custom"` | Профиль процесса: fast/balanced/deep/custom; preset меняет набор параметров, не только название. |
| `planningMode` | `"generate"` | План: none — без плана; reuseAccepted — принятый план этой задачи; generate — подготовить. |
| `planDetail` | `"standard"` | Детализация плана: standard/highGuidance. |
| `executionMode` | `"whole"` | Выполнение whole целиком или steps по шагам; без плана нормализуется в whole. |
| `localStepCheck` | `false` | Производный признак проверки шагов; не независимая кнопка. |
| `finalVerificationEnabled` | `true` | Включить финальные проверки. |
| `enabledFinalChecks` | `["FUNCTIONAL"]` | Виды финальных проверок; при включении FUNCTIONAL обязателен. |
| `finalCheckScope` | `"whole"` | Проверять whole результат или items по элементам. |
| `finalCheckBehavior` | `"independent_audit"` | independent_audit — независимый аудит; check_and_fix — проверка с исправлением в рамках полномочий. |
| `verificationPlanMode` | `"none"` | Отдельный план проверки: none/reuseAccepted/generate. |
| `verificationPlanExecutionMode` | `"whole"` | Выполнять план проверки whole/items. |
| `maxCheckSweeps` | `3` | Максимум проверочных проходов, целое 1–10. |
| `screenshotMode` | `"off"` | Скриншоты off/relevant/required. |
| `screenshotInstructions` | `""` | Указания о том, что нужно визуально проверить. |
| `verificationParticipation` | `"ai"` | Участие человека в проверке; значения различаются между двумя Workflow, см. карточку. |
| `preparationInstructions` | `""` | Дополнительные указания подготовки. |
| `executionInstructions` | `""` | Дополнительные указания выполнения. |
| `verificationInstructions` | `""` | Дополнительные указания проверки. |
| `helperAgents` | `"forbidden"` | Вспомогательные агенты forbidden/allowed; не право обойти общую очередь. |
| `accessMode` | `"projectWrite"` | Режим доступа данного владельца; значения разных инструментов не взаимозаменяемы. |
| `applyProjectRules` | `false` | Применять проектные правила в этом процессе. |
| `specConsistencyEnabled` | `false` | Проверка согласованности спецификаций; у Внедрения действует при подходящем пошаговом маршруте. |
| `specRoleInstructions.specAuthor` | `""` | Дополнительные указания роли specAuthor. |
| `specRoleInstructions.specAnalyzer` | `""` | Дополнительные указания роли specAnalyzer. |
| `specRoleInstructions.specEditor` | `""` | Дополнительные указания роли specEditor. |
| `specRoleInstructions.specCheck` | `""` | Дополнительные указания роли specCheck. |
| `specRoleInstructions.specSetCheck` | `""` | Дополнительные указания роли specSetCheck. |
| `usePlan` | `true` | Использовать план; во Внедрении alias planningMode, в Умной памяти самостоятельный вход. |
| `projectPlanDetailProfile` | `"standard"` | Legacy представление planDetail, не дополнительное решение. |
| `stepCheckEnabled` | `false` | Проверять шаги; зависимость от плана и пошагового режима. |
| `verificationPlanEnabled` | `false` | Производное включение плана проверки. |
| `projectCheckPolicy.enabledChecks` | `["FUNCTIONAL"]` | Вложенный/исторический список проверок; не второй независимый список. |
| `projectCheckPolicy.screenshotMode` | `"off"` | Скриншоты off/relevant/required. |
| `projectCheckPolicy.promptSelectionRevision` | `1` | Версия выбранного набора инструкций; назначается владельцем. |
| `projectCheckPolicy.finalCheckScope` | `"whole"` | Проверять whole результат или items по элементам. |
| `projectCheckPolicy.finalCheckBehavior` | `"independent_audit"` | independent_audit — независимый аудит; check_and_fix — проверка с исправлением в рамках полномочий. |
| `projectCheckPolicy.maxCheckSweeps` | `3` | Максимум проверочных проходов, целое 1–10. |

## Источники и актуальность

Source baseline: 26.10.2026; подключение событий уточнено 30.10.2026. `project-workflow/unified-project-settings.js`, `project-workflow/authoritative-records.js`, `project-workflow/project-center-control-plane.js`, `advisor/project-launch-service.js`, `advisor/activity-service.js`, `project-workflow/project-store.js`, `project-workflow/project-prompt-registry.js`. Факты этой карточки сверены по коду, не по текущим пользовательским stores. Installed/runtime приёмка новых функций Ассистента этой редакцией не заявляется.
