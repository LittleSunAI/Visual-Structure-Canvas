(() => {
  "use strict";
  if(!window.GuidedTour)return;

  const projectGroup=()=>({
    id:"project",
    title:"Проект и навигация",
    steps:[
      {id:"open-project",selector:"#openProject",title:"Открыть проект",description:"Выбирает рабочую папку. После открытия программа строит дерево файлов, загружает карты и связывает все действия с этим проектом."},
      {id:"save-project",selector:"#saveProject",title:"Сохранить проект",description:"Записывает текущее состояние карты, расположение элементов и служебные данные. Используйте после важных изменений."},
      {id:"import-export",selector:".toolbar details.toolbar-menu:not(.more) > summary",title:"Импорт и экспорт",description:"Здесь находятся перенос проекта, экспорт JSON и загрузка готовых капсул. Это основной путь для обмена схемами."},
      {id:"task-center",selector:"#openTaskCenter",title:"Центр управления",description:"Открывает отдельное рабочее место для больших задач: план, этапы умной памяти, проверки, модели, история и результат."},
      {id:"journal",selector:"#openJournal",title:"Журнал",description:"Показывает важные события программы, ошибки, диагностику и историю действий. Полезен, когда нужно понять, что произошло."},
      {id:"view-switch",selector:".workspace-view-switch",title:"Карты идей и кода",description:"Переключает два разных взгляда на проект. Карта идей хранит вашу схему, а карта кода показывает структуру реальных файлов и функций."},
      {id:"zoom",selector:".toolbar-zoom",title:"Масштаб полотна",description:"Уменьшает и увеличивает карту. «Всё полотно» возвращает камеру так, чтобы увидеть содержимое целиком."},
      {id:"interface-settings",selector:"#openInterfaceSettings",title:"Настройки интерфейса",description:"Здесь меняются размер интерфейса, текст, карточки, плотность, сетка, анимации и оформление всей программы."},
      {id:"tutorial-help",selector:"#guidedTourHelp",title:"Самоучитель",description:"Эта кнопка запускает подсказки для экрана, который открыт сейчас. Программа запомнит место, где вы остановились."}
    ]
  });

  const chatGroup={
    id:"codex",
    title:"Codex и умная память",
    steps:[
      {id:"chat-panel",selector:"#codexChatPanel",title:"Чат Codex",description:"Рабочая панель общения с моделью. Ответы и фоновые запросы продолжают выполняться, даже когда поверх открыт самоучитель."},
      {id:"chat-input",selector:"#codexChatInput",title:"Сообщение",description:"Введите сюда вопрос или задачу. Высоту поля можно менять ручкой над ним."},
      {id:"chat-send",selector:"#codexChatSend",title:"Отправить",description:"Запускает обычный запрос или создаёт задачу умной памяти — это зависит от выбранного режима ниже."},
      {id:"chat-route",selector:".codex-chat-models",title:"Модель, reasoning и доступ",description:"Для обычного запроса здесь выбираются модель, глубина рассуждения и разрешённый доступ к проекту."},
      {id:"smart-memory",selector:"#codexManagedMode",title:"Умная память",description:"Превращает сообщение в управляемую многоэтапную задачу с планом, моделями, проверками и сохранённой историей."},
      {id:"smart-memory-options",selector:"#codexManagedOptions",title:"Настройки умной памяти",description:"Когда умная память включена, здесь выбираются глубина выполнения, шаблон моделей, уровень проверки и участие пользователя."},
      {id:"chat-collapse",selector:"#toggleCodexChat",title:"Свернуть или развернуть чат",description:"Освобождает место для полотна или возвращает рабочую панель Codex. Состояние чата при этом не теряется."}
    ]
  };

  const tours={
    ideas:[
      projectGroup(),
      {
        id:"idea-tools",
        title:"Создание карты идей",
        steps:[
          {id:"idea-sidebar",selector:"#leftSidebar .side-head",title:"Элементы схемы",description:"Левая панель содержит поиск и инструменты добавления капсул. Перетащите элемент на полотно или нажмите его."},
          {id:"idea-palette",selector:"#palette",title:"Палитра элементов",description:"Здесь собраны обычные карточки, файлы, изображения, музыка, ссылки и ваши шаблоны."},
          {id:"idea-layout",selector:"#ideaAutoLayout",title:"Устранение наложений",description:"Перемещает только перекрывающиеся капсулы до ближайшего свободного места. Остальная схема остаётся на своих местах."},
          {id:"idea-canvas",selector:"#viewport",title:"Полотно карты",description:"Главное пространство схемы. Левой кнопкой выбирают и перетаскивают элементы, средней — двигают камеру, колесом — меняют масштаб."},
          {id:"idea-node",selector:".node:not(.code-map-node)",title:"Капсула",description:"Капсула хранит название, описание, тип, материалы и связи. Кнопки на ней открывают редактирование и дополнительные действия."},
          {id:"idea-inspector",selector:"#inspector",title:"Подробности",description:"Правая панель показывает выбранную капсулу: описание, вложения, параметры и доступные действия."},
          {id:"idea-sidebars",selector:"#toggleLeft",title:"Боковые панели",description:"Круглые стрелки сворачивают панели, когда для полотна нужно больше места. Аналогичная кнопка есть справа."}
        ]
      },
      chatGroup
    ],
    code:[
      projectGroup(),
      {
        id:"code-index",
        title:"Подготовка карты кода",
        steps:[
          {id:"code-index-state",selector:".code-map-index-section",title:"Индекс проекта",description:"Показывает, сколько файлов и символов найдено. Кнопка сканирования обновляет карту после изменений исходного кода."},
          {id:"code-presentation",selector:"#codeMapPresentationSection",title:"Представление",description:"Выбирает, что именно показывать: структуру, состав файла, вызовы, зависимости, влияние изменений или циклы."},
          {id:"code-presentation",selector:"#codeMapPresentationSection",title:"Папки или код",description:"Две кнопки переключают карту папок и анализ кода. Ниже показываются только настройки, которые действительно работают в выбранном представлении."},
          {id:"code-description",selector:".code-map-description-section",title:"Расшифровка",description:"Создаёт понятные названия, описания и роли для папок, файлов и элементов кода с помощью выбранной модели."},
          {id:"code-search",selector:"#codeMapSearchSection",title:"Поиск по смыслу",description:"Ищет по расшифрованным названиям и описаниям. Результаты временно появляются на полотне, а крестик возвращает прежний вид."}
        ]
      },
      {
        id:"code-canvas",
        title:"Работа со структурой",
        steps:[
          {id:"code-workspace",selector:"#viewport",title:"Полотно кода",description:"Здесь строится выбранное представление проекта. Нажатие на карточку раскрывает путь или связанные элементы согласно режиму."},
          {id:"code-node",selector:".code-map-node",title:"Карточка кода",description:"Карточка может обозначать папку, файл, модуль, класс или функцию. Цвет и подписи помогают отличать их роли."},
          {id:"code-right-tabs",selector:".code-map-right-tabs",title:"Проект, сведения и связи",description:"Справа остаётся дерево проекта, подробности выбранного объекта и его связи. Выбор в дереве открывает путь к объекту на полотне."},
          {id:"code-project-tree",selector:"#codeMapProjectTree",title:"Дерево проекта",description:"Обычная навигация по папкам и файлам. Отсюда также можно создавать и перемещать объекты проекта."},
          {id:"code-panel-toggles",selector:"#toggleRight",title:"Освободить место",description:"Сверните правую или левую панель, если нужно больше места для большой структуры. Повторное нажатие вернёт панель."}
        ]
      },
      chatGroup
    ],
    settings:[
      {
        id:"settings-main",
        title:"Настройки интерфейса",
        steps:[
          {id:"settings-header",selector:".interface-settings-head",title:"Настройки интерфейса",description:"Это окно меняет только удобство и внешний вид программы. Масштаб самих карт настраивается отдельно."},
          {id:"settings-tabs",selector:".interface-settings-tabs",title:"Два раздела",description:"«Интерфейс» отвечает за размеры и поведение, «Оформление» — за цветовую тему всей программы."},
          {id:"settings-scale",selector:"#interfaceScale",title:"Размер интерфейса",description:"Одновременно увеличивает или уменьшает панели, кнопки и поля, не меняя масштаб объектов на полотне."},
          {id:"settings-text",selector:"#interfaceTextSize",title:"Размер текста",description:"Меняет основной текст и подписи независимо от размера карточек."},
          {id:"settings-card",selector:"#interfaceCardTextSize",title:"Текст и размер карточек",description:"Увеличивает текст внутри карточек и вместе с ним их размеры и внутренние отступы."},
          {id:"settings-codex-layout",selector:"#interfaceCodexPanelLayout",title:"Расположение панели Codex",description:"Переключает компактную панель между боковыми областями и сохранённую нижнюю полосу на всю ширину окна."},
          {id:"settings-behavior",selector:"#interfaceAnimations",title:"Анимации и сетка",description:"Анимации управляют плавностью переходов. Сетку можно скрыть, если нужен более спокойный фон полотна."},
          {id:"settings-save",selector:".interface-settings-footer",title:"Сохранение",description:"«Сохранить» применяет выбранный вид постоянно, «Отмена» возвращает состояние до открытия окна."}
        ]
      }
    ],
    journal:[
      {
        id:"journal-main",
        title:"Журнал приложения",
        steps:[
          {id:"journal-header",selector:".journal-modal-head",title:"Журнал",description:"Здесь собраны реальные события текущего сеанса и выбранного проекта."},
          {id:"journal-settings",selector:".journal-settings",title:"Что записывать",description:"Можно отключить журнал, запись в файл или выбрать подробность — от ошибок до полной диагностики действий."},
          {id:"journal-filters",selector:".journal-filters",title:"Поиск и фильтры",description:"Оставьте только нужный текст, уровень или раздел. Экспорт создаёт диагностический JSON, не меняя проект."},
          {id:"journal-list",selector:"#journalList",title:"Список событий",description:"Каждая запись показывает время, важность, раздел и подробности. Новые события появляются без перезапуска окна."}
        ]
      }
    ],
    "file-preview":[
      {
        id:"preview-main",
        title:"Просмотр файла",
        steps:[
          {id:"preview-head",selector:".file-preview-head",title:"Открытый файл",description:"Верхняя строка показывает путь и тип файла. Отсюда можно открыть исходный текст или внешнюю программу."},
          {id:"preview-body",selector:".file-preview-body",title:"Содержимое",description:"Текст, Markdown, изображение, аудио, видео или PDF открываются прямо поверх полотна."},
          {id:"preview-controls",selector:"#filePreviewControls",title:"Управление просмотром",description:"Для изображений и документов здесь доступны масштаб, подгонка и поворот. Колесо прокручивает открытый документ, а не полотно."}
        ]
      }
    ]
  };

  const resolveContext=()=>{
    if(!document.querySelector("#filePreviewOverlay")?.hidden)return"file-preview";
    if(document.querySelector("#journalModal")?.classList.contains("show"))return"journal";
    if(document.querySelector("#interfaceSettingsModal")?.classList.contains("show"))return"settings";
    return document.querySelector("#appShell")?.classList.contains("code-map-mode")?"code":"ideas";
  };
  const tutorial=window.GuidedTour.create({tours,resolveContext,storageKey:"vsc-main-guided-tour-v1"});
  document.querySelector("#guidedTourHelp")?.addEventListener("click",()=>tutorial.start());
  document.querySelectorAll("[data-guided-tour-context]").forEach(button=>button.addEventListener("click",()=>tutorial.start(button.dataset.guidedTourContext)));
  window.mainGuidedTour=tutorial;
})();
