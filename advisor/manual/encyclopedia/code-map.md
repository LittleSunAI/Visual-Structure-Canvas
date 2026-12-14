# Карта кода и проектные файлы

`tool_id: code-map`

## Назначение и выбор

Структура кода, файлы/символы/связи, навигация и отдельные адресные файловые действия. Не карта реализованности требований и не доказательство функциональной готовности.

## Настройки сканирования и вида

scan config: include исходно["**/*"], exclude служебных roots (.git,node_modules,releases,dist,build,out,capsules/code-map и обе папки памяти/управления), languages[], watch=true, debounceMs500. Это настройки сканирования, не whitelist произвольного чтения/изменения. source actual path проверяет owner.

layout.codeMap: edgeMode structure/selected/all; projection structure/folders; mode graph/files; expansionPolicy single-per-level/multiple; significanceFilter primary/supporting/all; colorMode role/kind/file/none; codeView structure/file/calls/dependencies/impact/cycles; focusPath/fileFocusPath/callPath; callDirection outgoing/incoming/both; dependencyScope files/folders/modules; dependencyHistory; representationViewports по шести видам, zoom.2–2. Дополнительно codeMap: expandedIds/expandedByDepth/selectedId, focusTailCollapsed/fileFocusTailCollapsed/dependencyFocus. fileExplorer: expandedDirectories/selectedFile/search. folderProjection: rootMode project/folder, rootPath/selectedPath, display all/folders/code/document/image/media/other/key-files, grouping auto/none, columns auto либо1–8, expandedGroups/viewports/nodes/containers/areas. Containers/areas сохраняют геометрию и columns; editor.activeFile/detailsWidth250–1600/detailsCollapsed; rightPanel.activeTab project/details/relations/run. Позиции nodes.x/y/pinned, groups и canvas zoom/panX/panY — вид, не результаты анализа. Автоописания имеют отдельные native jobs/настроенную модель через владельца, их нельзя считать механическим сканированием.

## Действия и доступность

**Доступность Ассистенту:** чтение и допустимое управление — через read_canvas_control/detail и control_canvas_execution. Наличие запуска, условий и отдельных ответов проверяй по текущему descriptor/выданной команде; native методы ниже не вызывай как обход. См. [доступность команд](common.md#доступность-команд-и-управление).

Native code-map IPC: status/prepare/load и действия карты/описаний/файлов; scan config принадлежит сервису, не все её поля имеют отдельную UI-команду. prepare вызывает ensure и не является пассивным чтением; symbol-source/read-source-file/read-project-file; create-project-item, move-project-item/file, save-text/source-file/draft, rescan-source-file, run-export и request-trash-project-item. Запись/перемещение/корзина требуют своего разрешения и native guards; read-only карта не означает права редактора. Корень/служебные capsules не являются целью удаления. Точные зарегистрированные channels — [native каталог](native-api.md).

## Результат, события и реакция

Событие обновления карты → проверить generation/scope/coverage/errors и source fingerprint. Отсутствующий parser/неподдержанный файл/partial не означает отсутствия кода. Завершение description job не доказывает полную карту. После edit требуется проверить effect и drift, не считать карту автоматически свежей по старому cache.

## Пример

«Покажи зависимости калькулятора» → актуальная карта нужного проекта/representation → адресная навигация; без запуска Внедрения и без записи исходников.
Механический source анализ поддерживает JS/JSX/MJS/CJS, TS/TSX/MTS/CTS, C# и Python при доступном parser; max source file5MiB, preview25MiB. Наличие файла в project tree не гарантирует parser coverage. Экспорт/preview/rename не являются новой модельной функцией.

Отдельная модельная расшифровка из main: description-job-start/status/pause/stop; options.mode project/code, scope.kind project/folder/file с path, includeChanged, modelId/reasoningEffort из сохранённого каталога и approvalId/confirmed по native safety. При завершении проверять failed/skipped/skippedChanged/local/coverage, не только status completed.

scan-config возвращается сервисом как сохранённый/default документ. Для include/exclude/languages/watch/debounceMs не найдено отдельного применяющего consumer в просмотренном code-map service/UI: фактический проход использует hard-coded safe directories/extensions/limits. Не обещать запуск watcher или изменение покрытия от правки этих полей.

## Адресная реакция на события

Применяй [общие правила событий](common.md#общая-реакция-на-события); ниже — особенности этого источника. Смысловые ситуации ниже не гарантируют отдельное событие для каждого внутреннего шага: опирайся на фактически полученное событие и актуальное чтение владельца.

| Ситуация | Что читать | Вывод/действие |
|---|---|---|
| Сканирование/описание закончено | Generation/scope/source fingerprint, parser coverage или metrics description job | Не объявлять unsupported/failed/skippedChanged файлы проверенными. |

## Источники и актуальность

Source baseline: 26.10.2026; подключение событий уточнено 30.10.2026. `code-map-service.js`, `code-map-description-queue.js`, `ipc/code-map.js`, `multi-project/code-map-control-center-readonly.js`, `main.js`. Факты этой карточки сверены по коду, не по текущим пользовательским stores. Installed/runtime приёмка новых функций Ассистента этой редакцией не заявляется.

