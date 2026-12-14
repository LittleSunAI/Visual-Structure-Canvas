"use strict";

function transitionSignal(change){
  if(change?.projectMapState?.status==="NEEDS_ATTENTION")return {kind:"attention",body:"Карта проекта требует внимания",episode:change.projectMapState.operationId};
  const state=change?.state,event=change?.event;
  if(!state||!event)return null;
  if(change?.taskRecord&&change.taskRecord.recordStatus!=="ACTIVE"||state.controlIntent||state.pauseRequested||state.interruptRequested)return null;
  const taskName=change?.taskRecord?.title||"Проектная задача";
  if(state.pendingQuestion&&event.type==="RUN_WAITING"&&event.payload?.waitReason==="USER")return {kind:"user-decision",body:"Проект ожидает вашего решения"};
  if(state.userAcceptance?.activeAcceptanceId&&event.type==="USER_ACCEPTANCE_OPENED")return {kind:"user-acceptance",body:`«${taskName}»: результат ожидает вашей проверки`,episode:state.userAcceptance.activeAcceptanceId};
  if(state.status==="COMPLETED"&&event.type==="RUN_COMPLETED")return {kind:"completion",body:`«${taskName}»: задача завершена`};
  if(event.type==="RUN_WAITING"&&event.payload?.waitReason==="BASELINE")return {kind:"resource-conflict",body:`«${taskName}»: ожидается освобождение общего ресурса`};
  const critical=Object.values(state.issues||{}).find(issue=>issue.status==="OPEN"&&(issue.severity==="critical"||issue.causeLevel==="critical"));
  if(critical&&["WORK_DONE","RUN_WAITING"].includes(event.type))return {kind:"critical-finding",body:`«${taskName}»: найдено критическое замечание`,episode:critical.issueId||critical.id};
  if(state.status==="NEEDS_ATTENTION"&&state.activeIncident?.status==="OPEN"&&event.at&&state.activeIncident.createdAt===event.at){
    const reasons={DISPATCH_FAILED:"не удалось запустить ход",PLANNER_FAILED:"не удалось подготовить следующий шаг",PREPARATION_FAILED:"не найдена сохранённая инструкция запуска",FINAL_CHECK_SWEEP_LIMIT:"исчерпаны проходы проверки",RESULT_REPLAY_FAILED:"не удалось применить сохранённый результат",UNKNOWN_MUTATING_EFFECT:"не удалось подтвердить результат изменения файлов"};
    return {kind:"recovery-exhausted",body:`«${taskName}»: ${reasons[state.activeIncident.kind]||"ошибка выполнения"}. Откройте задачу.`,episode:state.activeIncident.incidentId};
  }
  if(event.type==="RUN_WAITING"&&event.payload?.waitReason==="BLOCKED")return {kind:"attention",body:`«${taskName}»: требуется решение`};
  return null;
}

class ProjectNotificationService{
  constructor({isAppActive=()=>true,showNotification=()=>null,openProject=()=>{}}={}){this.isAppActive=isAppActive;this.showNotification=showNotification;this.openProject=openProject;this.pending=new Set();this.delivered=new Set();}
  async handle(change){
    const signal=transitionSignal(change),projectId=change?.state?.projectId||change?.projectId,taskId=change?.state?.taskId||change?.taskId||null,revision=change?.state?.stateRevision||change?.projectMapState?.operationId||change?.at;
    if(!signal||!projectId||this.isAppActive())return false;
    const episode=`${projectId}\0${taskId||"project"}\0${signal.kind}\0${signal.episode||revision}`;
    if(this.pending.has(episode)||this.delivered.has(episode))return false;
    this.pending.add(episode);
    try{
      const notification=this.showNotification({title:"Visual Structure Canvas",body:signal.body,tag:`project:${projectId}:${taskId||"project"}`});
      notification?.on?.("click",()=>this.openProject({projectId,taskId,signal:signal.kind}));
      notification?.show?.();this.delivered.add(episode);return true;
    }catch(_){return false;}
    finally{this.pending.delete(episode);}
  }
}

module.exports={ProjectNotificationService,transitionSignal};
