"use strict";
const crypto=require("node:crypto"),{isDeepStrictEqual:same}=require("node:util");
const {loggingClaims}=require("../project-logging/lifecycle-adapter");
const {normalizeSettings,PRESETS}=require("../project-logging/config"),{physicalPath}=require("../multi-project/model-source-permissions"),{loggingReference}=require("../multi-project/logging-queue-boundary");
const hash=v=>crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex");
const fail=(code,message)=>Object.assign(Error(message),{code});
const fields=new Set(Object.keys(normalizeSettings({})).filter(k=>!["schemaVersion","roleProfiles"].includes(k)));
const uuid=value=>{const h=hash(value).slice(0,32);return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;};
class AdvisorLoggingLaunchAdapter{
 constructor({service,resolveProject}){Object.assign(this,{service,resolveProject});this.supportsMaterials=false;}
 async readStep(draft){await this.resolveProject(draft.projectId);return require('../project-logging/assistant-stage').readStep(this.service,draft.projectId,draft.receipt.operationId);}
 async advanceStep(draft,step,{assertCurrent}){const context=await this.resolveProject(draft.projectId);if(step.action!=='logging-after-review')throw fail('ADVISOR_STEP_UNAVAILABLE','Этот переход логирования не поддерживается.');return this.service.advancePreparedApply({projectId:draft.projectId,operationId:draft.receipt.operationId,projectRoot:context.sourceRoot,expectedRevision:step.nativeRevision},{commandId:step.commandId,fingerprint:hash([draft.id,step.commandId,step.nativeRevision,step.stateHash]),sourceHash:step.stateHash,assertCurrent});}
 async describe(projectId){
  await this.resolveProject(projectId);const p=await this.service.preferencesReadonly(projectId);
  return {toolId:"project-logging",projectId,available:Boolean(this.service.queueAdapter&&this.service.modelAdapter?.run),settingsRevision:hash([p.revision,p.settings]),settingsSnapshot:p.settings,presets:PRESETS,supportedOverrides:[...fields],importantChoices:["scopeKind, reviewBeforeApply, convertExisting — явно перед запуском; models берутся из сохранённых настроек инструмента"],limitations:["Установка логирования использует штатные native анализ, независимую проверку и apply. Принятие в очередь не доказывает установку.","Комплекты материалов не поддержаны этим входом; используйте выбранные пути проекта."]};
 }
 async prepare({projectId,settingsOverride={}}){
  if(Object.keys(settingsOverride).some(k=>!fields.has(k)))throw fail("ADVISOR_LOGGING_SETTINGS_INVALID","Недопустимое поле настройки логирования; модели не меняются подготовкой запуска.");
  const options=await this.describe(projectId),missing=["scopeKind","reviewBeforeApply","convertExisting"].filter(k=>!Object.hasOwn(settingsOverride,k));
  if(Object.hasOwn(settingsOverride,"preset")&&settingsOverride.preset!==options.settingsSnapshot.preset)missing.push(...["level","categories","categoryMode"].filter(k=>!Object.hasOwn(settingsOverride,k)));
  if(missing.length)return {state:"needs-input",missing};
  const snapshot=normalizeSettings({...options.settingsSnapshot,...settingsOverride});
  for(const k of Object.keys(settingsOverride))if(!same(snapshot[k],settingsOverride[k]))throw fail("ADVISOR_LOGGING_SETTINGS_INVALID",`Настройка ${k} не соответствует native формату; значение не заменено умолчанием.`);
  if(snapshot.scopeKind==="selected"&&!snapshot.includePaths.some(p=>p.trim()))throw fail("LOGGING_SCOPE_EMPTY","Выберите непустую область логирования.");
  return {settingsSnapshot:snapshot};
 }
 operationId(draft){return uuid(["logging-operation",draft.id]);}
 creation(draft){return {commandId:draft.id,fingerprint:draft.fingerprint,settingsHash:hash(draft.settingsSnapshot),invocationId:uuid(["logging-initial-cycle",draft.id])};}
 pristine(state){return state.revision===1&&state.status==="ANALYZING"&&state.phase==="inventory"&&!state.inventory&&!state.plan&&!state.pauseRequested&&!state.stopRequested&&!state.accountSwitchPending&&!state.executionStopProofRequired&&!state.generalExecutionControl&&!Object.keys(state.modelTurns||{}).length;}
 async launch(draft,options){return this.reconcile(draft,{...options,create:true});}
 async reconcile(draft,{assertCurrent,create=false}){
  const context=await this.resolveProject(draft.projectId),boundary=this.service.queueAdapter,creation=this.creation(draft),operationId=this.operationId(draft);
  if(!boundary?.receipts||!boundary.coordinator)throw fail("ADVISOR_LOGGING_UNAVAILABLE","Штатная очередь логирования недоступна.");
  assertCurrent();let state=await this.service.operationReadonly(draft.projectId,operationId,{maxBytes:4*1024*1024}),native=await boundary.receipts.readReadonly(draft.projectId,creation.invocationId);
  let job=boundary.queue.snapshot().jobs.find(j=>j.projectId===draft.projectId&&j.ownerType==="project-logging"&&j.nativeRef?.invocationId===creation.invocationId);
  if(!state){
   if(native||job)throw fail("ADVISOR_LOGGING_ACCEPTANCE_UNCONFIRMED","Исходная операция отсутствует при сохранённом приёме; повторного запуска не было.");
   if(!create)return {notAccepted:true,effectAbsent:true};
   await this.service.start({projectId:draft.projectId,projectRoot:context.sourceRoot,settings:draft.settingsSnapshot,brief:draft.goal},{operationId,assistantCreation:creation,assertCurrent});
   state=await this.service.operationReadonly(draft.projectId,operationId,{maxBytes:4*1024*1024});
  }
  assertCurrent();
  if(!state||state.projectId!==draft.projectId||state.operationId!==operationId||physicalPath(state.projectRoot)!==physicalPath(context.sourceRoot)||!same(state.assistantCreation,creation)||!same(state.settings,draft.settingsSnapshot)||state.assistantBrief!==draft.goal)throw fail("ADVISOR_LOGGING_ACCEPTANCE_CONFLICT","Native операция отличается от подготовленного поручения или его области.");
  native=await boundary.receipts.readReadonly(draft.projectId,creation.invocationId);
  if(!native){
   if(job||!this.pristine(state))throw fail("ADVISOR_LOGGING_ACCEPTANCE_UNCONFIRMED","Операция уже менялась или приём утрачен; выполнение не повторено.");
   await this.service.start({projectId:draft.projectId,projectRoot:context.sourceRoot,settings:draft.settingsSnapshot,brief:draft.goal},{operationId,assistantCreation:creation,assertCurrent});
   native=await boundary.receipts.readReadonly(draft.projectId,creation.invocationId);
  }
  assertCurrent();
  if(!native||native.projectId!==draft.projectId||native.operationId!==operationId||native.invocationId!==creation.invocationId||native.kind!=="writer"||native.commandId!==draft.id||native.commandFingerprint!==draft.fingerprint||native.sourceRoot!==physicalPath(context.sourceRoot)||native.loggingRoot!==physicalPath(this.service.paths(draft.projectId).root)||!same(native.claims,loggingClaims(native)))throw fail("ADVISOR_LOGGING_ACCEPTANCE_CONFLICT","Native квитанция не подтверждает именно эту передачу.");
  job=boundary.find(native);
  if(!job){
   if(native.state!=="accepted"||native.effectStopped!==true||native.pauseRequested||native.cancelRequested||!this.pristine(await this.service.operationReadonly(draft.projectId,operationId,{maxBytes:4*1024*1024})))throw fail("ADVISOR_LOGGING_ACCEPTANCE_UNCONFIRMED","Исход очереди требует проверки; работа не перезапущена.");
   await boundary.coordinator.accept(loggingReference(native),{assertCurrent});job=boundary.find(native);
  }
  assertCurrent();if(!job||job.ownerId!==operationId||job.commandId!==draft.id||job.nativeRef.operationId!==operationId)throw fail("ADVISOR_LOGGING_ACCEPTANCE_CONFLICT","Очередь относится к другой native операции.");
  return {accepted:true,toolId:"project-logging",projectId:draft.projectId,ownerType:"project-logging",nativeKind:"logging-operation",ownerId:operationId,operationId,queueJobId:job.jobId,queueState:job.state,executionState:"read-native-status"};
 }
}
module.exports={AdvisorLoggingLaunchAdapter};
