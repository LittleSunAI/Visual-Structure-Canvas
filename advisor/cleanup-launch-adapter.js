"use strict";
const crypto=require("node:crypto"),{isDeepStrictEqual:same}=require("node:util"),{normalizeSettings,SEARCH_PRESETS}=require("../project-cleanup/constants"),{cleanupClaims}=require("../project-cleanup/lifecycle-adapter"),{physicalPath}=require("../multi-project/model-source-permissions");
const hash=v=>crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex"),fail=(code,message)=>Object.assign(Error(message),{code}),fields=new Set(Object.keys(normalizeSettings({})).filter(k=>!["schemaVersion","roleProfiles"].includes(k)));
class AdvisorCleanupLaunchAdapter{
 constructor({service,resolveProject}){Object.assign(this,{service,resolveProject});this.supportsMaterials=false;}
 async readStep(draft){await this.resolveProject(draft.projectId);return require('../project-cleanup/assistant-stage').readStep(this.service,draft.projectId,draft.receipt.sessionId);}
 async advanceStep(draft,step,{assertCurrent}){const context=await this.resolveProject(draft.projectId);if(step.action!=='cleanup-after-review')throw fail('ADVISOR_STEP_UNAVAILABLE','Этот переход очистки не поддерживается.');return this.service.advancePreparedReview({projectId:draft.projectId,sessionId:draft.receipt.sessionId,projectRoot:context.sourceRoot,targetRoot:context.workingRoot||context.sourceRoot,expectedRevision:step.nativeRevision},{commandId:step.commandId,fingerprint:hash([draft.id,step.commandId,step.nativeRevision,step.stateHash]),sourceHash:step.stateHash,assertCurrent});}
 async describe(projectId){
  await this.resolveProject(projectId);const p=await this.service.store.preferencesReadonly(projectId);
  return {toolId:"project-cleanup",projectId,available:Boolean(this.service.queueAdapter&&this.service.modelAdapter?.run),settingsRevision:hash([p.revision,p.settings]),settingsSnapshot:p.settings,searchPresets:SEARCH_PRESETS,supportedOverrides:[...fields],importantChoices:["scopeKind, policy, confirmation, autoContinue — явно; остальные текущие настройки и модели инструмента сохраняются"],limitations:["Очистка выполняется native владельцем через его анализ, рабочую копию и проверки; принятие не означает удаление или завершение.","Отдельный комплект материалов не поддержан: используйте пути проекта и protectedPaths."]};
 }
 async prepare({projectId,settingsOverride={}}){
  if(Object.keys(settingsOverride).some(k=>!fields.has(k)))throw fail("ADVISOR_CLEANUP_SETTINGS_INVALID","Недопустимое поле очистки; модели не меняются подготовкой запуска.");
  const missing=["scopeKind","policy","confirmation","autoContinue"].filter(k=>!Object.hasOwn(settingsOverride,k));if(missing.length)return {state:"needs-input",missing};
  const options=await this.describe(projectId),settingsSnapshot=normalizeSettings({...options.settingsSnapshot,...settingsOverride});
  for(const key of Object.keys(settingsOverride))if(!same(settingsSnapshot[key],settingsOverride[key]))throw fail("ADVISOR_CLEANUP_SETTINGS_INVALID",`Настройка ${key} не соответствует native формату; значение не заменено умолчанием.`);
  if(settingsSnapshot.scopeKind==="selected"&&!settingsSnapshot.includePaths.some(p=>p.trim()))throw fail("CLEANUP_SCOPE_EMPTY","Выберите непустую область очистки.");
  return {settingsSnapshot};
 }
 sessionId(draft){return "cleanup-"+hash(["assistant-session",draft.id]).slice(0,40);}
 operationId(draft){return "cleanup-operation-"+hash(["assistant-operation",draft.id]).slice(0,40);}
 creation(draft){return {commandId:draft.id,fingerprint:draft.fingerprint,settingsHash:hash(draft.settingsSnapshot),operationId:this.operationId(draft)};}
 pristine(state,draft){return Boolean(state&&[0,1].includes(state.revision)&&state.status==="ANALYZING"&&state.phase==="analysis"&&!state.activeOperation&&!state.workspaceGeneration&&!state.pauseRequested&&!state.stopRequested&&!state.accountSwitchPending&&!state.generalExecutionControl&&!state.executionStopProofRequired&&!Object.keys(state.modelTurns||{}).length&&(!state.queueInvocation||state.queueInvocation.operationId===this.operationId(draft)));}
 async launch(draft,options){return this.reconcile(draft,{...options,create:true});}
 async reconcile(draft,{assertCurrent,create=false}){
  const context=await this.resolveProject(draft.projectId),boundary=this.service.queueAdapter,sessionId=this.sessionId(draft),operationId=this.operationId(draft),creation=this.creation(draft),store=this.service.store,sourceRoot=context.sourceRoot,targetRoot=context.workingRoot||sourceRoot;
  if(!boundary?.receipts||!boundary.coordinator)throw fail("ADVISOR_CLEANUP_UNAVAILABLE","Штатная очередь очистки недоступна.");
  assertCurrent();let state=await store.readStateReadonly(draft.projectId,sessionId,{maxBytes:4*1024*1024}),receipt=await boundary.receipts.readReadonly(draft.projectId,operationId),job=boundary.queue.snapshot().jobs.find(j=>j.projectId===draft.projectId&&j.ownerType==="project-cleanup"&&j.nativeRef?.operationId===operationId);
  const start=()=>this.service.createAndStart({projectId:draft.projectId,projectRoot:sourceRoot,targetRoot,title:draft.goal.slice(0,200),settings:draft.settingsSnapshot},{sessionId,operationId,assistantCreation:creation,brief:draft.goal,assertCurrent});
  if(!state){if(receipt||job)throw fail("ADVISOR_CLEANUP_ACCEPTANCE_UNCONFIRMED","Исходная сессия отсутствует при сохранённом приёме; повтор не выполнен.");if(!create)return {notAccepted:true,effectAbsent:true};await start();state=await store.readStateReadonly(draft.projectId,sessionId,{maxBytes:4*1024*1024});}
  const settings=await store.readDocumentReadonly(draft.projectId,sessionId,"settings",{maxBytes:256*1024});assertCurrent();
  if(!state||!same(state.assistantCreation,creation)||state.assistantBrief!==draft.goal||physicalPath(state.projectRoot)!==physicalPath(sourceRoot)||physicalPath(state.targetRoot)!==physicalPath(targetRoot)||!same(settings?.settings,draft.settingsSnapshot))throw fail("ADVISOR_CLEANUP_ACCEPTANCE_CONFLICT","Native сессия отличается от подготовленного поручения, настроек или корней.");
  receipt=await boundary.receipts.readReadonly(draft.projectId,operationId);
  if(!receipt){if(job||!this.pristine(state,draft))throw fail("ADVISOR_CLEANUP_ACCEPTANCE_UNCONFIRMED","Очистка уже менялась или её квитанция утрачена; новый запуск не выполнен.");await start();receipt=await boundary.receipts.readReadonly(draft.projectId,operationId);}
  const paths=store.sessionPaths(draft.projectId,sessionId);assertCurrent();
  if(!receipt||receipt.projectId!==draft.projectId||receipt.sessionId!==sessionId||receipt.operationId!==operationId||receipt.kind!=="cleanup"||receipt.commandId!==draft.id||receipt.commandFingerprint!==draft.fingerprint||receipt.sourceRoot!==physicalPath(sourceRoot)||receipt.targetRoot!==physicalPath(targetRoot)||receipt.artifactRoot!==physicalPath(paths.root)||receipt.workspaceRoot!==physicalPath(paths.workspace)||!same(receipt.claims,cleanupClaims(receipt)))throw fail("ADVISOR_CLEANUP_ACCEPTANCE_CONFLICT","Native квитанция не подтверждает эту передачу очистки.");
  job=boundary.find(receipt);
  if(!job){if(receipt.state!=="accepted"||receipt.effectStopped!==true||receipt.pauseRequested||receipt.cancelRequested||!this.pristine(await store.readStateReadonly(draft.projectId,sessionId,{maxBytes:4*1024*1024}),draft))throw fail("ADVISOR_CLEANUP_ACCEPTANCE_UNCONFIRMED","Исход очереди требует проверки; очистка не перезапущена.");await boundary.coordinator.accept({projectId:draft.projectId,ownerType:"project-cleanup",ownerId:sessionId,commandId:draft.id,nativeRef:{operationId,sessionId}},{assertCurrent});job=boundary.find(receipt);}
  assertCurrent();if(!job||job.ownerId!==sessionId||job.commandId!==draft.id||job.nativeRef.sessionId!==sessionId)throw fail("ADVISOR_CLEANUP_ACCEPTANCE_CONFLICT","Очередь относится к другой сессии очистки.");
  return {accepted:true,toolId:"project-cleanup",projectId:draft.projectId,ownerType:"project-cleanup",nativeKind:"cleanup-session",ownerId:sessionId,sessionId,operationId,queueJobId:job.jobId,queueState:job.state,executionState:"read-native-status"};
 }
}
module.exports={AdvisorCleanupLaunchAdapter};
