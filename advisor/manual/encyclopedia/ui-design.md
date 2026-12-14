# UI-дизайн

`tool_id: ui-design`

## Назначение и выбор

Создание/доработка интерфейса: цельные экраны, части, визуальные варианты, соответствие и применение. Когда нужно только обсудить идею без дизайн-процесса, использовать обычный чат; UI не заменяет функциональную проверку кода.

## Вход, роли, документы

Задача имеет title, origin existing/new, требования preferences/interface, исходные изображения/описания и предмет screen/part. Пять ролей: advisor руководит UI; analyst исследует; layout планирует компоновку; designer готовит варианты/изображения; reviewer проверяет. У каждой собственный чат/документ и profiles[role] с моделью/усилием. Скрины реального UI, референсы и сгенерированные картинки различаются.

## Действия и доступность

**Доступность Ассистенту:** чтение и допустимое управление — через read_canvas_control/detail и control_canvas_execution. Наличие запуска, условий и отдельных ответов проверяй по текущему descriptor/выданной команде; native методы ниже не вызывай как обход. См. [доступность команд](common.md#доступность-команд-и-управление).

Native ui-design:create/detail/command/material/working-preview/import/export-task/import-task; UI role tools включают ui_design_delegate, ui_design_approve и ui_design_implement. Они принадлежат внутреннему UI исполнению, не автоматически главному. approve сохраняет/принимает; implement — отдельное разрешённое применение через native Workflow. Открытие предпросмотра не применение.

## Значения и зависимости

У условного события готовности роли в обычном чате Ассистента доступна карточка «Материалы результата»: галерея и увеличение по нажатию. Она читает только записанные в resultRefs PNG/JPEG/WebP из native assets этой задачи, проверяет актуальную версию result/job, область и аккаунт; внешние пути не открывает. Байты загружаются в просмотрщик по запросу, не в модельный контекст или отдельную библиотеку. Показываются текущие owned-копии файлов; их историческая принятая версия этим не аттестуется. Просмотр, закрытие картинки и ACK не меняют native gate, waiting-user или приёмку. Пропавшую/изменённую версию не подменяй похожим макетом. Наличие текста summary без записанных ссылок не доказывает доступность картинки.

Обычный Codex получает launch-options для ui-design, затем prepare_canvas_work/launch_canvas_work. Подготовка отдельно от приёма: обязательны явные generation и origin, а choiceOwner — явный либо из действующей политики. Приём создаёт родную UI-задачу, копии материалов и один job роли advisor; его завершение не обещается квитанцией queued. Вопросы принятой UI-задачи доступны через общий questionKey-вход. conditions в подготовке/detail выдают адресные условия результатов ролей; waitForUser=true устанавливает native ожидание, ACK или отмена уведомления его не снимают. Применение готового UI остаётся отдельным штатным действием.

criteria: layout/appearance/icons/effects/text/states/adaptation/variations. preferences: density compact/moderate/spacious; width full/centered; palette existing/blue/dark/light; surface existing/flat/glass/layered; controlSize compact/regular/large; controlShape existing/rectangular/pill; rounding existing/none/subtle/round; textSize compact/regular/large; lineSpacing compact/regular/spacious; effects none/restrained/expressive/spectacular; animation none/restrained/expressive; icons исходно png. Это варианты UI, mergeSettings не универсальный строгий enum validator. variation задаёт свободу position/size/surface/effects, исходно free; review.criteria style/layout/behavior, strictness style/close/exact, comment текст. Generation — обязательный пользовательский выбор, не автоопределение по default=true. Выбор existing/reuse не доказывает наличие нужного runtime файла.

## Результат, события и реакция

Для чтения ответа UI-роли используй targetRef именно этой ui-task: read_canvas_control view=section, section=chats, channel=advisor (или analyst/layout/designer/reviewer). data.items содержит сохранённые реплики роли. section=work возвращает jobs с result, threadId/turnId и evidence. Сначала прочитай фактический ответ; отсутствие его в кратком detail не означает отсутствие истории. Нельзя заменять это поиском несвязанных глобальных чатов или просить человека скопировать доступный результат.

finish(job) сохраняет outcome complete/ask/wait/error, model/effort и resultRefs; resultCurrent проверяется относительно scope. Результат дизайнера обычно идёт внутреннему advisor. Это не завершение всей UI-задачи. Перед итогом проверить parent, jobs, implementationHandoffs и execution children, actual файлы/версии. choiceOwner=advisor разрешает часть внутренних решений, но needsUser/hold и внешние условия человека сохраняются. Не отвечать одновременно с внутренним advisor на один вопрос.

«Покажи готовые макеты» — один фактически доступный комплект по просьбе; ожидание человека добавляется отдельно и должно действовать перед применением. Просмотр/приёмка картинки не вся приёмка интерфейса. Применение требует подготовленного комплекта screen/part, parent binding/full-cycle hold и независимого POST в штатном workflow.

[Общее управление](common.md#доступность-команд-и-управление) относится к исполнению инструмента в проекте, независимо от открытого чата; доступные действия сверяются у владельца.

## Пример

«Подготовь макеты калькулятора с реальными картинками и покажи, дальше без меня не применяй» → UI задача + generation choice → готовый комплект → показ → native ожидание перед implement; другие независимые поручения не останавливаются.
Пустой profiles не означает отдельную фиксированную модель каждой роли: service.runTurn передаёт undefined, native Codex разрешает текущий каталог. Фактически выбранные model/effort подтверждаются receipt; главный не подставляет вместо этого свою модель.

variation.position/size/surface/effects: preserve/common/free. UI creation сохраняет generation/criteria/preferences; после создания часть начальных controls блокируется, изменения обсуждаются/проверяются по native settingsRevision. Сама возможность merge не обещает безопасно менять settings уже запущенного job.

## Адресная реакция на события

Применяй [общие правила событий](common.md#общая-реакция-на-события); ниже — особенности этого источника. Смысловые ситуации ниже не гарантируют отдельное событие для каждого внутреннего шага: опирайся на фактически полученное событие и актуальное чтение владельца.

| Ситуация | Что читать | Вывод/действие |
|---|---|---|
| Ответ designer/analyst/reviewer | Точный job.result/resultCurrent/resultRefs, соответствующий screen/part и версия комплекта | Внутренний advisor ведёт UI; главный исполняет обещанный показ/внешнее решение без второго одновременного ответа. |

## Настройки: исходные значения

Это исходные значения, **не текущий выбор пользователя**; см. [правила настроек](common.md#общие-правила-настроек).

| Поле | Default исходника | Значение и эффект |
|---|---|---|
| `origin` | `"existing"` | UI: existing — доработка существующего интерфейса; new — создание с нуля. |
| `choiceOwner` | `"user"` | UI: user выбирает человек, advisor — внутренний советник UI; это не все три разрешения Ассистента. |
| `generation` | `true` | Использование генерации изображений; важный выбор пользователя до UI-поручения. |
| `criteria` | `["layout","appearance","icons","effects"]` | Выбранные критерии разработки/проверки. |
| `preferences.density` | `"compact"` | Плотность элементов. |
| `preferences.width` | `"full"` | Расположение по ширине. |
| `preferences.palette` | `"existing"` | Палитра оформления. |
| `preferences.surface` | `"existing"` | Тип визуальных поверхностей. |
| `preferences.controlSize` | `"compact"` | Размер кнопок и полей. |
| `preferences.controlShape` | `"existing"` | Форма кнопок и полей. |
| `preferences.rounding` | `"existing"` | Скругления элементов. |
| `preferences.textSize` | `"compact"` | Размер текста. |
| `preferences.lineSpacing` | `"compact"` | Межстрочное расстояние. |
| `preferences.effects` | `"restrained"` | Выразительность декоративных эффектов. |
| `preferences.animation` | `"restrained"` | Выразительность анимации. |
| `preferences.icons` | `"png"` | Формат значков; исходный выбор UI — png. |
| `variation.position` | `"free"` | Допустимая свобода изменения position относительно референса; исходная free. |
| `variation.size` | `"free"` | Допустимая свобода изменения size относительно референса; исходная free. |
| `variation.surface` | `"free"` | Допустимая свобода изменения surface относительно референса; исходная free. |
| `variation.effects` | `"free"` | Допустимая свобода изменения effects относительно референса; исходная free. |
| `review.criteria` | `["style","layout","behavior"]` | Выбранные критерии разработки/проверки. |
| `review.strictness` | `"close"` | Строгость соответствия: style/close/exact. |
| `review.comment` | `""` | Комментарий к визуальному соответствию. |
| `profiles` | `{}` | Профиль модели конкретной роли данного инструмента. |

## Источники и актуальность

Source baseline: 26.10.2026; подключение событий уточнено 30.10.2026. `ui-design/task-store.js`, `ui-design/runtime.js`, `ui-design/service.js`, `ui-design/tools.js`, `ui/ui-design-mode.js`, `ipc/ui-design.js`, `ui-design/instructions.js`, `ui/control-center-surface.js`. Факты этой карточки сверены по коду, не по текущим пользовательским stores. Installed/runtime приёмка новых функций Ассистента этой редакцией не заявляется.

