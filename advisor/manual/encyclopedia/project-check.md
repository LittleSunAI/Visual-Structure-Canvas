# Проверка проекта

`tool_id: project-check`

## Назначение и выбор

Аудит безопасности, надёжности, производительности и других выбранных критериев, разбор находок и отдельно разрешённые исправления. Для исполнения существующего набора тестов — Автотесты. Проверка не означает автоматическое право исправлять всё найденное.

## Вход, роли, документы

Сессия: цель/задание, scope whole-project/selection, выбранные capsuleIds/groupIds, checkerIds из каталога, исключения, защищённые пути и материалы. Роли профилей: advisor/checkers/analysis/executor/control/specAuthor/specAnalyzer/specEditor. Результаты: критерии, findings, доказательства/coverage, план исправлений, спецификации/кампания и report с привязкой к поколению проекта.

## Действия и доступность

**Доступность Ассистенту:** чтение и допустимое управление — через read_canvas_control/detail и control_canvas_execution. Наличие запуска, условий и отдельных ответов проверяй по текущему descriptor/выданной команде; native методы ниже не вызывай как обход. См. [доступность команд](common.md#доступность-команд-и-управление).

Подключён launch-options/prepare_canvas_work/launch_canvas_work для статической проверки встроенными проверяющими. Явно закрываются mode, checkerIds, participationMode, permissionMode и reviewPolicyDefault; остальные значения входят в полный снимок. Модели фиксируются из сохранённого выбора Codex, прежняя сессия не служит паспортом нового запуска. Пути attachments относятся к проекту; произвольный комплект материалов Ассистента этим входом не копируется. Динамические методы, пользовательские проверяющие, новые ответы и исправления этим адаптером пока не запускаются. При потере подтверждения восстанавливаются точная сессия и команда очереди; ручная пауза или редактирование не обходятся повторным запуском.

Не смешивай участие в работе, разрешение исправлений и разбор результатов прохода. «Работаем вместе» — participationMode=collaborative; «любые исправления согласуй со мной» — permissionMode=review-required; «обязательно разбираем найденные замечания со мной» — reviewPolicyDefault=required. Последнее не заменяется только текстом поручения: automatic снимает обязательное участие человека в этом разборе. При одном запросе могут быть одновременно нужны все три настройки.

Native ProjectChecksControlPlane: create; command start-project-check/launch, send-check-advisor-message, update-check-draft/settings/preferences, review-scope/plan, set-pass-review-policy, disposition finding/group, grant, start-project-fix, prepare/start/run-campaign-step, final-recheck, pin/export-report, pause/resume/stop/resolve-recovery. Restore/rollback/delete-evidence являются изменениями с отдельным смыслом, не чтением статуса.

## Значения и зависимости

mode quick/structured; legacy semantic → quick + semantic-parts. scopeStrategy whole/semantic-parts. quick totalPasses1–5; structured не использует это число как счётчик полной проверки. participationMode user-led/collaborative/automatic; permissionMode review-required/automatic-safe/project-full. allowedMethods: static-read/command/http/visual по actual method availability; static-read исходный. Command требует denyDirectEgressProof, http — denyDnsRebindingProof, visual — capture adapter; supportsServices=false. Само заполнение dynamic не делает метод доступным. Общие visual/network forbidden/allowed/required, checkerPolicies добавляют allowed-if-needed. Сетевая/визуальная возможность не включается из текста результата. Dynamic command/http/visual задают isolated workspace, разрешённые side effects, services/cleanup, timeout1–3600000. HTTP headers≤100, visual viewports≤20; не сохранять секреты как примеры. Явный attachments путь не может одновременно быть excluded. specConsistencyEnabled отдельный выбор.

## Результат, события и реакция

phase complete не гарантирует result complete: серия может иметь coverage-gaps/attention. Прочитать критерии, непроверенные шаги, активные findings, unsupported/unreadable/truncated. Отчёт относится к конкретному предмету/поколению, pin не делает устаревший отчёт свежим. Исправление требует собственного решения/плана/допуска; финальная перепроверка подтверждает эффект, не наличие отчёта.

[Общее управление](common.md#доступность-команд-и-управление) относится к исполнению инструмента в проекте, независимо от открытого чата; доступные действия сверяются у владельца.

## Пример

«Проверь безопасность, без исправлений и сети» → static audit соответствующего scope → отчёт/находки → обсудить исправление отдельно. Нулевой список находок при неполном coverage не считается pass.
Хранение доказательств: RetentionService имеет backend defaults rawDays30/structuredDays180; pin report защищает обычную очистку, forceRaw отдельная явно разрушительная операция, protected references сохраняются. Это не пользовательские launch choices нормализатора create.

roleProfiles задаёт классы настроек: advisor — подготовка/разбор находок; checkers — выбранные проверки; analysis — анализ исправления; executor — исполнение; control — контрольные проверки; specAuthor/specAnalyzer/specEditor — спецификации исправлений. Реальные worker роли могут иметь более узкие имена. promptId standard/evidence-first из prompt-catalog; пустой ввод разрешает native standard. instruction — дополнительный текст, не новая permission.

## Адресная реакция на события

Применяй [общие правила событий](common.md#общая-реакция-на-события); ниже — особенности этого источника. Смысловые ситуации ниже не гарантируют отдельное событие для каждого внутреннего шага: опирайся на фактически полученное событие и актуальное чтение владельца.

| Ситуация | Что читать | Вывод/действие |
|---|---|---|
| Готов отчёт/проход проверки | Result/coverage/findings/предмет и поколение, а не только phase | Сообщить ограничения; исправление отдельно от чтения/завершения аудита. |

## Настройки: исходные значения

Это исходные значения, **не текущий выбор пользователя**; см. [правила настроек](common.md#общие-правила-настроек).

| Поле | Default исходника | Значение и эффект |
|---|---|---|
| `mode` | `"structured"` | Режим этого инструмента; допустимые значения см. в карточке. |
| `scopeStrategy` | `"whole"` | whole или semantic-parts — стратегия покрытия Проверки проекта. |
| `title` | `"Пошаговая проверка"` | Название задачи/проверки. |
| `instruction` | `"Проверить проект на безопасность, надёжность и производительность."` | Содержание задания или инструкция конкретной роли. |
| `scopeKind` | `"whole-project"` | Область: весь проект или явно выбранные объекты; точные enum зависят от owner. |
| `capsuleIds` | `[]` | Выбранные капсулы Проверки проекта; только для selection. |
| `groupIds` | `[]` | Выбранные группы; только для selection. |
| `checkerIds` | `["security","performance","reliability"]` | Идентификаторы реально доступных проверяющих из каталога. |
| `totalPasses` | `null` | Число проходов быстрой проверки 1–5; у structured не применяется. |
| `reviewPolicyDefault` | `"automatic"` | automatic/required — участие человека при разборе прохода. |
| `finalChecksEnabled` | `true` | Включение финальной проверки этой сессии. |
| `participationMode` | `"collaborative"` | Проверка проекта: user-led/collaborative/automatic. |
| `permissionMode` | `"review-required"` | Проверка проекта: review-required/automatic-safe/project-full; не разрешение исправлять вне поручения. |
| `retryBudget` | `2` | Бюджет повторов 0–10. |
| `goal` | `"Проверить проект"` | Цель проверки. |
| `comments` | `""` | Пояснения пользователя. |
| `exclusions` | `[]` | Исключённые относительные пути; не совмещать с явным вложением того же пути. |
| `protectedPaths` | `[]` | Пути, защищённые от изменения. |
| `attachments` | `[]` | Явно выбранные относительные материалы проверки. |
| `allowedMethods` | `["static-read"]` | Разрешённые методы; наличие метода сверять с availability. |
| `visual` | `"forbidden"` | Разрешение/обязательность визуальной проверки. |
| `network` | `"forbidden"` | Разрешение/обязательность сетевого метода. |
| `checkerPolicies.security.network` | `"forbidden"` | Разрешение/обязательность сетевого метода. |
| `checkerPolicies.security.visual` | `"forbidden"` | Разрешение/обязательность визуальной проверки. |
| `checkerPolicies.performance.network` | `"forbidden"` | Разрешение/обязательность сетевого метода. |
| `checkerPolicies.performance.visual` | `"forbidden"` | Разрешение/обязательность визуальной проверки. |
| `checkerPolicies.reliability.network` | `"forbidden"` | Разрешение/обязательность сетевого метода. |
| `checkerPolicies.reliability.visual` | `"forbidden"` | Разрешение/обязательность визуальной проверки. |
| `endpoints` | `[]` | Явные адреса проверяемых сервисов. |
| `dataClasses` | `["synthetic"]` | Классы разрешённых тестовых данных; исходный synthetic. |
| `dynamic.command.executionWorkspace` | `"ephemeral-copy"` | Рабочая среда проверки; исходная ephemeral-copy. |
| `dynamic.command.profile` | `"disposable"` | Профиль данного инструмента; не универсальный профиль всех инструментов. |
| `dynamic.command.environmentClass` | `"isolated"` | Класс среды проверки, исходный isolated. |
| `dynamic.command.environment` | `[]` | Заявленные параметры среды динамического метода. |
| `dynamic.command.services` | `[]` | Необходимые сервисы динамического метода. |
| `dynamic.command.cleanup` | `[]` | Обязательства очистки среды после метода. |
| `dynamic.command.sideEffects` | `[]` | Заявленные побочные эффекты метода; требуют соответствующего допуска. |
| `dynamic.command.argv` | `[]` | Аргументы команды; не строка для произвольного shell. |
| `dynamic.command.cwd` | `"."` | Относительная рабочая папка команды. |
| `dynamic.command.timeoutMs` | `120000` | Таймаут метода в миллисекундах; допустимо 1–3600000. |
| `dynamic.http.executionWorkspace` | `"ephemeral-copy"` | Рабочая среда проверки; исходная ephemeral-copy. |
| `dynamic.http.profile` | `"disposable"` | Профиль данного инструмента; не универсальный профиль всех инструментов. |
| `dynamic.http.environmentClass` | `"isolated"` | Класс среды проверки, исходный isolated. |
| `dynamic.http.environment` | `[]` | Заявленные параметры среды динамического метода. |
| `dynamic.http.services` | `[]` | Необходимые сервисы динамического метода. |
| `dynamic.http.cleanup` | `[]` | Обязательства очистки среды после метода. |
| `dynamic.http.sideEffects` | `[]` | Заявленные побочные эффекты метода; требуют соответствующего допуска. |
| `dynamic.http.url` | `""` | Адрес HTTP/визуальной проверки. |
| `dynamic.http.httpMethod` | `"GET"` | HTTP метод. |
| `dynamic.http.headers` | `{}` | Параметры HTTP заголовков; секреты в справочник не помещаются. |
| `dynamic.http.body` | `null` | Тело HTTP запроса или текст данных; не права пользователя. |
| `dynamic.http.timeoutMs` | `30000` | Таймаут метода в миллисекундах; допустимо 1–3600000. |
| `dynamic.visual.executionWorkspace` | `"ephemeral-copy"` | Рабочая среда проверки; исходная ephemeral-copy. |
| `dynamic.visual.profile` | `"disposable"` | Профиль данного инструмента; не универсальный профиль всех инструментов. |
| `dynamic.visual.environmentClass` | `"isolated"` | Класс среды проверки, исходный isolated. |
| `dynamic.visual.environment` | `[]` | Заявленные параметры среды динамического метода. |
| `dynamic.visual.services` | `[]` | Необходимые сервисы динамического метода. |
| `dynamic.visual.cleanup` | `[]` | Обязательства очистки среды после метода. |
| `dynamic.visual.sideEffects` | `[]` | Заявленные побочные эффекты метода; требуют соответствующего допуска. |
| `dynamic.visual.url` | `""` | Адрес HTTP/визуальной проверки. |
| `dynamic.visual.htmlPath` | `""` | Относительный HTML для визуальной проверки; не произвольный внешний файл. |
| `dynamic.visual.viewports` | `[]` | Набор размеров окна визуальной проверки. |
| `dynamic.visual.states` | `[]` | Состояния UI для проверки. |
| `dynamic.visual.stateSelectors` | `{}` | Адреса DOM состояний; не готовая PNG приёмка. |
| `dynamic.visual.timeoutMs` | `120000` | Таймаут метода в миллисекундах; допустимо 1–3600000. |
| `roleProfiles.advisor.modelId` | `""` | Точный ID модели; не подбирать замену самостоятельно. |
| `roleProfiles.advisor.reasoningEffort` | `""` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.advisor.promptId` | `""` | Выбранная инструкция роли из каталога. |
| `roleProfiles.checkers.modelId` | `""` | Точный ID модели; не подбирать замену самостоятельно. |
| `roleProfiles.checkers.reasoningEffort` | `""` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.checkers.promptId` | `""` | Выбранная инструкция роли из каталога. |
| `roleProfiles.analysis.modelId` | `""` | Точный ID модели; не подбирать замену самостоятельно. |
| `roleProfiles.analysis.reasoningEffort` | `""` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.analysis.promptId` | `""` | Выбранная инструкция роли из каталога. |
| `roleProfiles.executor.modelId` | `""` | Точный ID модели; не подбирать замену самостоятельно. |
| `roleProfiles.executor.reasoningEffort` | `""` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.executor.promptId` | `""` | Выбранная инструкция роли из каталога. |
| `roleProfiles.control.modelId` | `""` | Точный ID модели; не подбирать замену самостоятельно. |
| `roleProfiles.control.reasoningEffort` | `""` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.control.promptId` | `""` | Выбранная инструкция роли из каталога. |
| `roleProfiles.specAuthor.modelId` | `""` | Точный ID модели; не подбирать замену самостоятельно. |
| `roleProfiles.specAuthor.reasoningEffort` | `""` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.specAuthor.promptId` | `""` | Выбранная инструкция роли из каталога. |
| `roleProfiles.specAnalyzer.modelId` | `""` | Точный ID модели; не подбирать замену самостоятельно. |
| `roleProfiles.specAnalyzer.reasoningEffort` | `""` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.specAnalyzer.promptId` | `""` | Выбранная инструкция роли из каталога. |
| `roleProfiles.specEditor.modelId` | `""` | Точный ID модели; не подбирать замену самостоятельно. |
| `roleProfiles.specEditor.reasoningEffort` | `""` | Усилие роли, поддерживаемое её фактической моделью. |
| `roleProfiles.specEditor.promptId` | `""` | Выбранная инструкция роли из каталога. |
| `specConsistencyEnabled` | `false` | Проверка согласованности спецификаций; у Внедрения действует при подходящем пошаговом маршруте. |

## Источники и актуальность

Source baseline: 26.10.2026; подключение событий уточнено 30.10.2026. `project-checks/domain.js`, `project-checks/control-plane.js`, `project-checks/session-service.js`, `project-checks/report-service.js`, `project-checks/method-runner.js`, `project-checks/prompt-catalog.js`. Факты этой карточки сверены по коду, не по текущим пользовательским stores. Installed/runtime приёмка новых функций Ассистента этой редакцией не заявляется.

