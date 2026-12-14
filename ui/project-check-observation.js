"use strict";
((root,factory)=>{if(typeof module==="object"&&module.exports)module.exports=factory(root);else root.ProjectCheckObservation=factory(root);})(typeof window!=="undefined"?window:globalThis,root=>{
  const roles={"check-advisor-preparation":"Ассистент · подготовка","check-advisor-findings-review":"Ассистент · согласование",checker:"Проверяющий","finding-grouping":"Группировка находок","fix-analysis":"Анализ исправлений","fix-planning":"План исправлений","fix-execution":"Исполнитель","step-check":"Контроль шага","quick-check":"Быстрый проход","scope-analysis":"Анализ охвата","semantic-analysis":"Смысловые части","visual-check":"Визуальная проверка"};
  function tr(key,fallback,args={}){return root.CanvasI18n?.getState().applied?root.CanvasI18n.t('checks.observation.'+key,args):fallback.replace(/\{(\w+)\}/g,(_,name)=>String(args[name]??''));}
  for(const [id,title]of Object.entries(roles))Object.defineProperty(roles,id,{enumerable:true,get:()=>tr('role.'+id,title)});
  function category(session={}){
    if((session.result?.status||session.result)==="attention"&&["complete","attention"].includes(session.phase))return "attention";
    if(session.phase==="paused")return "paused";
    if(["complete","stopped"].includes(session.phase))return "finished";
    if(["attention","recovery-required"].includes(session.phase)||session.error)return "attention";
    if(session.pendingRun||session.pendingKind)return "working";
    return "waiting";
  }
  function currentWork(session={}){
    const work=session.currentWork;
    if(work?.state==="running")return [work.branchTitle,work.checkerTitle||work.checkerId,work.criterionTitle||work.criterionId].filter(Boolean).join(" · ");
    const active=session.campaign?.activeStep,step=(session.implementationPlan?.steps||[]).find(item=>item.stepId===active?.stepId);
    if(step)return tr(step.checkRetryOnly?'work.retry':'work.fix',step.checkRetryOnly?'Повтор проверки · {title}':'Исправление · {title}',{title:step.title});
    if(["paused","stopped"].includes(session.phase)&&session.suspendedPhase)return tr('work.stopped','Остановлено на этапе: {phase}',{phase:session.suspendedPhase});
    return null;
  }
  function counts(sessions){const result={all:sessions.length,working:0,waiting:0,paused:0,attention:0,finished:0};for(const session of sessions)result[category(session)]++;return result;}
  function conversationState(state){const names={working:'В работе',completed:'Завершён',paused:'Пауза',stopped:'Остановлен',attention:'Требует внимания','recovery-required':'Требует восстановления'};return tr('state.'+(Object.hasOwn(names,state)?state:'unknown'),names[state]||'Состояние не указано');}
  function semanticProgress(session,branch){
    if(session.mode!=="structured"){const names={pending:'Ожидает',running:'В работе',complete:'Завершена',attention:'Требует внимания','waiting-permission':'Ожидает разрешения'},state=tr('branch.'+(Object.hasOwn(names,branch.state)?branch.state:'unknown'),names[branch.state]||'Состояние неизвестно');return tr('branch.passes','{state} · {count}/{total} проходов',{state,count:Number(branch.completedPasses)||0,total:Number(session.semanticBranches?.passesPerBranch)||1});}
    if(session.pendingRun&&["auditing","reauditing"].includes(session.phase))return tr('branch.'+session.phase,session.phase==="reauditing"?'Перепроверяется':'Проверяется');
    const criteria=(session.criteria||[]).filter(c=>c.semanticBranchId===branch.branchId&&!new Set(["excluded","not-applicable"]).has(c.state));
    if(!criteria.length)return tr('branch.noResults','Нет результатов критериев');
    const finished=criteria.filter(c=>new Set(["passed-no-findings","produced-finding"]).has(c.state)).length;
    const state=criteria.some(c=>["blocked","unverified"].includes(c.state))?tr('branch.attention','Требует внимания'):criteria.some(c=>c.state==="produced-finding")?tr('branch.findings','Есть находки'):finished===criteria.length?tr('branch.checked','Проверена'):tr('branch.pending','Ожидает');
    return tr('branch.criteria','{state} · {count}/{total} критериев',{state,count:finished,total:criteria.length});
  }
  return {roles,category,currentWork,counts,conversationState,semanticProgress};
});
