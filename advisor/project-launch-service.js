"use strict";

const crypto=require("node:crypto");
const {runSettingsSnapshot,validateRunPolicyOverride}=require("../project-workflow/unified-project-settings");
const {transferCommandIdentity}=require("../project-workflow/project-task-transfer");
const {isDeepStrictEqual}=require("node:util");

const hash=value=>crypto.createHash("sha256").update(String(value),"utf8").digest("hex");
function launchError(code,message){return Object.assign(new Error(message),{code});}

class AdvisorProjectLaunchService{
  constructor({runtime,projectStore,projectCenter,documentStoreFactory,ensureProject,ensureReady=async()=>{},transferMaterials=null}={}){Object.assign(this,{runtime,projectStore,projectCenter,documentStoreFactory,ensureProject,ensureReady,transferMaterials});this.inFlight=new Map();}
  async settings(projectId){
    if(!(await this.runtime.liveProjectRoots()).some(root=>root.projectId===String(projectId)))throw launchError("ADVISOR_PROJECT_NOT_OPEN","Проект не открыт в Canvas.");
    const project=await this.projectStore.readProjectReadonly(String(projectId));if(!project)return {available:false,projectId:String(projectId),reason:"Сначала сохраните исходные настройки Внедрения проекта."};return {available:true,projectId:project.projectId,projectSettingsRevision:project.projectSettingsRevision,workflowProfile:project.workflowProfile||"custom",policy:runSettingsSnapshot(project,"PROJECT"),acceptedInputsForNewWorkItem:{plan:false,verificationPlan:false},availableRoutes:["DIRECT","PROJECT"],questionModes:["ask_user","advisor_answers"]};
  }
  async launch(input={}){
    const workItemId=String(input.workItemId||"");if(this.inFlight.has(workItemId))return this.inFlight.get(workItemId);
    const operation=this._launch(input);this.inFlight.set(workItemId,operation);try{return await operation;}finally{if(this.inFlight.get(workItemId)===operation)this.inFlight.delete(workItemId);}
  }
  async reconcile(workItemId,{assertCurrent}={}){
    const item=(await this.runtime.documents.get("assignments")).entries.find(entry=>entry.id===workItemId),passport=item?.acceptedLaunch||item?.launchPassport;
    if(!passport)return null;
    if(!(await this.runtime.liveProjectRoots()).some(root=>root.projectId===passport.projectId))throw launchError("ADVISOR_PROJECT_NOT_OPEN","Проект больше не открыт в Canvas.");
    const identity=transferCommandIdentity(passport),task=await this.projectStore.readTaskReadonly(passport.projectId,passport.taskId);
    if(!task?.runIds.includes(identity.runId))return null;
    const snapshot=await this.projectStore.readRunSnapshotReadonly(passport.projectId,identity.runId,{eventPage:{offset:0,limit:1}}),run=snapshot.state,event=snapshot.events[0];
    if(!run||run.taskId!==passport.taskId||run.route!==passport.route||!isDeepStrictEqual(run.settingsSnapshot,passport.settingsSnapshot)||event?.type!=="RUN_CREATED"||event.eventId!==identity.eventId||event.payload?.operationId!==identity.operationId||event.payload?.command!=="TRANSFER_TO_WORK")throw launchError("ADVISOR_LAUNCH_CONFLICT","Штатная квитанция не соответствует принятому поручению; повторный запуск запрещён.");
    await assertCurrent?.();
    return {launched:true,reconciled:true,projectId:passport.projectId,taskId:passport.taskId,runId:run.runId,transferRevision:run.transferRevision,route:passport.route,questionMode:passport.questionMode,settingsSnapshot:passport.settingsSnapshot};
  }
  async _launch({workItemId,route,settingsMode="current",settingsOverride=null,questionMode,approved=false,openQuestionsApproved=false,assertCurrent=null,expectedProjectSettingsRevision=null,expectedSettingsSnapshot=null}={}){
    if(approved!==true)throw launchError("ADVISOR_LAUNCH_NOT_APPROVED","Нужно явное поручение пользователя запустить это дело.");
    if(!["DIRECT","PROJECT"].includes(route)||!["current","override"].includes(settingsMode)||!["ask_user","advisor_answers"].includes(questionMode))throw launchError("ADVISOR_LAUNCH_PASSPORT_INVALID","Уточните маршрут, настройки и кто отвечает на будущие вопросы.");
    const override=settingsMode==="override"?validateRunPolicyOverride(settingsOverride||{}):null;
    if(settingsMode==="current"&&settingsOverride&&Object.keys(settingsOverride).length)throw launchError("ADVISOR_LAUNCH_PASSPORT_INVALID","Текущие настройки и явные изменения не должны смешиваться.");
    await this.ensureReady();const {item,project:sourceProject}=await this.runtime.openWorkItem(workItemId),projectId=item.projectId;
    const existing=await this.projectStore.readTask(projectId,`advisor-${hash(item.id).slice(0,32)}`);
    if(existing?.selectedRunId){const passport=item.acceptedLaunch||item.launchPassport;if(!passport||passport.route!==route||passport.questionMode!==questionMode||passport.settingsMode!==settingsMode||!isDeepStrictEqual(passport.settingsOverride,override))throw launchError("ADVISOR_LAUNCH_CONFLICT","Это дело уже запущено с другим паспортом.");const receipt=await this.reconcile(item.id,{assertCurrent});if(!receipt)throw launchError("ADVISOR_LAUNCH_UNCONFIRMED","Штатный журнал не подтвердил эту передачу; повторный запуск запрещён.");await this.runtime.documents.confirmWorkItemLaunch(item.id,receipt,{assertCurrent});this.runtime.publish();return receipt;}
    const project=await this.ensureProject(projectId),intent=await this.runtime.readWorkItemIntent(item.id),clarifications=(item.clarifications||[]).map(value=>value.text);
    const instruction=[intent.exists?intent.text:item.description,clarifications.length?`Актуальные уточнения пользователя (при противоречии с исходным описанием применить эти уточнения):\n${clarifications.map((text,index)=>`${index+1}. ${text}`).join("\n")}`:""].filter(Boolean).join("\n\n");
    const unresolved=intent.exists?String(intent.text.split(/^## Что ещё нужно решить\s*$/mu)[1]||"").trim():"";
    if(unresolved&&!/^нет[.\s]*$/iu.test(unresolved)&&openQuestionsApproved!==true)throw launchError("ADVISOR_OPEN_QUESTIONS","По этому делу остались вопросы. Спросите пользователя один раз: запускать как есть?");
    const policy=runSettingsSnapshot(project,route,override);
    if(expectedProjectSettingsRevision!==null&&(project.projectSettingsRevision!==expectedProjectSettingsRevision||!isDeepStrictEqual(policy,expectedSettingsSnapshot)))throw launchError("ADVISOR_LAUNCH_SETTINGS_CHANGED","Настройки изменились после подготовки поручения; нужна актуальная подготовка.");
    if(route==="PROJECT"&&(policy.planningMode==="reuseAccepted"||policy.verificationPlanMode==="reuseAccepted"))throw launchError("PROJECT_ACCEPTED_INPUT_MISSING","Для этого дела нет принятого плана. Выберите создание плана или работу без него.");
    const taskId=`advisor-${hash(item.id).slice(0,32)}`,now=new Date(this.runtime.clock()).toISOString(),passport={schemaVersion:1,workItemId:item.id,projectId,taskId,commandId:`advisor-launch-${hash(item.id).slice(0,32)}`,route,settingsMode,settingsOverride:override,questionMode,title:item.title,instruction,expectedResult:item.description,intentRevision:intent.revision,projectSettingsRevision:project.projectSettingsRevision,settingsSnapshot:policy,createdAt:now,dialogContextId:`dialog-${crypto.randomUUID()}`};
    passport.materialIds=(await this.runtime.materials.list()).filter(material=>material.links.some(link=>link.workItemId===item.id&&link.purpose==="implementation")).map(material=>material.id);
    await this.runtime.documents.acceptWorkItemLaunch(item.id,passport);
    const accepted=(await this.runtime.documents.get("assignments")).entries.find(value=>value.id===item.id).launchPassport;
    if(accepted.projectId!==projectId||accepted.taskId!==taskId)throw launchError("ADVISOR_LAUNCH_CONFLICT","Адрес дела изменился до передачи.");
    const currentProject=await this.projectStore.readProject(projectId);
    if(currentProject.projectSettingsRevision!==accepted.projectSettingsRevision)throw launchError("ADVISOR_LAUNCH_SETTINGS_CHANGED","Настройки проекта изменились до запуска. Уточните выбор снова.");
    const documents=await this.documentStoreFactory(projectId,currentProject);
    await assertCurrent?.();
    const transfer=()=>this.runtime.materials.transfer({workItemId:item.id,taskId,projectRoot:sourceProject.canonicalRoot,materialIds:accepted.materialIds||[]});
    const materials=accepted.materialIds?.length&&this.transferMaterials?await this.transferMaterials({projectId,sourceRoot:sourceProject.canonicalRoot,commandId:accepted.commandId,assertCurrent},transfer):await transfer();
    let task=existing||await this.projectStore.readTask(projectId,taskId);
    if(!task){
      let draft;try{draft=await documents.readCurrentTaskGeneration({taskId,generation:1});}catch(error){if(error.code!=="RECONCILE_REQUIRED"&&error.code!=="ENOENT")throw error;draft=null;}
      if(!draft)draft=await documents.openEmptyCurrentTaskGeneration({taskId,generation:1,createdAt:accepted.createdAt});
      const body={schemaVersion:"CurrentTask.v1",title:accepted.title,instruction:accepted.instruction,expectedResult:accepted.expectedResult,materials,protect:[]};
      if(draft.body&&JSON.stringify(draft.body)!==JSON.stringify(body))throw launchError("ADVISOR_LAUNCH_CONFLICT","Подготовленная задача отличается от принятого поручения.");
      if(!draft.body)await documents.finalizeCurrentTaskGeneration({taskId,generation:1,body});
      const tasks=await this.projectStore.listTasks(projectId),waitingOrder=tasks.reduce((maximum,value)=>Math.max(maximum,Number(value.waitingOrder)||0),-1)+1;
      const record={schemaVersion:"ProjectTaskRecord.v1",taskId,projectId,title:accepted.title,intent:accepted.expectedResult,currentTaskGeneration:1,currentTaskDraftRef:draft.reference,transferRevision:0,dialogContextId:accepted.dialogContextId,runIds:[],recordStatus:"ACTIVE",waitingOrder,accessMode:"READ_WRITE",createdAt:accepted.createdAt,updatedAt:accepted.createdAt};
      try{task=await this.projectStore.saveTask(record,{expectedTaskGeneration:0});}catch(error){if(error.code!=="PROJECT_STORE_REVISION_CONFLICT")throw error;task=await this.projectStore.readTask(projectId,taskId);if(!task)throw error;}
    }
    if(task.recordStatus!=="ACTIVE")throw launchError("ADVISOR_LAUNCH_TASK_INACTIVE","Штатная задача этого дела сейчас неактивна.");
    const session=await this.projectCenter.openSession(projectId);
    try{
      const beforeCommit=async()=>{await assertCurrent?.();const latest=await this.projectStore.readProjectReadonly(projectId);if(!latest||latest.projectSettingsRevision!==accepted.projectSettingsRevision)throw launchError("ADVISOR_LAUNCH_SETTINGS_CHANGED","Настройки изменились до native приёма поручения.");await assertCurrent?.();};
      await beforeCommit();
      const result=await this.projectCenter.command(session.projectCenterSessionId,{commandId:accepted.commandId,projectCenterSessionId:session.projectCenterSessionId,projectId,projectTaskId:taskId,type:"TRANSFER_TO_WORK",expectedTaskRevision:task.transferRevision,expectedRunRevision:null,payload:{route:accepted.route,title:accepted.title,instruction:accepted.instruction,expectedResult:accepted.expectedResult,materials,protect:[],...(accepted.settingsOverride?{settingsOverride:accepted.settingsOverride}:{})}},{beforeCommit});
      const runId=result.run?.runId;if(!runId)throw launchError("ADVISOR_LAUNCH_UNCONFIRMED","Штатная система не вернула подтверждённый runId.");
      await this.runtime.documents.confirmWorkItemLaunch(item.id,{taskId,runId,transferRevision:result.transferRevision});this.runtime.publish();
      return {launched:true,projectId,taskId,runId,route:accepted.route,questionMode:accepted.questionMode,settingsSnapshot:result.run.settingsSnapshot||accepted.settingsSnapshot};
    }finally{this.projectCenter.closeSession(session.projectCenterSessionId);}
  }
}

module.exports={AdvisorProjectLaunchService};
