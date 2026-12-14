# Умная память — отдельный контур исполнения

`tool_id: smart-memory`

## Назначение и выбор

Существующий continuous-workflow контур задач/капсул, планов, исполнения и проверок. Не личная memory Ассистента и не project-workflow Внедрение. Сохранить обе системы и их независимые адреса.

## Вход, роли, документы

Native task/capsule, source/plan package и settings snapshot. routes analysisPlan/execution/verification и отдельный stepCheckProfile задают модели/усилия, tier ID разрешает штатный model router. Не переносить projectRoleProfiles/uppercase checks из другого Workflow. Принятые документы и capsules связываются владельцем.

## Действия и доступность

Часть capabilities/состояния видна старому обзору, но собственного полного launch/control tool главного для этого контура нет. Native continuous-workflow и Центр имеют свой owner smart-memory. Создание/активация/управление идут через его native очередь, не ручное редактирование капсул.

## Значения и зависимости

preset fast/balanced/deep/custom; usePlan, planSource attached/generated, planChoicePackageId, implementationMode whole/steps, planDecompositionMode standard/detailed. finalChecks spec/safety/performance/functional; verificationLevel и stepVerificationLevel производные/legacy, не второй набор решений. Без плана implementationMode whole, step checks и отдельный verification plan выключаются. independentStepReview только steps+free. visualVerificationMode off/when_applicable/required; verificationParticipation ai/user_ai; agentMode solo/free; accessMode workspaceWrite/fullAccess. applyProjectRulesToSmartMemory отдельный opt-in, не обычный чат.

## Результат, события и реакция

Читать точную задачу/попытку, текущую активацию плана, результаты шагов/финальных checks и user ожидание. Результат одного хода не завершение capsule workflow. Не возобновлять старые cancelled routes/привязки по обнаруженной истории. Unknown/resources/manual pause сохраняют свои fences.

[Общее управление](common.md#доступность-команд-и-управление) относится к исполнению инструмента в проекте, независимо от открытого чата; доступные действия сверяются у владельца.

## Пример

«Покажи состояние прежней задачи Умной памяти» → native smart-memory карточка, без преобразования её в новую задачу project-workflow и без нового model run.
## Адресная реакция на события

Применяй [общие правила событий](common.md#общая-реакция-на-события); ниже — особенности этого источника. Смысловые ситуации ниже не гарантируют отдельное событие для каждого внутреннего шага: опирайся на фактически полученное событие и актуальное чтение владельца.

| Ситуация | Что читать | Вывод/действие |
|---|---|---|
| Готов шаг/проверка собственного Workflow | Его capsule/task/run/активация плана и native receipt | Не резюмировать как завершённое project-workflow поручение другого владельца. |

## Настройки: исходные значения

Это исходные значения, **не текущий выбор пользователя**; см. [правила настроек](common.md#общие-правила-настроек).

| Поле | Default исходника | Значение и эффект |
|---|---|---|
| `enabled` | `false` | Включённость данного контура, не статус фактического выполнения. |
| `applyProjectRulesToSmartMemory` | `false` | Отдельное включение правил проекта для Умной памяти. |
| `preset` | `"balanced"` | Сохранённый preset данного владельца; не универсальная настройка. |
| `usePlan` | `true` | Использовать план; во Внедрении alias planningMode, в Умной памяти самостоятельный вход. |
| `planSource` | `"generated"` | attached/generated — источник плана Умной памяти. |
| `planChoicePackageId` | `null` | Выбранный пакет готового плана, а не произвольный старый план. |
| `implementationMode` | `"whole"` | Выполнение Умной памяти whole/steps. |
| `planDecompositionMode` | `"standard"` | План Умной памяти standard/detailed. |
| `verificationLevel` | `"work"` | Умная память: производный none/quick/work/full от выбранных finalChecks. |
| `stepVerificationLevel` | `"none"` | Legacy описание проверки шага quick/none. |
| `stepCheckEnabled` | `false` | Проверять шаги; зависимость от плана и пошагового режима. |
| `finalChecks` | `["spec","safety","functional"]` | Проверки Умной памяти: spec/safety/performance/functional. |
| `plannerChecksEnabled` | `true` | Migration alias useVerificationPlan, не независимое поле. |
| `useVerificationPlan` | `true` | Отдельный план проверки; без основного плана выключается. |
| `finalVerificationMode` | `"whole"` | Финальные проверки Умной памяти whole/items. |
| `maxCorrectionCycles` | `3` | Число циклов исправлений Умной памяти 1–10. |
| `visualVerificationMode` | `"when_applicable"` | off/when_applicable/required. |
| `analysisInstructions` | `""` | Дополнительные указания анализа. |
| `implementationInstructions` | `""` | Дополнительные указания исполнения. |
| `verificationInstructions` | `""` | Дополнительные указания проверки. |
| `verificationParticipation` | `"ai"` | Участие человека в проверке; значения различаются между двумя Workflow, см. карточку. |
| `agentMode` | `"solo"` | Умная память: solo/free. |
| `independentStepReview` | `false` | Независимая проверка шага; только steps и free. |
| `accessMode` | `"workspaceWrite"` | Режим доступа данного владельца; значения разных инструментов не взаимозаменяемы. |
| `stepCheckProfile.modelId` | `"tier:medium"` | Точный ID модели; не подбирать замену самостоятельно. |
| `stepCheckProfile.reasoningEffort` | `"medium"` | Усилие роли, поддерживаемое её фактической моделью. |
| `routes.analysisPlan.modelId` | `"tier:medium"` | Точный ID модели; не подбирать замену самостоятельно. |
| `routes.analysisPlan.reasoningEffort` | `"medium"` | Усилие роли, поддерживаемое её фактической моделью. |
| `routes.execution.modelId` | `"tier:medium"` | Точный ID модели; не подбирать замену самостоятельно. |
| `routes.execution.reasoningEffort` | `"medium"` | Усилие роли, поддерживаемое её фактической моделью. |
| `routes.verification.modelId` | `"tier:medium"` | Точный ID модели; не подбирать замену самостоятельно. |
| `routes.verification.reasoningEffort` | `"medium"` | Усилие роли, поддерживаемое её фактической моделью. |

## Источники и актуальность

Source baseline: 26.10.2026; подключение событий уточнено 30.10.2026. `continuous-workflow/workflow-settings.js`, `continuous-workflow/workflow-store.js`, `multi-project/native-control-center-providers.js`. Факты этой карточки сверены по коду, не по текущим пользовательским stores. Installed/runtime приёмка новых функций Ассистента этой редакцией не заявляется.
