# Контент проекта / Наполнение

`tool_id: project-content`

## Назначение и выбор

Поиск существующего текста/медиа, оценка, подготовка/проверка материалов и отдельное применение. Не смешивать обнаружение файла с просмотром качества его содержимого или создание текста с внедрением.

## Вход, роли, документы

Задача: title, settings, requirements, selectedMaterialIds, instructionIds, groups; дополнительные materialRequirements/importAssignments. Каталог материалов, инструкции, импортированные ресурсы, operation input/result/receipt остаются у owner. Роли advisor, analyst, editor, material-reviewer, executor, implementation-reviewer. executor использует связанный native Workflow, не отдельный произвольный Content model turn.

## Настройки и входы

settings.analysisTypes = text/image/audio/video, исходно[]; без выбранного типа analyse/discuss не притворяются настроенной работой. settings.fixMode immediate/collect, исходно collect; settings.roleProfiles[role] = modelId/reasoningEffort override сохранённого selectProfiles. Native фиксирует promptRef revision. requirements/materialRequirements/groups задают требования к задаче/материалу/группе. Для текста: language/style/structure/theme, length.unit characters/words/paragraphs с min/max≥0 и min≤max, typography как требование фактического отображения. Требования накладываются task→groups→material; undefined/пустая строка наследуют, null очищает, несовместимые группы требуют явного решения. literal инструкция проверяет точный текст и адрес фрагмента. Семантические пожелания и typography не доказываются одним подсчётом длины. Это открытый content object, не универсальная обязательная анкета. importAssignments связывает проверенный importRef с scope task/material/group/new.

Операции discuss/discover/evaluate/prepare/apply/prepare-and-apply/import/receive имеют разные входы. Evaluate: kind errors/quality/balance; scope project/materials, явные materialIds/catalogRevision для материалов, text/criteria — свободное содержание. Prepare: согласованная selection, группы/задания, fixMode и selected refs. Receive link/file принимает1–100 HTTP(S) ресурсов с type text/image/audio/video, title/usage и optional scope; file здесь не произвольный абсолютный путь, а адрес ресурса. Search receiving имеет отдельный native маршрут: method link/file и searches1–100 с query≤4000, type и точным scope; подключение определяется DiscussionRunner.supports и readContentSearchTurn. Чистый search-receive-plan сам не выполняет IO/запуск. method generate сейчас отвергается: провайдер генерации не подключён. Подготовка image требует реально назначенного owned изображения; форматы png/jpeg/jpg/webp. Audio/video требуют реально назначенного owned replacement, без генерации и семантического декодирования. Оценка выбранных материалов сейчас поддерживает адресные text findings; image/audio/video нельзя молча заменить оценкой всего проекта.

## Действия и доступность

Адресный вход Ассистента: `read_canvas_control(view="launch-options", toolId="project-content")` → `prepare_canvas_work` → `launch_canvas_work`. Для новой задачи явно согласуются `analysisTypes` (непустой набор text/image/audio/video) и `fixMode` (immediate/collect); `requirements` — необязательный объект требований по смыслу задачи. Остальные настройки, сохранённые модели ролей и выбранная revision инструкций фиксируются штатным владельцем. Подмена roleProfiles этим входом запрещена. Передача создаёт отдельную native задачу и одну операцию discuss её Советника, а не автоматически применяет материалы. Квитанция адресует `content-task`/taskId; очередь и immutable input отдельно адресуют operationId. Повтор подтверждения не создаёт второй разговор. При ручном изменении черновика, неизвестном исходе или изменении выбора инструкции нельзя молча пересоздать задачу. Этот вход пока не принимает внешний комплект материалов; импорт и последующее выполнение требуют собственных предоставленных команд.

**Доступность Ассистенту:** чтение и допустимое управление — через read_canvas_control/detail и control_canvas_execution. Наличие запуска, условий и отдельных ответов проверяй по текущему descriptor/выданной команде; native методы ниже не вызывай как обход. См. [доступность команд](common.md#доступность-команд-и-управление).

Native project-content:save/read/command, execution-context/command; read endpoints task/operation/conversation/material/imported-page/accepted-set/evaluation-report и metadata receipts. read overview инициализирует store — не пассивное чтение для Ассистента. Через Центр использовать readonly provider. Сохранение требований/передача материалов/приёмка подготовленного комплекта и apply — отдельные действия.

## Результат, события и реакция

Найденный URL не скачанный ресурс. Найденный путь/хэш медиа не просмотр пикселей/прослушивание. Evaluation report может быть partial и не принимает материалы. Prepared/reviewed набор ещё не applied. При применении проверять parent/child Workflow, paired input и implementation review, актуальность source revision/selected refs. Receipt остановки/прочтения не означает успешное внедрение контента.

[Общее управление](common.md#доступность-команд-и-управление) относится к исполнению инструмента в проекте, независимо от открытого чата; доступные действия сверяются у владельца.

## Пример

«Найди изображения проекта и оцени нужные» → discover с image → каталог/ограничения → явный evaluate поддерживаемого предмета. Не говорить «проверил все картинки» на основании индекса путей.
Дополнительные scope инструкций: задача, группа, материал, точный фрагмент либо новое содержимое; literal сохраняет точный текст, semantic — смысловые пожелания. Нельзя переносить указание к старому fragment/sourceVersion на изменённый источник. Для мультимедиа одного описания будущего файла недостаточно.

advisor обсуждает и направляет; analyst ищет/оценивает; editor готовит материалы; material-reviewer проверяет подготовленное; executor — связанное применение; implementation-reviewer проверяет применённый результат. Распределение зависит от operation type, а не от произвольно выбранного UI чата.

## Адресная реакция на события

Применяй [общие правила событий](common.md#общая-реакция-на-события); ниже — особенности этого источника. Смысловые ситуации ниже не гарантируют отдельное событие для каждого внутреннего шага: опирайся на фактически полученное событие и актуальное чтение владельца.

| Ситуация | Что читать | Вывод/действие |
|---|---|---|
| Discovery/evaluation/preparation/application завершены | Конкретный type operation и immutable input/result, accepted set/child Workflow по применимости | Не приравнивать индекс, оценку, подготовку, приёмку и применение. |

## Источники и актуальность

Source baseline: 26.10.2026; подключение событий уточнено 30.10.2026. `project-content/service.js`, `project-content/contracts.js`, `project-content/roles.js`, `project-content/role-assignments.js`, `project-content/evaluation-request.js`, `project-content/preparation-input.js`, `project-content/receive-request.js`, `ipc/project-content.js`, `project-content/material-requirements.js`, `project-content/text-material-checks.js`, `project-content/evaluation-selection.js`, `project-content/preparation-capability.js`, `project-content/search-receive-plan.js`, `project-content/discussion-runner.js`, `project-content/role-turn-adapter.js`. Факты этой карточки сверены по коду, не по текущим пользовательским stores. Installed/runtime приёмка новых функций Ассистента этой редакцией не заявляется.

