/* Lazy, delegated help. No settings, navigation, subscription or IO ownership. */
(function(){
 'use strict';
 if(window.CanvasDetailedHelp)return;
 const text={...window.CanvasSidebarHelpText,
  workflowProfile:'Готовый набор настроек процесса. «Свой» сохраняет индивидуальный выбор. Модели, доступ и инструкции настраиваются отдельно.',
  executionMode:'При выполнении целиком работа передаётся одним заданием. По шагам — выполняется план внедрения последовательно. Проверки после шагов включаются отдельным переключателем и не заменяют финальные проверки.',
  checkAfterEachStep:'Проверять результат отдельного шага перед переходом к следующему. Доступно при наличии плана внедрения и выполнении по шагам. Финальные проверки после всего внедрения настраиваются отдельно.',
  finalVerificationEnabled:'Запускать финальные проверки после завершения внедрения. Выключение делает недоступными параметры этого блока и не отключает отдельно выбранные проверки шагов.',
  model:'Модель для указанной роли. Уже начатый запрос продолжает работать со своим сохранённым выбором модели.',
  modelId:'Модель для указанной роли. Уже начатый запрос продолжает работать со своим сохранённым выбором модели.',
  reasoningEffort:'Глубина рассуждения выбранной модели. Доступные значения зависят от модели; настройка применяется к следующим запросам соответствующей роли.',
  instructions:'Дополнительный текст для указанной роли. Он дополняет штатные инструкции инструмента. Уже начатый запрос сохраняет переданный ему текст.',
  instruction:'Задание и ограничения для этой работы. Укажите ожидаемый результат и существенные условия; не включайте данные, которые не следует передавать выбранной модели.',
  profile:'Готовый набор параметров. При индивидуальном изменении настроек используется свой профиль; настройка моделей сохраняет отдельный смысл.',
  analysisMode:'Когда выполнять анализ результатов проб. Выбранный режим относится к этой задаче Тестирования; сами результаты и последующее применение остаются отдельными действиями.',
  advisorModel:'Модель обсуждения задачи Тестирования. Остальные три модели назначаются отдельно. Глубина рассуждения у Тестирования общая.',
  collectionModel:'Модель сбора проб в Тестировании. Она работает с выделенной копией проекта; применение в исходном проекте остаётся отдельным подтверждаемым действием.',
  analysisModel:'Модель анализа результатов Тестирования. Выбор не запускает анализ сам по себе.',
  executorModel:'Модель внесения изменений в полигон Тестирования. Перенос результата в основной проект выполняется отдельно.',
  autonomy_mode:'Участие пользователя в этой проработке идеи. Меняет порядок совместной работы; права доступа задаются отдельно.',
  access_mode:'Доступ для работы этой проработки. Настройка участия пользователя не заменяет разрешения на операции.',
  scopeKind:'Область этой работы: весь проект либо выбранная часть. Ограничения и защищённые пути продолжают действовать внутри выбранной области.',
  scopeStrategy:'Способ распределить область проверки между её проходами. Не меняет выбранные направления и разрешённые методы проверки.',
  participationMode:'Как пользователь участвует в этой проверке. Разрешения на изменения задаются отдельно; участие не разрешает запись само по себе.',
  permissionMode:'Какие действия разрешены этой проверке и где требуется согласование. Выбор модели и направления проверки не расширяет эти права.',
  totalPasses:'Число запланированных проходов проверки. Лимит повторов при проблемах задаётся отдельно.',
  retryBudget:'Допустимый бюджет повторных попыток проверки. Он не является числом запланированных проходов.',
  comments:'Дополнительные замечания для этой проверки. Они не изменяют отдельно заданные ограничения области и доступа.',
  exclusions:'Пути, исключённые из области работы. Указывайте их в формате, который принимает это поле.',
  protectedPaths:'Пути, которые необходимо сохранить защищёнными. Выбранный широкий охват работы не отменяет эти ограничения.',
  includePaths:'Пути, включённые в область работы. Пустой список и явно перечисленные пути обрабатываются по штатным правилам инструмента.',
  searchPreset:'Набор категорий для поиска кандидатов очистки. Найденный кандидат ещё не означает разрешения на его удаление.',
  policy:'Правила отбора и обработки кандидатов очистки. Проверка безопасности и подтверждение применения остаются отдельными настройками.',
  confirmation:'Порядок подтверждения очистки. Поиск кандидатов и фактическое изменение проекта — разные действия.',
  executionStrategy:'Способ выполнения согласованных изменений очистки. Не отменяет ограничения области и защищённые пути.',
  autoContinue:'Автоматически переходить к следующим разрешённым этапам этой очистки. Ожидание обязательного решения пользователя сохраняется.',
  preset:'Готовый набор настроек этого инструмента. Для отдельных параметров используются их собственные поля.',
  level:'Уровень подробности логирования. Категории и область, в которой добавляются точки, выбираются отдельно.',
  reviewBeforeApply:'Показывать подготовленные изменения логирования перед применением. Анализ и подготовка ещё не изменяют исходный проект.',
  reconcileBeforeStart:'Сначала согласовать уже существующее логирование с новым добавлением. Не заменяет выбранные категории и область работы.',
  convertExisting:'Учитывать преобразование существующих точек логирования при подготовке изменений.',
  evaluationScope:'Какие материалы оценивать. Выбранный вид оценки и её критерии задаются отдельно.',
  evaluationKind:'Вид оценки материалов. Он не выполняет подготовку или применение изменений сам по себе.',
  evaluationCriteria:'Критерии оценки материалов. Опишите, какой результат считается приемлемым для этой задачи.',
  preparationText:'Указания для подготовки материалов. Подготовленный результат и его применение в проекте — разные этапы.',
  fixMode:'Способ обработки замечаний к материалам. Применение изменений сохраняет собственные штатные ограничения.',
  requirementsScope:'К какому материалу или области относятся редактируемые требования. Требования другой области не заменяются этим выбором.',
  language:'Язык материала. Это требование к содержимому, а не язык интерфейса Canvas.',
  style:'Пожелания к стилю материала. Они учитываются вместе с заданием и другими требованиями.',
  structure:'Требования к структуре материала: разделы, порядок и существенные части результата.',
  choiceOwner:'Кто выбирает вариант дизайна. Это не разрешение на самостоятельное внедрение в исходный проект.',
  generation:'Режим подготовки вариантов дизайна. Выбор конкретного варианта и его последующее внедрение остаются отдельными действиями.',
  origin:'Источник задания на дизайн. Материалы и критерии добавляются своими штатными действиями.',
  density:'Желаемая плотность интерфейса в задаче дизайна: компактность или свободное расположение элементов.',
  width:'Пожелание к ширине создаваемого интерфейса. Адаптация к другим размерам проверяется отдельно.',
  palette:'Пожелания к цветовой палитре создаваемого интерфейса.',
  surface:'Оформление поверхностей и блоков создаваемого интерфейса.',
  controlSize:'Желаемый размер элементов управления в создаваемом дизайне.',
  controlShape:'Желаемая форма элементов управления создаваемого интерфейса.',
  rounding:'Степень скругления углов в создаваемом дизайне.',
  textSize:'Желаемый размер текста создаваемого интерфейса. Масштаб самого Canvas настраивается отдельно.',
  lineSpacing:'Желаемый межстрочный интервал в создаваемом интерфейсе.',
  effects:'Пожелания к визуальным эффектам. Они не являются разрешением менять поведение продукта.',
  animation:'Пожелания к анимации создаваемого интерфейса.',
  strictness:'Строгость оценки текущего варианта дизайна. Применяется вместе с выбранными критериями и замечанием.',
  comment:'Замечание к выбранному объекту или варианту. Оно сохраняет принадлежность текущей задаче и материалу.',
  quickSeconds:'Порог времени для отнесения тестов к быстрым. Фильтр быстрых тестов использует этот порог.',
  slowSeconds:'Порог времени для отнесения тестов к долгим. Исключение долгих тестов использует этот порог.',
  historyLimit:'Ограничение хранения истории запусков Автотестов. Это не лимит количества проверок в одном запуске.',
  kind:'Тип тестов для текущего набора. Поиск и отметки файлов задаются отдельно.',
  testQuery:'Поиск по каталогу тестов. Тесты не удаляются из проекта при изменении поисковой строки.',
  network:'Разрешение сетевых действий для этого проверяющего. Настройка не создаёт endpoint и не отменяет ограничения среды.',
  visual:'Допустимость визуальной проверки для этого проверяющего. Адрес страницы и состояния задаются в соответствующем методе.',
  timeoutMs:'Предельное время выполнения этой проверки в миллисекундах.',
  cwd:'Рабочая папка команды проверки. Используйте путь внутри разрешённой области.',
  url:'Адрес ресурса для выбранного действия. Допустимость обращения определяется настройками метода и доступа.',
  headers:'Заголовки HTTP-запроса проверки. Не указывайте секреты, которые не следует передавать этой операции.',
  body:'Тело HTTP-запроса для выбранной проверки.',
  httpMethod:'HTTP-метод для обращения к указанному адресу.',
  endpoints:'Адреса, на которых допускается проверка. Сами по себе они не включают сетевой метод.',
  dataClasses:'Классы данных, с которыми допускается работать при проверке.',
  codeMapProjection:'Способ отображения связей на карте кода. Представление карты не изменяет исходные файлы.',
  codeMapCallDirection:'Направление отображаемых вызовов: к выбранному объекту или от него.',
  codeMapDependencyScope:'Глубина и область зависимостей, показываемых на карте кода.',
  codeMapDescriptionModeSelect:'Режим подготовки описаний кода. Показ кода и описание модели — разные действия.',
  codeMapDescriptionScope:'Область подготовки описаний. Выбор не запускает описание сам по себе.',
  codeMapDescriptionUpdateChanged:'Обновлять описания изменившихся элементов. Остальные ограничения области сохраняются.',
  codeMapSearchDomain:'В какой части карты кода выполнять поиск.',
  codeMapFolderDisplay:'Способ отображения папок карты кода. Исходная структура проекта сохраняется.',
  codeMapFolderGrouping:'Группировка папок на карте. Это настройка представления.',
  codeMapFolderColumns:'Число колонок при отображении папок карты кода.',
  codeMapColorMode:'Правило цветового выделения элементов карты кода.',
  codeMapSignificance:'Какие элементы показывать с учётом их значимости на карте.',
  codeMapCodeView:'Представление исходного кода в выбранном объекте карты.',
  implementationUpdateMode:'Режим обновления карты реализации по коду проекта. Ручная карта идей остаётся отдельным пространством.',
  implementationUpdateScope:'Область обновления карты реализации. Выбранная область не является задачей Внедрения.',
 };
 const labels={Роль:'Участник работы со своей функцией. Назначение конкретной роли описано рядом с её именем.',Модель:text.model,Рассуждение:text.reasoningEffort};
 let popup=null,current=null,timer=null,closeTimer=null,sourceTitle=null;
 const id='canvasSidebarHelp';
 function scope(node){return node?.closest?.('#leftSidebar,#inspector,.canvas-model-settings,.implementation-models-dialog,.canvas-map-model-dialog');}
 function visible(node){return node?.isConnected&&node.getClientRects().length&&!node.closest('[hidden]');}
 function info(target){
  if(!scope(target))return null;
  const anchor=target.closest('label,.sidebar-toggle-row,.canvas-model-title,.canvas-model-head>span,[aria-description]')||target.closest('input,select,textarea');if(!anchor)return null;
  const control=anchor.matches('input,select,textarea')?anchor:anchor.querySelector('input,select,textarea');
  const keys=control?[control.id,control.name,...[...control.attributes].filter(a=>a.name.startsWith('data-')).map(a=>a.value)].filter(Boolean):[];
  if(control?.hasAttribute('data-project-transfer-route'))keys.unshift('route');
  let help=anchor.getAttribute('aria-description')||'';
  for(const key of keys){if(help)break;help=text[key]||text[key.split('.').at(-1)]||(/(?:Model|ModelId)$/.test(key)?text.modelId:/ReasoningEffort$/.test(key)?text.reasoningEffort:/(?:Instructions|instruction)$/.test(key)?text.instructions:'');}
  if(control?.closest('.canvas-shared-reasoning'))help='Общая глубина рассуждения всех ролей Тестирования. Модели ролей выбираются отдельно; отдельных уровней рассуждения у этого инструмента нет.';
  if(!help)help=labels[anchor.textContent.trim()]||[anchor.title,control?.title].find(t=>t&&t.length>35)||'';
  if(!help)return null;
  const disabled=control?.matches(':disabled');if(disabled)help+='\n\nСейчас поле недоступно. '+(['checkAfterEachStep','specConsistencyEnabled'].some(k=>keys.includes(k))?'Оно применяется при наличии плана внедрения и выполнении по шагам.':'Доступность зависит от выбранного режима и состояния работы.');
  return {anchor,control,text:help};
 }
 function unlink(){if(!current)return;for(const n of [current.anchor,current.control].filter(Boolean)){const value=(n.getAttribute('aria-describedby')||'').split(/\s+/).filter(v=>v&&v!==id).join(' ');if(value)n.setAttribute('aria-describedby',value);else n.removeAttribute('aria-describedby');}if(sourceTitle?.node.isConnected&&!sourceTitle.node.hasAttribute('title'))sourceTitle.node.title=sourceTitle.text;sourceTitle=null;}
 function hide(){
  clearTimeout(timer);clearTimeout(closeTimer);unlink();current=null;
  if(!popup)return;
  if(popup.matches(':popover-open'))popup.hidePopover();
  popup.hidden=true;
 }
 function position(){if(!current||!popup)return;const r=current.anchor.getBoundingClientRect(),pad=10;popup.style.left=Math.max(pad,Math.min(r.left,innerWidth-popup.offsetWidth-pad))+'px';const below=r.bottom+7;popup.style.top=Math.max(pad,Math.min(below+popup.offsetHeight<innerHeight-pad?below:r.top-popup.offsetHeight-7,innerHeight-popup.offsetHeight-pad))+'px';}
 function refresh(){if(!current)return;if(!visible(current.anchor)){hide();return;}const updated=info(current.control||current.anchor);if(!updated){hide();return;}current=updated;popup.textContent=current.text;for(const n of [current.anchor,current.control].filter(Boolean)){const values=new Set((n.getAttribute('aria-describedby')||'').split(/\s+/).filter(Boolean));values.add(id);n.setAttribute('aria-describedby',[...values].join(' '));}position();}
 function show(value){
  if(!visible(value.anchor))return;
  hide();
  current=value;
  if(!popup){
   popup=document.createElement('div');
   popup.id=id;
   popup.className='canvas-sidebar-help';
   popup.setAttribute('role','tooltip');
   popup.setAttribute('popover','manual');
   popup.addEventListener('pointerenter',()=>clearTimeout(closeTimer));
   popup.addEventListener('pointerleave',()=>{closeTimer=setTimeout(hide,220);});
  }
  const ownerDialog=value.anchor.closest('dialog[open]');
  (ownerDialog||document.body).append(popup);
  const titled=[value.anchor,value.control].find(n=>n?.hasAttribute('title'));
  if(titled){sourceTitle={node:titled,text:titled.title};titled.removeAttribute('title');}
  popup.hidden=false;
  popup.showPopover();
  refresh();
 }
 function schedule(target,delay){const value=info(target);if(!value){clearTimeout(timer);return;}clearTimeout(closeTimer);if(current?.anchor===value.anchor&&!popup.hidden)return;clearTimeout(timer);timer=setTimeout(()=>show(value),delay);}
 document.addEventListener('pointerover',e=>{if(popup?.contains(e.target)){clearTimeout(closeTimer);return;}schedule(e.target,650);});
 document.addEventListener('pointerout',e=>{const next=e.relatedTarget;if(current?.anchor.contains(next)||popup?.contains(next))return;clearTimeout(timer);if(current)closeTimer=setTimeout(hide,220);});
 document.addEventListener('focusin',e=>schedule(e.target,250));
 document.addEventListener('focusout',e=>{if(!current?.anchor.contains(e.relatedTarget))hide();});
 document.addEventListener('pointerdown',e=>{if(!popup?.contains(e.target))hide();},true);
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&current&&!popup.hidden){hide();e.preventDefault();e.stopImmediatePropagation();}},true);
 for(const event of ['vsc-workspace-navigation-requested','vsc-project-opened'])window.addEventListener(event,hide);
 window.addEventListener('resize',hide);document.addEventListener('scroll',e=>{if(current&&!popup.contains(e.target))hide();},true);
 window.SidebarHelp=Object.freeze({refresh,hide});
})();
