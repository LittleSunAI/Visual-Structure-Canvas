# Центр управления и общая очередь

`tool_id: control-center`

## Назначение и доступность

Общий обзор и адресные данные native инструментов, история и штатные controls. Центр не новый scheduler и не владелец задач. Обычный Codex читает его через read_canvas_control в собственной scoped сессии; control_canvas_execution передаёт только реально доступное действие точному владельцу. Сначала прочитай detail и его allowedActions. Повтор команды сверяется по native квитанции. Наличие UI Центра не предоставляет модели неподключённые запуски или ожидания.

В обзоре Ассистента у проекта две разные цели: полная остановка и пауза/продолжение очереди. Вторая читает native upper-control без полного stop inventory. effectivePaused подтверждает блокировку допуска; подтверждение остановки уже работающих эффектов проверяется отдельно. Повторное чтение той же области обновляет ревизию приватной сессии Центра; команда всё равно требует актуального detail/CAS.

## Данные, настройки и чтение

GlobalControlCenter: openSession/setScope/overview/detail/section/page/command/closeSession. Сессия содержит captured scope/revision; запросы адресуются точным project/kind/task/run/attempt/ref/revision. Фильтры проекта/инструмента/active-only/search и выбранные вкладки меняют представление. active-only — фильтр настоящей native активности, не команда возобновить. Один пользовательский экран имеет11тем подробностей, но owner sections и UI tabs не тождественны; запрашивать выданные topics/continuation refs. Lite overview не загружает все истории/вкладки.

Исторический snapshot настроек запуска отличается от future defaults. Usage показывает coverage, dedupe per-turn, cached/unknown, не нули вместо недоступных значений. Ошибка чтения не меняет native receipt. Saved/cached/partial/unavailable не pass. Для тела данных budget detail/page/section24MiB и bounded native reads — верхние ограничения, не рекомендуемый размер каждого запроса. Cursor относится к captured scope/версии; поздний ответ другой области не применяется.

## Управление и завершение

Штатные команды exact target/CAS/ACK/idempotency и capability owner. Общий stop fenced до доказанной остановки owners/children; accepted stop не stopped. Три ручные паузы global/project/task независимы, верхний resume не снимает нижние. Quota/recovery/unknown/неподтверждённый stop удерживают ресурсы. Два projectId могут пересекаться физическими roots.

Рабочая область допускает до 5 открытых проектов. Базовые ограничения broker: hardCeiling/effectiveCapacity — 3, reservedInteractive — 1. Это не означает 5 одновременных моделей. Доступную сейчас ёмкость читай у broker; ожидание дочерней работы само по себе не доказывает ошибку. Разработческие риски координатора рассматриваются вне справочника.

## События и реакция

notifyChange scoped/coalesced, сообщает изменение/инвалидацию, не полный новый результат. Ассистент перечитывает конкретный предмет, применяет правила его инструмента и условия пользователя. События, наблюдение и таймеры входят в существующую доставку, без второй очереди исполнения.

## Пример

«Останови Внедрение проекта А» → точное текущее исполнение/право → native stop → ACK → доказанная остановка дерева либо честное stopping/unconfirmed. Не угадывать target по открытому чату.
Сохранённые project UI view preferences (размеры панелей/выбранная вкладка) и фильтры Центра не launch policy. Общие лимиты/roots/паузы всегда сверять через owners. Создание новой native задачи выполняет её инструмент, а не команда управления существующей карточкой.

Подробная задача: overview Обзор, work Ход работы, chats Чаты, changes Изменения, checks Проверки, materials Материалы, errors Ошибки, events События, result Результат, statistics Статистика, settings Настройки. Общий экран: overview/queue/attention/errors/history. UI events соответствует native history, не путать label с topic.

## Адресная реакция на события

Применяй [общие правила событий](common.md#общая-реакция-на-события); ниже — особенности этого источника. Смысловые ситуации ниже не гарантируют отдельное событие для каждого внутреннего шага: опирайся на фактически полученное событие и актуальное чтение владельца.

| Ситуация | Что читать | Вывод/действие |
|---|---|---|
| Scoped invalidation/изменение карточки | Только изменённый предмет/section с captured revision и coverage | Перечитать через владельца; событие не complete и не новое разрешение. |

## Источники и актуальность

Source baseline: 26.10.2026; подключение событий уточнено 30.10.2026. `multi-project/global-control-center.js`, `multi-project/native-control-center-reader.js`, `multi-project/native-control-center-providers.js`, `multi-project/resource-coordinator.js`, `main.js`, `ui/control-center-surface.js`. Факты этой карточки сверены по коду, не по текущим пользовательским stores. Installed/runtime приёмка новых функций Ассистента этой редакцией не заявляется.
