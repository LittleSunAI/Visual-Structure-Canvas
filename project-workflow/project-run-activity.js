"use strict";

const FINAL_CHECKS={finalSpec:"SPEC",finalUiQuality:"UI_QUALITY",finalSafety:"SAFETY",finalPerformance:"PERFORMANCE",finalFunctional:"FUNCTIONAL"};
const FINAL_LABELS={SPEC:"Соответствие заданию",UI_QUALITY:"Качество интерфейса",SAFETY:"Безопасность",PERFORMANCE:"Производительность",FUNCTIONAL:"Работоспособность"};
function decoded(value){try{return decodeURIComponent(value);}catch(_){return value;}}

const WORK_TEXTS=Object.freeze({
 'spec.AUTHOR':'Подготовка SPEC{unit}','spec.CHECK':'Проверка SPEC{unit}','spec.ANALYZE':'Анализ пересечений SPEC{unit}','spec.EDIT':'Исправление SPEC{unit}','spec.SET_CHECK':'Проверка набора SPEC{unit}','spec.EXECUTE':'Внедрение{unit}','spec.RESULT_CHECK':'Проверка шага{unit}',
 stepCheck:'Проверка · шаг {step}',stepImplement:'Внедрение · шаг {step}',finalFix:'Проверка и исправление · {check}',finalCheck:'Финальная проверка · {check}',finalFixGroup:'Проверка и исправление · {check} · группа {group}',finalCheckGroup:'Финальная проверка · {check} · группа {group}',
 specCheck:'Проверка SPEC · {unit}',specPrepare:'Подготовка SPEC · {unit}',programItem:'Проверка по программе · пункт {item}',userFix:'Исправление по замечанию пользователя · пункт {item}',programCheck:'Проверка программы проверок',programPrepare:'Подготовка программы проверок',program:'Проверка по программе',mapCheck:'Проверка карты плана',mapPrepare:'Подготовка карты плана',groupCheck:'Проверка группы плана · {group}',groupPrepare:'Подготовка группы плана · {group}',planWhole:'Проверка всего плана',planCheck:'Проверка плана',planPrepare:'Подготовка плана',techCheck:'Проверка техзадания',techPrepare:'Подготовка техзадания',sourceCheck:'Проверка исходных материалов',sourcePrepare:'Подготовка исходных материалов',whole:'Внедрение целиком'
});
function workPresentation(run,item){
 const target=String(item.targetRef||''),spec=item.specificationContext;
 const result=(template,params={})=>({schemaVersion:'WorkflowWorkPresentation.v1',template,params});
 if(spec&&Object.hasOwn(WORK_TEXTS,'spec.'+spec.purpose))return result('spec.'+spec.purpose,{unit:spec.unitId&&spec.unitId!=='whole'?' · '+spec.unitId:''});
 const step=target.match(/#step=([^#]+)/u)?.[1];if(step)return result(item.role==='stepVerifier'?'stepCheck':'stepImplement',{step:decoded(step)});
 const final=FINAL_CHECKS[item.role];if(final){const group=target.match(/:group=([^:]+):/u)?.[1];return result((item.kind==='FIX'?'finalFix':'finalCheck')+(group?'Group':''),{check:final,...(group?{group:decoded(group)}:{})});}
 const specUnit=target.match(/#spec=([^#]+)/u)?.[1];if(specUnit)return result(item.role==='documentChecker'?'specCheck':'specPrepare',{unit:decoded(specUnit)});
 const check=target.match(/#check=(\d+)/u)?.[1];if(check)return result('programItem',{item:check});
 if(/#user-check=\d+$/u.test(target))return result('userFix',{item:target.match(/\d+$/u)[0]});
 if(/#verification-plan$/u.test(target))return result(item.role==='documentChecker'?'programCheck':'programPrepare');
 if(run.stage==='VERIFICATION_PLAN_CHECKS')return result('program');
 if(/#plan-map$/u.test(target))return result(item.role==='documentChecker'?'mapCheck':'mapPrepare');
 const group=target.match(/#plan-group=([^#]+)/u)?.[1];if(group)return result(item.role==='documentChecker'?'groupCheck':'groupPrepare',{group:decoded(group)});
 if(/#plan-whole$/u.test(target))return result('planWhole');
 if(run.stage==='PLAN')return result(item.role==='documentChecker'?'planCheck':'planPrepare');
 if(run.stage==='TECH')return result(item.role==='documentChecker'?'techCheck':'techPrepare');
 if(run.stage==='SOURCE_IDEA_CHECK')return result(item.role==='documentChecker'?'sourceCheck':'sourcePrepare');
 if(item.role==='executor')return result('whole');return null;
}
function workDescription(run,item){const presentation=workPresentation(run,item);if(!presentation)return null;const params={...presentation.params};if(params.check)params.check=FINAL_LABELS[params.check];return WORK_TEXTS[presentation.template].replace(/\{(\w+)\}/g,(_,key)=>String(params[key]));}

function projectRunActivity(run,events=[]){
  const all=Object.values(run.workItems||{});
  const active=new Set(run.activeWorkItemIds||[]);
  const startedAttempts=new Map();
  for(const event of events)if(event.type==="DISPATCH_STARTED"&&event.workItemId&&Number.isInteger(event.payload?.attemptNo))startedAttempts.set(event.workItemId,event.payload.attemptNo);
  let current=all.filter(item=>active.has(item.workItemId)&&!["DONE","CANCELLED"].includes(item.state));
  if(!current.length)current=all.filter(item=>["RUNNING","CHECKING"].includes(item.state));
  if(!current.length)current=all.filter(item=>item.state==="WAITING"&&item.waitReason!=="CAPACITY");
  if(!current.length)current=all.filter(item=>["QUEUED","REVISING","WAITING"].includes(item.state)&&(item.dependsOn||[]).every(id=>run.workItems[id]?.state==="DONE")).slice(0,2);
  const describe=item=>{
    const final=FINAL_CHECKS[item.role],check=final?run.finalChecks?.[final]:null;
    return {workItemId:item.workItemId,role:item.role,state:item.state,waitReason:item.waitReason||null,title:workDescription(run,item),presentation:workPresentation(run,item),attemptNo:Math.max(item.attemptNo||0,startedAttempts.get(item.workItemId)||0),updatedAt:item.updatedAt,check:final||null,sweep:check&&(check.workItemId===item.workItemId||check.itemResults?.some(row=>row.workItemId===item.workItemId))?check.sweep:null};
  };
  const last=all.filter(item=>item.attemptNo>0||startedAttempts.has(item.workItemId)).sort((left,right)=>String(right.updatedAt||"").localeCompare(String(left.updatedAt||"")))[0];
  return {items:current.map(describe),last:last?describe(last):null,activeCount:active.size};
}

module.exports={projectRunActivity,workPresentation,workDescription,WORK_TEXTS};
