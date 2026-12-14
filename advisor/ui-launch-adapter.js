"use strict";
const crypto=require("node:crypto"),path=require("node:path");
const {UiDesignTaskStore,defaults,mergeSettings}=require("../ui-design/task-store");
const hash=value=>crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex"),fail=(code,message)=>Object.assign(Error(message),{code});
class AdvisorUiLaunchAdapter{
 constructor({service,resolveProject,materials,requests=null}){Object.assign(this,{service,resolveProject,materials,requests});this.conditionRoles=["analyst","layout","designer","reviewer"];}
 async describe(projectId){
  await this.resolveProject(projectId);const settingsSnapshot=defaults();
  return {available:true,toolId:"ui-design",projectId,settingsRevision:hash(settingsSnapshot),settingsSnapshot,importantChoices:["generation: создавать реальные картинки GPT Image (true/false)","origin: new или existing","choiceOwner: user или advisor; при явной политике используется она"],supportedOverrides:{generation:"boolean, required",origin:["new","existing"],choiceOwner:["user","advisor"]},note:"Модели ролей не заменяются моделью Ассистента. Применение макетов — отдельное действие, этот вход запускает обсуждение UI. Просьба главному ждать после ответа Советчика не требует внутреннего UI gate; он нужен для явного ограничения самого инструмента перед определённой фазой."};
 }
 async prepare({settingsOverride={},policy}){
  if(Object.keys(settingsOverride).some(key=>!["generation","origin","choiceOwner"].includes(key)))throw fail("ADVISOR_UI_SETTINGS_INVALID","Этот вход принимает только generation, origin и choiceOwner; остальные настройки остаются штатными.");
  const values={...settingsOverride};if(values.choiceOwner===undefined&&policy.sources.answerOwner)values.choiceOwner=policy.effective.answerOwner==="assistant"?"advisor":"user";
  const missing=[];if(typeof values.generation!=="boolean")missing.push("generation");if(!["new","existing"].includes(values.origin))missing.push("origin");if(!["user","advisor"].includes(values.choiceOwner))missing.push("choiceOwner");
  return missing.length?{state:"needs-input",missing}:{settingsSnapshot:mergeSettings(defaults(),values)};
 }
 taskId(commandId){return "design-"+crypto.createHash("sha256").update(commandId).digest("hex").slice(0,40);}
 async readQuestions(receipt){
  const context=await this.resolveProject(receipt.projectId),store=new UiDesignTaskStore({root:path.join(context.canvasStoreRoot,"ui-design"),projectId:receipt.projectId}),task=await store.readReadonly(receipt.taskId);
  if(task.recoveryWarning)throw fail("ADVISOR_QUESTION_SOURCE_UNAVAILABLE","UI-вопросы доступны только из основной native записи.");
  return task.questions.filter(q=>q.status==="open"&&(q.needsUser||task.settings.choiceOwner!=="advisor")).map(q=>({question:q,revision:hash(q),owner:{projectId:receipt.projectId,taskId:receipt.taskId}}));
 }
 async answerQuestion(question,text,{actor}={}){
  const context=await this.resolveProject(question.nativeOwner.projectId);actor?.assertCurrent?.();
  const receipt=await this.service.answer(context,question.nativeOwner.taskId,question.questionId,text,{expectedQuestionRevision:question.questionRevision,assertCurrent:actor?.assertCurrent});
  return {answered:true,source:"ui-design",questionId:question.questionId,native:receipt};
 }
 async inspectCondition(condition){
  if(!condition.taskId)return {pendingBinding:true};
  const context=await this.resolveProject(condition.projectId),store=new UiDesignTaskStore({root:path.join(context.canvasStoreRoot,"ui-design"),projectId:condition.projectId}),state=await store.readReadonly(condition.taskId);
  if(state.recoveryWarning)throw fail("ADVISOR_REQUEST_SOURCE_UNAVAILABLE","Резервная копия UI не подтверждает условие.");
  return {result:require("../ui-design/assistant-gates").result(state,condition.role),gates:state.assistantGates||[]};
 }
 async readResultImages(reference,{assertCurrent}){
  const context=await this.resolveProject(reference.projectId),store=new UiDesignTaskStore({root:path.join(context.canvasStoreRoot,"ui-design"),projectId:reference.projectId}),state=await store.readReadonly(reference.taskId);
  assertCurrent();if(state.recoveryWarning)throw fail("ADVISOR_RESULT_UNAVAILABLE","Резервная копия задачи не подтверждает версию результата.");
  const result=require("../ui-design/assistant-gates").result(state,reference.role);
  if(!result||result.version!==reference.version||result.jobId!==reference.jobId)throw fail("ADVISOR_RESULT_UNAVAILABLE","Версия результата UI изменилась; прочитайте новое событие.");
  const refs=[...new Set(result.resultRefs)],images=[];let omitted=0,totalBytes=0;
  if(refs.length>100)throw fail("ADVISOR_RESULT_UNAVAILABLE","Слишком много ссылок в результате UI.");
  for(const ref of refs){
   const matches=state.materials.filter(m=>m.id===ref||m.relativePath===ref);
   if(matches.length!==1||!/[.](png|jpe?g|webp)$/iu.test(matches[0].relativePath)){omitted++;continue;}
   if(images.some(image=>image.materialId===matches[0].id))continue;
   if(images.length>=12||totalBytes>=24*1024*1024){omitted++;continue;}
   const image=await store.readMaterialReadonly(reference.taskId,matches[0].id,{snapshot:state,maxBytes:Math.min(8*1024*1024,24*1024*1024-totalBytes)});assertCurrent();
   if(image.kind!=="image"||image.coverage.complete!==true)throw fail("ADVISOR_RESULT_UNAVAILABLE","Изображение не подтверждено основным хранилищем UI.");
   totalBytes+=image.bytes;images.push({materialId:matches[0].id,title:matches[0].title||"Макет UI",mime:image.mime,dataUrl:image.dataUrl,sha256:image.sha256,bytes:image.bytes,byteVersion:image.version,acceptedVersionKnown:image.acceptedVersionKnown});
  }
  const latest=await store.readReadonly(reference.taskId);assertCurrent();
  if(require("../ui-design/assistant-gates").result(latest,reference.role)?.version!==reference.version)throw fail("ADVISOR_RESULT_UNAVAILABLE","Результат изменился во время чтения изображений.");
  return {images,coverage:{complete:omitted===0,omitted,source:"native-ui-result-owned-materials"},summary:result.summary};
 }
 async installWait(request,{assertCurrent}){
  const condition=request.condition;if(!condition.taskId)return {pendingBinding:true};
  const context=await this.resolveProject(condition.projectId),{store}=this.service.owner(context);let receipt;
  await store.mutate(condition.taskId,state=>{
   if(state.implementation&&!["completed","error","stopped","historical"].includes(state.implementation.status))throw fail("ADVISOR_REQUEST_TOO_LATE","UI уже передан во Внедрение; ожидание перед применением нельзя установить задним числом.");
   state.assistantGates||=[];let gate=state.assistantGates.find(g=>g.id===request.id);if(gate){if(gate.requestRevision!==request.requestRevision)throw fail("STALE_REVISION","Native ожидание уже изменилось.");receipt={installed:true,gateId:gate.id,gateRevision:gate.requestRevision,status:gate.status};return;}
   gate={id:request.id,requestRevision:request.requestRevision,role:condition.role,status:"armed",waitForUser:true,lastVersion:null};state.assistantGates.push(gate);
   const result=require("../ui-design/assistant-gates").result(state,condition.role);if(result){gate.status="reached";gate.lastVersion=result.version;gate.jobId=result.jobId;}
   receipt={installed:true,gateId:gate.id,gateRevision:gate.requestRevision,status:gate.status};
  },{assertCurrent});this.service.emit("changed",{projectId:condition.projectId,taskId:condition.taskId});return receipt;
 }
 async releaseWait(request,{assertCurrent}){
  const condition=request.condition,context=await this.resolveProject(condition.projectId),{store,runtime}=this.service.owner(context);
  await store.mutate(condition.taskId,state=>{const gate=(state.assistantGates||[]).find(g=>g.id===request.id);if(!gate||gate.requestRevision!==(request.gateReceipt?.gateRevision??request.requestRevision))throw fail("STALE_REVISION","Native ожидание не найдено или изменилось.");gate.status=request.repeat==="changes"&&request.state!=="cancelled"?"armed":"released";},{assertCurrent});
  assertCurrent();await runtime.recover(condition.taskId,{resourceAvailable:true});this.service.emit("changed",{projectId:condition.projectId,taskId:condition.taskId});return {released:true};
 }
 async reconcile(draft){
  const context=await this.resolveProject(draft.projectId),store=new UiDesignTaskStore({root:path.join(context.canvasStoreRoot,"ui-design"),projectId:draft.projectId});let task;
  try{task=await store.readReadonly(this.taskId(draft.id));}catch(error){if(error.code==="ENOENT")return null;throw error;}
  if(task.recoveryWarning||task.assistantCreation?.commandId!==draft.id)return null;
  const job=task.jobs.find(job=>job.eventId===draft.id&&job.text===draft.goal);return job?this.receipt(draft,task,job):task.jobs.length===0?{notAccepted:true,effectAbsent:true}:null;
 }
 receipt(draft,task,job){return {accepted:true,projectId:draft.projectId,toolId:"ui-design",ownerType:"ui-design",nativeKind:"ui-task",ownerId:task.taskId,taskId:task.taskId,jobId:job.id,state:"queued",executionState:"read-native-status"};}
 async launch(draft,{assertCurrent}){
  const context=await this.resolveProject(draft.projectId);assertCurrent();const {store,runtime}=this.service.owner(context);
  const task=await store.create({title:draft.title,settings:draft.settingsSnapshot},{commandId:draft.id,assertCurrent});
  await this.requests?.bindDraft(draft.id,{projectId:draft.projectId,taskId:task.taskId},{assertCurrent});
  const materialIds=[];for(const id of draft.materialIds){const material=await this.materials.get(id);assertCurrent();const copied=await store.importMaterial(task.taskId,{sourcePath:material.sourcePath,title:material.name,resultId:"assistant-"+hash([draft.id,id,material.hash]).slice(0,40),assertCurrent});materialIds.push(copied.result.id);}
  assertCurrent();const queued=await runtime.enqueue(task.taskId,"advisor",draft.goal,{materialIds,eventId:draft.id,source:"user",assertCurrent});
  if(!queued.result?.id)throw fail("ADVISOR_UI_ACCEPTANCE_UNCONFIRMED","UI не подтвердил приём поручения.");
  this.service.emit("changed",{projectId:draft.projectId,taskId:task.taskId});return this.receipt(draft,task,queued.result);
 }
}
module.exports={AdvisorUiLaunchAdapter};


