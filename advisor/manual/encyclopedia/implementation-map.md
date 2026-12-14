# Карта реализации

`tool_id: implementation-map`

## Назначение и выбор

Сопоставление проекта и идеи с картой реализации; authored режим формирует структурированный документ. Не сам процесс внедрения кода и не карта синтаксической структуры файлов.

## Вход, роли, документы

Проектный snapshot, существующая карта/идея и выбранная модель. В authored режиме восемь ролей: outlineAuthor/outlineReviewer/matcher/chapterAuthor/chapterReviewer/documentAuthor/technicalAuditor/editorialAuditor; сохраняются документы, результаты, drift/recovery/history и model approval.

## Действия и доступность

Главному есть read_implementation_map/read_technical_capsule как ограниченное чтение существующего представления, не полное управление новой картой. Native implementation-map:v1: get-state/start/cancel/list-outcomes/arrange/set-view-preferences/reconcile; start command full-update/add-missing/rebuild с modelChoice auto либо explicit modelId. auto — native разрешение текущего выбора/approval, не разрешение модели самостоятельно заменить сохранённый профиль. Authored settings валидируются отдельно. Canvas/layout перестановка не меняет фактическую реализованность кода.

## Значения и зависимости

Authored depth quick/deep; profiles всех8ролей с modelId/reasoningEffort; efforts auto/low/medium/high/xhigh/max/ultra. attempts outline/chapters/technical/editorial = all либо1–10. audits technical/editorial включаются отдельно. Default deep с выключенными audits не является пользовательским решением. View layout domains/dependencies/compact; search query≤256, states new/old/changed/attention, domainIds; activeIdeaSpace ideas/implementation, visibleLeftTab elements/implementation/codex, lastToolTab elements/implementation; rightTab по пространствам, accordions/selectedCapsule/viewport (zoom.05–8) — только вид, не настройки model run.

## Результат, события и реакция

Исход операции created/updated/removed/unchanged/attention; list-outcomes cursor limit1–50. Прочитать точные session/revisions, coverage/evidence, drift и recovery. Сформированный документ карты не означает готовую реализацию; отсутствующие доказательства не превращаются в «внедрено». COMMIT_UNKNOWN запрещает слепой повтор.

## Пример

«Обнови карту реализации по изменениям» → точный snapshot/допуск → full-update → проверить outcome/версию/доказательства. Не запускать разработку только потому, что в карте есть пробелы.
Authored v2 — отдельный контракт implementation-map:v2: get-state/set-settings/start/resume/pause/cancel/conversation. start принимает command full-update/add-missing/rebuild/selected-update, selectedIds и requestId; модель берётся из authored profiles. V1 modelChoice не добавляется в v2 start. set-settings проверяет expectedSettingsRevision, viewport сохраняется владельцем Canvas, а не внутренним view-preferences JSON.

outlineAuthor/outlineReviewer — структура документа; matcher — сопоставление с текущим проектом; chapterAuthor/chapterReviewer — главы; documentAuthor — сборка документа; technicalAuditor/editorialAuditor — соответствующие включённые аудиты. Это роли authored карты, не дополнительные кодеры проекта.

## Адресная реакция на события

Применяй [общие правила событий](common.md#общая-реакция-на-события); ниже — особенности этого источника. Смысловые ситуации ниже не гарантируют отдельное событие для каждого внутреннего шага: опирайся на фактически полученное событие и актуальное чтение владельца.

| Ситуация | Что читать | Вывод/действие |
|---|---|---|
| Готова карта или authored часть | Session, outcome, source drift, документы/chapters и разрешение коммита | Карта не факт внедрения; COMMIT_UNKNOWN сохраняет запрет слепого повтора. |

## Настройки: исходные значения

Это исходные значения, **не текущий выбор пользователя**; см. [правила настроек](common.md#общие-правила-настроек).

| Поле | Default исходника | Значение и эффект |
|---|---|---|
| `depth` | `"deep"` | Глубина разбора; enum конкретного инструмента см. ниже. |
| `profiles.outlineAuthor.modelId` | `"auto"` | Точный ID модели; не подбирать замену самостоятельно. |
| `profiles.outlineAuthor.reasoningEffort` | `"auto"` | Усилие роли, поддерживаемое её фактической моделью. |
| `profiles.outlineReviewer.modelId` | `"auto"` | Точный ID модели; не подбирать замену самостоятельно. |
| `profiles.outlineReviewer.reasoningEffort` | `"auto"` | Усилие роли, поддерживаемое её фактической моделью. |
| `profiles.matcher.modelId` | `"auto"` | Точный ID модели; не подбирать замену самостоятельно. |
| `profiles.matcher.reasoningEffort` | `"auto"` | Усилие роли, поддерживаемое её фактической моделью. |
| `profiles.chapterAuthor.modelId` | `"auto"` | Точный ID модели; не подбирать замену самостоятельно. |
| `profiles.chapterAuthor.reasoningEffort` | `"auto"` | Усилие роли, поддерживаемое её фактической моделью. |
| `profiles.chapterReviewer.modelId` | `"auto"` | Точный ID модели; не подбирать замену самостоятельно. |
| `profiles.chapterReviewer.reasoningEffort` | `"auto"` | Усилие роли, поддерживаемое её фактической моделью. |
| `profiles.documentAuthor.modelId` | `"auto"` | Точный ID модели; не подбирать замену самостоятельно. |
| `profiles.documentAuthor.reasoningEffort` | `"auto"` | Усилие роли, поддерживаемое её фактической моделью. |
| `profiles.technicalAuditor.modelId` | `"auto"` | Точный ID модели; не подбирать замену самостоятельно. |
| `profiles.technicalAuditor.reasoningEffort` | `"auto"` | Усилие роли, поддерживаемое её фактической моделью. |
| `profiles.editorialAuditor.modelId` | `"auto"` | Точный ID модели; не подбирать замену самостоятельно. |
| `profiles.editorialAuditor.reasoningEffort` | `"auto"` | Усилие роли, поддерживаемое её фактической моделью. |
| `attempts.outline` | `"all"` | Число попыток этапа outline: all или целое1–10. |
| `attempts.chapters` | `"all"` | Число попыток этапа chapters: all или целое1–10. |
| `attempts.technical` | `"all"` | Число попыток этапа technical: all или целое1–10. |
| `attempts.editorial` | `"all"` | Число попыток этапа editorial: all или целое1–10. |
| `audits.technical` | `false` | Технический аудит документа карты. |
| `audits.editorial` | `false` | Редакторский аудит документа карты. |

## Источники и актуальность

Source baseline: 26.10.2026; подключение событий уточнено 30.10.2026. `implementation-map/ipc-contract.js`, `implementation-map/authored-settings.js`, `ipc/implementation-map.js`, `ipc/authored-implementation-map.js`, `implementation-map/view-preferences.js`. Факты этой карточки сверены по коду, не по текущим пользовательским stores. Installed/runtime приёмка новых функций Ассистента этой редакцией не заявляется.
