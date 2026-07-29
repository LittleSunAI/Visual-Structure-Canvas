(() => {
  "use strict";
  if(!window.GuidedTour)return;

  const tours={
    overview:[
      {
        id:"commands",
        title:"Управление задачами",
        steps:[
          {id:"center-brand",selector:".brand",title:"Центр управления",description:"Это отдельное рабочее место для больших задач проекта. Закрытие главной программы также закрывает Центр и останавливает активное выполнение."},
          {id:"new-task",selector:"#newTask",title:"Новая задача",description:"Создаёт одну глобальную цель: например, сделать приложение. Внутренние этапы не превращаются в отдельные задачи списка."},
          {id:"run-controls",selector:".command-actions",title:"Запуск, пауза и остановка",description:"Эти кнопки управляют выбранной задачей. Пауза сохраняет состояние, остановка завершает текущую попытку."},
          {id:"session-state",selector:".session-metrics",title:"Состояние системы",description:"Показывает подключение Codex, активную работу, токены и время. Рядом находятся настройки, выбор проекта, обновление и самоучитель."},
          {id:"task-settings",selector:"#taskSettings",title:"Настройки задач",description:"Выбирает значения для новых задач: уровень выполнения, проверки, участие пользователя и семь модельных этапов умной памяти."},
          {id:"choose-project",selector:"#chooseProject",title:"Выбрать проект",description:"Переключает рабочий проект Центра. Задачи и память всегда остаются связаны со своей папкой проекта."},
          {id:"center-help",selector:"#taskCenterTourHelp",title:"Самоучитель Центра",description:"Запускает объяснения для текущего окна или открытого диалога и продолжает с сохранённого шага."}
        ]
      },
      {
        id:"list",
        title:"Список задач",
        steps:[
          {id:"task-search",selector:".sidebar-head",title:"Поиск и статусы",description:"Фильтрует глобальные задачи по названию и состоянию: в работе, на паузе, завершённые и другие."},
          {id:"task-list",selector:"#taskList",title:"Карточки задач",description:"Карточка показывает цель, статус, текущий этап, прогресс, модель, время и токены. Нажмите её, чтобы открыть подробности."},
          {id:"task-header",selector:"#taskHeader",title:"Паспорт выбранной задачи",description:"Показывает цель, приоритет, фактическую модель, reasoning, проверку, время и общий статус выбранной задачи."}
        ]
      },
      {
        id:"workbench",
        title:"Рабочее пространство задачи",
        steps:[
          {id:"task-tabs",selector:"#tabs",title:"Восемь разделов",description:"Задача, план, этапы ИИ, проверки, модели, память, история и результат — разные уровни одной глобальной задачи."},
          {id:"task-content",selector:"#tabContent",title:"Содержимое раздела",description:"Здесь показываются только реальные данные выбранной задачи и её рабочей папки: без выдуманного прогресса и подставных результатов."},
          {id:"empty-workbench",selector:"#emptyState",title:"Сначала выберите задачу",description:"Если задача ещё не выбрана, рабочая область остаётся пустой. Создайте новую задачу или выберите существующую слева."}
        ]
      }
    ],
    "new-task":[
      {
        id:"new-task-form",
        title:"Создание задачи",
        steps:[
          {id:"new-task-purpose",selector:"#taskDialog header",title:"Новая глобальная задача",description:"Название формулирует цель, а описание — ожидаемый результат, ограничения и важные условия."},
          {id:"new-task-fields",selector:"#taskDialog .dialog-grid",title:"Параметры выполнения",description:"Уровень определяет глубину работы, приоритет — порядок, шаблон — распределение моделей, проверка — строгость финального контроля."},
          {id:"new-task-files",selector:"#addFiles",title:"Материалы",description:"Прикрепляет файлы как исходные материалы задачи, не заменяя рабочую папку проекта."},
          {id:"new-task-actions",selector:"#taskDialog footer",title:"Черновик или запуск",description:"Черновик сохраняется без запуска. «Добавить в очередь» создаёт готовую к выполнению задачу."}
        ]
      }
    ],
    "task-settings":[
      {
        id:"settings",
        title:"Настройки умной памяти",
        steps:[
          {id:"settings-head",selector:"#taskSettingsDialog header",title:"Настройки задач",description:"Эти значения используются как основа для новых задач текущего проекта."},
          {id:"settings-tabs",selector:"#taskSettingsTabs",title:"Три раздела",description:"Общие параметры, выбор шаблона и точная настройка моделей по этапам разделены, чтобы не смешивать разные решения."},
          {id:"settings-general",selector:"[data-settings-tab='general']",title:"Общие параметры",description:"Эта вкладка задаёт глубину выполнения, уровень проверки и правило: может ли система просить пользователя о ручной проверке."},
          {id:"settings-template",selector:"[data-settings-tab='templates']",title:"Шаблон моделей",description:"Эта вкладка выбирает готовое распределение моделей. Встроенный вариант можно взять за основу и сохранить как свой."},
          {id:"settings-models",selector:"[data-settings-tab='tasks']",title:"Семь модельных этапов",description:"Здесь отдельно настраиваются приём, контекст, анализ, планирование, выполнение, проверка и финальный контроль."},
          {id:"settings-save",selector:"#taskSettingsDialog footer",title:"Сохранить настройки",description:"Изменения применяются к новым задачам. Уже выполненные этапы существующих задач не переписываются."}
        ]
      }
    ],
    "plan-dialog":[
      {
        id:"plan-edit",
        title:"Изменение плана",
        steps:[
          {id:"plan-text",selector:"#planSteps",title:"Шаги плана",description:"Каждая строка становится отдельным шагом. Сохранение создаёт новую ревизию и не уничтожает исходный ответ умной памяти."},
          {id:"plan-save",selector:"#planDialog footer",title:"Новая ревизия",description:"Изменять можно будущие шаги остановленной задачи. Выполненные доказательства остаются неизменными."}
        ]
      }
    ],
    "template-dialog":[
      {
        id:"template-edit",
        title:"Свой шаблон моделей",
        steps:[
          {id:"template-name",selector:"#templateDialog header",title:"Новый шаблон",description:"Создаёт понятный именованный маршрут моделей, который можно повторно выбирать для новых задач."},
          {id:"template-groups",selector:"#templateDialog .dialog-grid",title:"Модель для каждого этапа",description:"Для каждого реального этапа отдельно выбираются модель и глубина reasoning."},
          {id:"template-save",selector:"#templateDialog footer",title:"Сохранить шаблон",description:"Шаблон сохраняется в проекте и появляется в списке моделей без изменения уже завершённых этапов."}
        ]
      }
    ]
  };

  const resolveContext=()=>{
    if(document.querySelector("#taskSettingsDialog")?.open)return"task-settings";
    if(document.querySelector("#taskDialog")?.open)return"new-task";
    if(document.querySelector("#planDialog")?.open)return"plan-dialog";
    if(document.querySelector("#templateDialog")?.open)return"template-dialog";
    return"overview";
  };
  const tutorial=window.GuidedTour.create({tours,resolveContext,storageKey:"vsc-task-center-guided-tour-v1"});
  document.querySelector("#taskCenterTourHelp")?.addEventListener("click",()=>tutorial.start());
  document.querySelectorAll("[data-task-tour-context]").forEach(button=>button.addEventListener("click",()=>tutorial.start(button.dataset.taskTourContext)));
  window.taskCenterGuidedTour=tutorial;
})();
