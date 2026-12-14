"use strict";

// Presentation only: persisted keys, file paths and prompt bodies stay unchanged.
(()=>{
  const roles={advisor:"Ассистент проекта",thinker:"Мыслитель",specAuthor:"Автор спецификации",specAnalyzer:"Анализ пересечений",specEditor:"Редактор спецификаций",documentChecker:"Проверка документов",executor:"Исполнитель",stepVerifier:"Проверка шага",finalSpec:"Соответствие заданию",finalFunctional:"Работоспособность",finalUiQuality:"Качество интерфейса",finalSafety:"Безопасность",finalPerformance:"Производительность",supervisor:"Надзиратель",mapBuilder:"Обновление карты"};
  const values={DIRECT_ORDER:"Прямое поручение",NEEDS_ATTENTION:"Требуется внимание",BLOCKED:"Нужны уточнения",RECOVERY:"Восстановление",CHECKING:"Проверяется",REVISING:"Доработка",PASS:"Пройдено",FAIL:"Найдены проблемы",PASSED:"Пройдено",STALE:"Требует перепроверки",FIXED:"Исправлено",true:"Включены",false:"Выключены",none:"Без плана",reuseAccepted:"Использовать принятый",generate:"Создать новый",whole:"Целиком","semantic-parts":"По смысловым частям",steps:"По шагам",items:"По пунктам",standard:"Обычная",highGuidance:"Подробная",high_guidance:"Подробная",fast:"Быстро",balanced:"Сбалансированно",deep:"Глубоко",custom:"Свой",USER_LEADS:"Решаю я",COLLABORATIVE:"Решаем вместе",AI_LEADS:"Предлагает ИИ",AUTONOMOUS:"Автономно","user-led":"Пользователь ведёт",collaborative:"Совместно",automatic:"Автоматически",independent_audit:"Проверить и передать замечания",check_and_fix:"Проверить и сразу исправить",ai:"Только ИИ",userAndAi:"ИИ и пользователь",forbidden:"Запрещены","allowed-if-needed":"По необходимости",allowed:"Разрешены",projectWrite:"Только проект",fullComputer:"Полный доступ к компьютеру",off:"Выключены",relevant:"По необходимости",required:"Обязательны",critical:"Критическая",info:"Информация",all:"Все",active:"Активна",unverified:"Не подтверждена","fixed-needs-recheck":"Исправлена, нужна перепроверка",verified:"Подтверждена","false-positive":"Ложное срабатывание",deferred:"Отложена",excluded:"Исключена","accepted-risk":"Риск принят","needs-decision":"Нужно решение",confirmed:"Подтверждено",hypothesis:"Гипотеза",mapped:"На карте",unmapped:"Не сопоставлено",stale:"Устарело",eligible:"Можно планировать",manual:"Требует решения","static-read":"Чтение кода",command:"Команда",http:"HTTP",visual:"Интерфейс",low:"Низкая",medium:"Средняя",high:"Высокая",xhigh:"Очень высокая",max:"Максимальная",ultra:"Предельная",SPEC:"Соответствие заданию",UI_QUALITY:"Качество интерфейса",SAFETY:"Безопасность",PERFORMANCE:"Производительность",FUNCTIONAL:"Работоспособность",DISCUSSION:"Обсуждение",ACTIVE:"Активна",IDLE:"Не запущено",RUNNING:"Выполняется",QUEUED:"В очереди",PENDING:"Ожидает",PAUSED:"На паузе",COMPLETED:"Завершено",COMPLETE:"Завершено",DONE:"Готово",CANCELLED:"Отменено",STOPPED:"Остановлено",FAILED:"Ошибка",WAITING:"Ожидание",USER:"Ответ пользователя",CAPACITY:"Доступность модели",SOURCE_IDEA_CHECK:"Проверка исходных материалов",TECH:"Техническое задание",TECH_CHECKS:"Проверка технического задания",PLAN:"План внедрения",PLAN_CHECKS:"Проверка плана",EXECUTION:"Внедрение",VERIFICATION_PLAN:"План проверок",VERIFICATION_PLAN_CHECKS:"Проверка плана приёмки",FINAL_CHECKS:"Финальные проверки"};
  const documents={"USER_CONTEXT.md":["Замысел и пожелания","Что вы хотите создать, для кого и с какими ограничениями."],"AGREEMENTS.md":["Принятые решения","Договорённости с Ассистентом, которые нужно учесть при внедрении."],"CURRENT_TASK.json":["Задание для Мыслителя","Подготовленное поручение: цель, материалы и ожидаемый результат."],"TECH_MANIFEST.json":["Состав технического задания","Служебный указатель на принятые технические документы."],"PLAN_MANIFEST.json":["Состав плана","Служебный указатель на принятые части плана."],"PLAN.json":["План внедрения","Группы и шаги реализации проекта."],"TECH.md":["Техническое задание","Принятые требования и технические решения."],"VERIFICATION_PLAN.md":["План проверок","Что проверить в готовом проекте."]};
  Object.assign(values,{running:"Выполняется",draft:"Подготовка",paused:"На паузе",stopped:"Остановлено",complete:"Завершено",attention:"Требуется внимание","series-complete":"Все проходы завершены","series-running":"Серия выполняется","waiting-permission":"Ожидает разрешения",analyzing:"Анализ",BUILDING:"Подготовка спецификаций",ANALYZING:"Анализ пересечений",EDITING:"Согласование спецификаций",REVIEWING:"Проверка набора",READY:"Готовы к внедрению",STALE:"Требуют обновления"});
  const label=value=>values[value]||String(value??"—");
  // Display dictionaries stay keyed by the original machine role/status. These
  // getters never write model IDs, prompt entries, settings or persisted data.
  for(const [domain,dictionary]of [['roles',roles],['values',values]])for(const id of Object.keys(dictionary)){
    const original=dictionary[id];Object.defineProperty(dictionary,id,{enumerable:true,configurable:false,get:()=>window.CanvasI18n?.getState().applied?window.CanvasI18n.t(`project.${domain}.${id}`):original});
  }
  const documentInfo=(doc,{localized=true}={})=>{
    const i18n=localized&&window.CanvasI18n?.getState().applied?window.CanvasI18n:null;
    const caption=(key,fallback,args)=>i18n?i18n.t("workflow.view.document."+key,args):fallback;
    const name=String(doc.relativePath||"").split(/[\\/]/u).at(-1);
    const known=documents[name]||({"SOURCE_IDEA.md":["Исходная идея","Материалы, с которых началось внедрение."],"VERIFICATION_PLAN.json":["План проверок","Пункты проверки готового результата."],"advisorHandoff":["Передача Ассистента","Принятый снимок поручения и договорённостей."],"planManifest":["Состав принятого плана","Служебный снимок состава плана."],"techManifest":["Состав принятого техзадания","Служебный снимок технических документов."],"verificationPlan":["Принятый план проверок","Снимок плана проверки результата."],"sourceIdea":["Принятая исходная идея","Исходный материал текущего запуска."],"executionEvidence":["Результаты выполнения","Служебные подтверждения выполненной работы."]}[name]);
    if(known){if(i18n&&doc.scope!=='attachment')return ['title','description'].map(part=>i18n.t('project.document.'+name+'.'+part));return known;}
    const heading=String(doc.content||"").match(/^#\s+(.+)$/mu)?.[1];
    if(/^\d+$/u.test(doc.title||"")){
      if(heading)return [heading,caption("technicalSection","Раздел технического задания.")];
      if(/plan[\\/]+groups/iu.test(doc.relativePath||"")){
        const number=Number(doc.title);
        let purpose=caption("planPart","Часть плана внедрения.");
        try{purpose=JSON.parse(doc.content||"{}").purpose||purpose;}catch(_){}
        return [caption("planGroup","Группа плана "+number,{number}),purpose];
      }
    }
    return [doc.title||caption("document","Документ"),caption("taskDocument","Документ текущей задачи.")];
  };
  const projectSettingsErrors=Object.freeze({
    PROJECT_SETTINGS_REVISION_MISMATCH:"revisionMismatch",
    PROJECT_SETTINGS_REVISION_INVALID:"invalidRevision",
    PROJECT_SETTINGS_OWNER_CHANGED:"ownerChanged"
  });
  function projectSettingsFailure(error){
    const diagnostic=String(error?.message||error||"");
    const detail=diagnostic.replace(/^Error invoking remote method '[^']+': (?:\w+Error: |Error: )?/u,"");
    const tagged=detail.match(/^\[Canvas Project Settings:([A-Z_]+)\] ([\s\S]+)$/u);
    const code=tagged?.[1]||error?.code;
    const key=code&&Object.hasOwn(projectSettingsErrors,code)?'workflow.settings.notice.'+projectSettingsErrors[code]:null;
    return {key,diagnostic,detail:tagged?.[2]||detail};
  }
  function workflowCommandFailure(error){
    const message=String(error?.message||error||"");
    const detail=message.replace(/^Error invoking remote method 'project-center:(?:command|execution-control)': (?:\w+Error: |Error: )?/u,"");
    const tag=detail.match(/^\[Canvas Workflow:PROJECT_WORKFLOW_NOT_READY\] ([\s\S]+)$/u);
    if(!tag)return null;
    return {key:"workflow.view.error.workflowNotReady",diagnostic:tag[1]};
  }
  const settingsNotes=new WeakMap();
  function settingsNotice(node,message,key,{args={},diagnostic=""}={}){
    if(!node)return;
    settingsNotes.get(node)?.();
    settingsNotes.delete(node);
    node.textContent=message;
    if(diagnostic)node.title=diagnostic;
    else node.removeAttribute("title");
    if(key&&window.CanvasI18n)settingsNotes.set(node,CanvasI18n.bind(node,key,{args}));
  }
  function showProjectSettingsFailure(node,error){
    const {key,diagnostic,detail}=projectSettingsFailure(error);
    settingsNotice(node,detail||"Настройки не сохранены.",key||(detail?"workflow.settings.notice.failedDetail":"workflow.settings.notice.failed"),{args:{detail},diagnostic});
  }
  const toolPreferencesErrors=Object.freeze({
    TOOL_PREFERENCES_REVISION_MISMATCH:'changed',TOOL_PREFERENCES_REVISION_INVALID:'invalid',
    PROJECT_CONTEXT_CHANGED:'ownerChanged',PROJECT_CHANGED:'ownerChanged',PROJECT_NOT_SELECTED:'selectProject'
  });
  function showToolPreferencesFailure(node,error){
    const diagnostic=String(error?.message||error||'');
    const reason=diagnostic.replace(/^Error invoking remote method '[^']+': (?:\w+Error: |Error: )?/u,'');
    const tagged=/^\[Canvas Tool Preferences:([A-Z_]+)\] ([\s\S]+)$/u.exec(reason);
    const code=tagged?.[1]||error?.code,detail=tagged?.[2]||reason;
    const key=Object.hasOwn(toolPreferencesErrors,code)
      ?'workflow.settings.toolPreferences.'+toolPreferencesErrors[code]
      :detail?'workflow.settings.notice.failedDetail':'workflow.settings.notice.failed';
    settingsNotice(node,detail||'Настройки не сохранены.',key,{args:{detail},diagnostic});
  }
  const promptInfo=(id,entry={})=>{
    const i18n=window.CanvasI18n;if(i18n?.getState().applied){
      const tr=(key,args)=>i18n.t(key,args);
      if(id.startsWith('project-plan.')){const detail=id.includes('high-guidance')?'detailed':'standard',action=id.includes('coverage-check')?'coverage':id.includes('execution-check')?'execution':'author',prefix=`project.plan.${detail}.${action}`;return {title:tr(prefix+'.title'),group:tr('project.prompt.groupPlanning'),description:tr(prefix+'.description')};}
      if(id.startsWith('project-spec.')){const action=id.includes('set-check')?'set':id.includes('analyze')?'analyze':id.includes('edit')?'edit':id.includes('check')?'check':'prepare',title=tr('project.spec.'+action);return {title,group:tr('project.prompt.groupSpecs'),description:tr('project.spec.description',{action:title})};}
      const role=entry.role||id.split('.')[1],title=roles[role]||entry.title||id,group=['advisor','thinker'].includes(role)?'Discussion':['specAuthor','specAnalyzer','specEditor'].includes(role)?'Specs':['executor','supervisor','mapBuilder'].includes(role)?'Execution':'Checks';return {title,group:tr('project.prompt.group'+group),description:tr('project.prompt.roleDescription',{role:title})};
    }
    if(id.startsWith("project-plan.")){
      const detail=id.includes("high-guidance")?"Подробный план":"Обычный план";
      const action=id.includes("coverage-check")?"Проверка полноты":id.includes("execution-check")?"Проверка исполнимости":"Составление";
      return {title:detail+" · "+action.toLowerCase(),group:"Планирование",description:action+" плана внедрения. Используется при "+(detail==="Подробный план"?"подробной":"обычной")+" детализации нового плана."};
    }
    if(id.startsWith("project-spec.")){const action=id.includes("set-check")?"Проверка набора":id.includes("analyze")?"Анализ пересечений":id.includes("edit")?"Редакция набора":id.includes("check")?"Проверка спецификации":"Подготовка спецификации";return {title:action,group:"Спецификации исполнения",description:action+" между принятым планом и непосредственным внедрением."};}
    const role=entry.role||id.split(".")[1],title=roles[role]||entry.title||id;
    const group=["advisor","thinker"].includes(role)?"Обсуждение и подготовка":["specAuthor","specAnalyzer","specEditor"].includes(role)?"Спецификации исполнения":["executor","supervisor","mapBuilder"].includes(role)?"Внедрение и сопровождение":"Проверки";
    return {title,group,description:"Инструкция для роли «"+title+"». Применяется, когда эта роль участвует в выбранном режиме."};
  };
  const builtinIds=new Set(['security','performance','reliability','ai-agents','code-quality','visual-ui','visual-landing','visual-dashboard']);
  const checkerKey=item=>item?.immutable===true&&item.version===1&&builtinIds.has(item.checkerId)?'checks.builtin.'+item.checkerId:null;
  const defaultCheckDisclaimer="Результат отражает только выполненные методы и охват; он не гарантирует абсолютную безопасность или отсутствие всех дефектов.";
  const hasDefaultCheckDisclaimer=report=>report?.schemaVersion===1&&report.disclaimer===defaultCheckDisclaimer;
  window.ProjectUILabels={roles,label,documentInfo,promptInfo,checkerKey,hasDefaultCheckDisclaimer,projectSettingsFailure,workflowCommandFailure,settingsNotice,showProjectSettingsFailure,showToolPreferencesFailure,valueKey:value=>Object.hasOwn(values,value)?'project.values.'+value:null};
})();
