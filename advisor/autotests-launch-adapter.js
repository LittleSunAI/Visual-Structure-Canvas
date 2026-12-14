"use strict";
const crypto=require("node:crypto");
const {isDeepStrictEqual}=require("node:util");
const {defaultSettings}=require("../project-autotests/store"),{captureSelection}=require("../project-autotests/service");
const hash=value=>crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
class AdvisorAutotestsLaunchAdapter{
 constructor({service,resolveProject}){Object.assign(this,{service,resolveProject});this.supportsMaterials=false;}
 async describe(projectId){
  await this.resolveProject(projectId);const settings=await this.service.store.settingsReadonly(projectId)||defaultSettings(),catalog=await this.service.store.catalogReadonly(projectId);
  return {available:Boolean(this.service.queueAdapter),projectId,toolId:"project-autotests",settingsRevision:hash(settings),settingsSnapshot:settings,importantChoices:["selection: явный выбор по native captureSelection; {} означает все допустимые тесты с текущими исключениями"],supportedOverrides:{selection:{paths:"native catalog paths/IDs",kind:["unit","integration","ui","smoke","real"],quick:"boolean",failed:"boolean",excludeSlow:"boolean",excludeUi:"boolean",excludeReal:"boolean"}},catalog:catalog?{fileCount:catalog.files?.length||0,samplePaths:(catalog.files||[]).slice(0,12).map(f=>f.relativePath),coverage:(catalog.files||[]).length<=12?"complete":"sample"}:{available:false,reason:"Набор будет обновлён штатным исполнителем после приёма."}};
 }
 async prepare({projectId,settingsOverride}){
  if(!settingsOverride||!Object.hasOwn(settingsOverride,"selection"))return {state:"needs-input",missing:["selection"]};
  if(Object.keys(settingsOverride).some(key=>key!=="selection"))throw Object.assign(Error("Для Автотестов передаётся только selection; модели и общие настройки сохраняются."),{code:"ADVISOR_AUTOTEST_SETTINGS_INVALID"});
  const options=await this.describe(projectId),selection=captureSelection(settingsOverride.selection);return {settingsSnapshot:{settings:options.settingsSnapshot,selection:{excludeUi:options.settingsSnapshot.excludeUi,excludeReal:options.settingsSnapshot.excludeReal,...selection}}};
 }
 context(project){return {projectId:String(project.projectId),sourceRoot:project.sourceRoot,codeRoot:project.workingRoot||project.sourceRoot,canvasStoreRoot:project.canvasStoreRoot,contextEpoch:project.contextEpoch};}
 receipt(draft,run){return {accepted:true,projectId:draft.projectId,toolId:"project-autotests",ownerType:"project-autotests",nativeKind:"autotest-run",ownerId:run.runId,runId:run.runId,attemptId:run.queueAttemptId,state:"queued",executionState:"read-native-status"};}
 async launch(draft,{assertCurrent}){const context=this.context(await this.resolveProject(draft.projectId));assertCurrent();const run=await this.service.enqueueRun(context,{commandId:draft.id,selection:draft.settingsSnapshot.selection},{assertCurrent,settingsSnapshot:draft.settingsSnapshot.settings});return this.receipt(draft,run);}
 async reconcile(draft,{assertCurrent}={}){
  const context=this.context(await this.resolveProject(draft.projectId));let afterId=null;
  do{const page=await this.service.store.runsReadonly(draft.projectId,{afterId,limit:30});for(const row of page.records){
   const run=await this.service.store.runReadonly(draft.projectId,row.runId);if(run?.queueCommandId!==draft.id)continue;
   if(!isDeepStrictEqual(run.selection,draft.settingsSnapshot.selection)||!isDeepStrictEqual(run.settingsSnapshot,draft.settingsSnapshot.settings))throw Object.assign(Error("Сохранённый запуск Автотестов отличается от подготовленного задания."),{code:"ADVISOR_AUTOTEST_ACCEPTANCE_CONFLICT"});
   const admission=await this.service.queueAdapter?.readAcceptanceReadonly?.(context,run);assertCurrent?.();
   if(admission?.accepted===true)return {...this.receipt(draft,run),queueJobId:admission.jobId,queueState:admission.state};
   if(admission?.available===true&&run.status==="QUEUED"&&run.selectionPending===true&&run.queueAttemptId===run.runId){
    // Repair only the missing durable admission of this exact native run.
    // enqueueRun reuses queueCommandId and never invokes a test body here.
    const accepted=await this.service.enqueueRun(context,{commandId:draft.id,selection:draft.settingsSnapshot.selection},{assertCurrent,settingsSnapshot:draft.settingsSnapshot.settings});
    return {...this.receipt(draft,accepted),admissionRestored:true};
   }
   if(!["QUEUED","RUNNING"].includes(run.status))return {...this.receipt(draft,run),nativeStatus:run.status,queueState:"read-native-status"};
   return null;
  }afterId=page.nextCursor;}while(afterId);return null;
 }
}
module.exports={AdvisorAutotestsLaunchAdapter};
