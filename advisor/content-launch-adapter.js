"use strict";
const crypto=require("node:crypto"),{isDeepStrictEqual:same}=require("node:util"),{ROLES}=require("../project-content/roles"),{fingerprint,operationIdFor}=require("../project-content/contracts"),{physicalPath}=require("../multi-project/model-source-permissions");
const hash=value=>crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex"),fail=(code,message)=>Object.assign(Error(message),{code});
class AdvisorContentLaunchAdapter{
 constructor({runtime,resolveProject,selectedProfile}){Object.assign(this,{runtime,resolveProject,selectedProfile});this.supportsMaterials=false;}
 async describe(projectId){
  await this.resolveProject(projectId);const profile=await this.selectedProfile(projectId),settings={analysisTypes:[],fixMode:"collect",roleProfiles:Object.fromEntries(ROLES.map(role=>[role,{modelId:profile.modelId,reasoningEffort:profile.reasoningEffort}]))};
  return {toolId:"project-content",projectId,available:Boolean(this.runtime.modelBoundary&&profile.modelId&&profile.reasoningEffort),settingsRevision:hash([settings,profile.promptRevision]),settingsSnapshot:{settings,requirements:{},promptRevision:profile.promptRevision},supportedOverrides:["analysisTypes","fixMode","requirements"],importantChoices:["analysisTypes: непустой выбор text/image/audio/video; fixMode: immediate или collect — явно"],limitations:["Этот вход создаёт отдельную native задачу и передаёт поручение её Советчику. Это не применение материалов и не завершённое Наполнение.","Модели ролей и выбранная revision инструкций фиксируются штатным владельцем; overrides моделей не принимаются.","Внешний комплект материалов не поддержан этим входом; импорт и выбор ресурсов остаются у native задачи."]};
 }
 async prepare({projectId,settingsOverride={}}){
  if(Object.keys(settingsOverride).some(k=>!["analysisTypes","fixMode","requirements"].includes(k)))throw fail("ADVISOR_CONTENT_SETTINGS_INVALID","Этот вход принимает только типы анализа, fixMode и требования; модели сохраняются.");
  const missing=["analysisTypes","fixMode"].filter(k=>!Object.hasOwn(settingsOverride,k));if(missing.length)return {state:"needs-input",missing};
  const types=settingsOverride.analysisTypes;
  if(!Array.isArray(types)||!types.length||types.length>4||new Set(types).size!==types.length||types.some(t=>!["text","image","audio","video"].includes(t))||!["immediate","collect"].includes(settingsOverride.fixMode))throw fail("ADVISOR_CONTENT_SETTINGS_INVALID","Выберите непустые уникальные типы анализа и native fixMode.");
  const requirements=settingsOverride.requirements??{};if(!requirements||typeof requirements!=="object"||Array.isArray(requirements))throw fail("ADVISOR_CONTENT_SETTINGS_INVALID","Требования должны быть native объектом содержания, не анкетой другого инструмента.");fingerprint(requirements);
  const options=await this.describe(projectId);return {settingsSnapshot:{settings:{...options.settingsSnapshot.settings,analysisTypes:[...types],fixMode:settingsOverride.fixMode},requirements:structuredClone(requirements),promptRevision:options.settingsSnapshot.promptRevision}};
 }
 taskId(draft){return "ct-assistant-"+hash(draft.id).slice(0,40);}
 commandId(draft){return "assistant-discuss-"+hash(draft.id).slice(0,40);}
 creation(draft){return {commandId:draft.id,fingerprint:draft.fingerprint,settingsHash:hash(draft.settingsSnapshot),promptRevision:draft.settingsSnapshot.promptRevision};}
 command(draft){return {taskId:this.taskId(draft),commandId:this.commandId(draft),type:"discuss",payload:{role:"advisor",text:draft.goal},expectedTaskRevision:1};}
 scope(context,commandId,request,draft,channel){return {channel,runtime:context,args:[request],envelope:{projectId:draft.projectId,accountGeneration:draft.accountGeneration,commandId,target:{ownerType:"project-content",ownerId:commandId,taskId:this.taskId(draft)},payload:{args:[request]}}};}
 async primary(projectId,kind,id){const presence=await this.runtime.service.store.presenceReadonly(projectId);if(presence.storeAbsent)return null;return this.runtime.service.store.readReadonly(projectId,kind,id,{maxBytes:4*1024*1024});}
 async launch(draft,options){return this.reconcile(draft,{...options,create:true});}
 async reconcile(draft,{assertCurrent,create=false}){
  const context=await this.resolveProject(draft.projectId),store=this.runtime.service.store,taskId=this.taskId(draft),command=this.command(draft),operationId=operationIdFor(draft.projectId,taskId,command.commandId),creation=this.creation(draft);
  assertCurrent();let task=await this.primary(draft.projectId,"tasks",taskId),operation=await this.primary(draft.projectId,"operations",operationId),input=await this.primary(draft.projectId,"inputs",operationId),job=this.runtime.adapter.coordinator.queue.snapshot().jobs.find(j=>j.projectId===draft.projectId&&j.ownerType==="project-content"&&j.ownerId===operationId);
  if(!task){
   if(operation||input||job)throw fail("ADVISOR_CONTENT_ACCEPTANCE_UNCONFIRMED","Исходная задача отсутствует при сохранённой операции; повторного запуска не было.");
   if(!create)return {notAccepted:true,effectAbsent:true};
   const request={type:"create-task",taskId,commandId:"assistant-create-"+hash(draft.id).slice(0,40),title:draft.goal.slice(0,200),settings:draft.settingsSnapshot.settings,requirements:draft.settingsSnapshot.requirements};
   await this.runtime.replaySave(this.scope(context,request.commandId,request,draft,"project-content:save"),{assertCurrent,assistantCreation:creation});task=await this.primary(draft.projectId,"tasks",taskId);
  }
  assertCurrent();if(!task||!same(task.assistantCreation,creation))throw fail("ADVISOR_CONTENT_ACCEPTANCE_CONFLICT","Native задача не подтверждает эту подготовку.");
  operation=await this.primary(draft.projectId,"operations",operationId);input=await this.primary(draft.projectId,"inputs",operationId);
  if(!operation){
   if(job||task.revision!==1||task.currentOperationRef||!same(task.settings,draft.settingsSnapshot.settings)||!same(task.requirements,draft.settingsSnapshot.requirements))throw fail("ADVISOR_CONTENT_ACCEPTANCE_UNCONFIRMED","Native черновик уже менялся; новую задачу или разговор не создавали.");
   const scope=this.scope(context,command.commandId,command,draft,"project-content:command");
   await this.runtime.executeCommand({...scope,invoke:()=>this.runtime.adapter.accept(draft.projectId,taskId,command,{assertCurrent})});
   operation=await this.primary(draft.projectId,"operations",operationId);input=await this.primary(draft.projectId,"inputs",operationId);
  }
  assertCurrent();
  const binding=input?.request?.binding,assignment=input?.roleAssignments?.advisor;
  if(!operation||operation.projectId!==draft.projectId||operation.taskId!==taskId||operation.commandId!==command.commandId||operation.type!=="discuss"||!input||operation.inputHash!==fingerprint(input)||!same(input.taskSnapshot.assistantCreation,creation)||!same(input.taskSnapshot.settings,draft.settingsSnapshot.settings)||!same(input.taskSnapshot.requirements,draft.settingsSnapshot.requirements)||!same(input.request.payload,command.payload)||binding?.sourceRoot!==physicalPath(context.sourceRoot)||binding?.canvasRoot!==physicalPath(context.canvasStoreRoot)||assignment?.modelId!==draft.settingsSnapshot.settings.roleProfiles.advisor.modelId||assignment?.reasoningEffort!==draft.settingsSnapshot.settings.roleProfiles.advisor.reasoningEffort)throw fail("ADVISOR_CONTENT_ACCEPTANCE_CONFLICT","Native операция или её неизменяемый вход отличаются от подготовленного поручения.");
  const pin=assignment?.promptRef&&await this.primary(draft.projectId,"prompt-pins",assignment.promptRef.id);if(!pin||pin.selectedRevision!==draft.settingsSnapshot.promptRevision||fingerprint(pin)!==assignment.promptRef.hash)throw fail("ADVISOR_CONTENT_ACCEPTANCE_CONFLICT","Native инструкция не подтверждает сохранённый выбор роли.");
  job=this.runtime.adapter.coordinator.queue.snapshot().jobs.find(j=>j.projectId===draft.projectId&&j.ownerType==="project-content"&&j.ownerId===operationId);
  if(!job){
   if(operation.status!=="created"||operation.pauseRequested||operation.controlRequest||operation.executionStarted)throw fail("ADVISOR_CONTENT_ACCEPTANCE_UNCONFIRMED","Исход очереди требует сверки; разговор не перезапущен.");
   await this.runtime.adapter.coordinator.accept({projectId:draft.projectId,ownerType:"project-content",ownerId:operationId,commandId:command.commandId,nativeRef:{taskId,operationId}},{assertCurrent});job=this.runtime.adapter.coordinator.queue.snapshot().jobs.find(j=>j.projectId===draft.projectId&&j.ownerType==="project-content"&&j.ownerId===operationId);
  }
  assertCurrent();if(!job||job.commandId!==command.commandId||job.nativeRef.taskId!==taskId||job.nativeRef.operationId!==operationId)throw fail("ADVISOR_CONTENT_ACCEPTANCE_CONFLICT","Очередь относится к другой native операции.");
  return {accepted:true,toolId:"project-content",projectId:draft.projectId,ownerType:"project-content",nativeKind:"content-task",ownerId:taskId,operationId,taskId,queueJobId:job.jobId,queueState:job.state,executionState:"read-native-status"};
 }
}
module.exports={AdvisorContentLaunchAdapter};
