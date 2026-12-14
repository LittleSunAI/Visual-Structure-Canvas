"use strict";
const crypto=require("node:crypto");
const fail=(code,message)=>Object.assign(Error(message),{code});
class AdvisorConditionalRequests{
 constructor(runtime){this.runtime=runtime;this.timer=null;this.ticking=null;this.nativeDirty=true;this.nextReconcile=0;this.reconcileNotBefore=0;}
 async list(address={}){
  const document=await this.runtime.documents.get("notes");
  return document.entries.filter(e=>e.kind==="assistant-request"&&!e.archivedAt&&this.runtime.operatingPolicy.matches(e.scope,address));
 }
 actions(request){
  const actions=[];
  if(!["cancelled","satisfied"].includes(request.state))actions.push("cancel");
  if(request.trigger?.kind==="owner"&&request.condition?.taskId&&request.waitForUser&&!request.releasedAt&&this.runtime.canvasBridge.launchAdapters[request.condition.toolId]?.releaseWait)actions.push("release_wait");
  return actions;
 }
 async change(args,actor,bridge){
  const input=await bridge.resolve(args.sourceInputRef,"human-input",actor);await bridge.requireCurrentHumanSource(input,actor);
  const old=args.requestRef?await bridge.resolve(args.requestRef,"request",actor):null;let subject,at=null;
  if(args.action==="upsert"&&args.trigger.kind==="owner")return this.ownerChange(args,actor,bridge,input,old);
  if(args.action==="release_wait")return this.releaseOwnerWait(args,actor,bridge,input,old);
  if(args.action==="upsert"){
   subject=await bridge.resolve(args.subjectRef,"subject",actor);
   if(args.trigger.kind==="time"){
    if(args.waitForUser||!["once","interval"].includes(args.repeat))throw fail("ADVISOR_REQUEST_UNSUPPORTED","Время поддерживает разовое или периодическое уведомление без удержания инструмента.");
    if(!/(Z|[+-]\d{2}:\d{2})$/u.test(args.trigger.at)||!Number.isFinite(Date.parse(args.trigger.at)))throw fail("ADVISOR_REQUEST_TIME","Укажите точный срок с часовым поясом.");
    try{new Intl.DateTimeFormat("ru-RU",{timeZone:args.trigger.timeZone}).format();}catch{throw fail("ADVISOR_REQUEST_TIMEZONE","Неизвестный часовой пояс.");}
    at=new Date(args.trigger.at).toISOString();
   }else{
    // Owner waits are activated only by an adapter that holds the actual native
    // transition. A note or a notification must never masquerade as that hold.
    throw fail("ADVISOR_REQUEST_GATE_UNAVAILABLE","У этого условия ещё нет проверенного native удержания. Автоматическое ожидание не установлено.");
   }
   if(args.repeat==="interval"&&(!Number.isSafeInteger(args.intervalSeconds)||args.intervalSeconds<1))throw fail("ADVISOR_REQUEST_INTERVAL","Нужен положительный интервал.");
   if(args.repeat!=="interval"&&args.intervalSeconds!==undefined)throw fail("ADVISOR_REQUEST_INTERVAL","Интервал допустим только для повторения interval.");
  }
  if(args.action==="release_wait")throw fail("ADVISOR_REQUEST_GATE_UNAVAILABLE","Освобождение ожидания требует его native владельца; уведомление не снимает паузу.");
  const commandId=crypto.createHash("sha256").update(actor.requestId+JSON.stringify(args)).digest("hex"),id=old?.value.id||`request:${commandId.slice(0,40)}`;let saved;
  const check=()=>bridge.assertFrame(input.frame,actor);await check();
  await this.runtime.documents.store("notes").update(null,document=>{
   const existing=document.entries.find(e=>e.id===id&&e.kind==="assistant-request");if(existing?.lastCommandId===commandId){saved=existing;return document;}
   if(old&&(!existing||existing.requestRevision!==old.value.revision))throw fail("STALE_REVISION","Просьба уже изменена; прочитайте её заново.");
   if(existing&&["cancelled","satisfied"].includes(existing.state))throw fail("ADVISOR_REQUEST_CLOSED","Завершённая просьба не возобновляется; создайте новую.");
   if(args.action==="cancel"){existing.state="cancelled";existing.requestRevision++;existing.lastCommandId=commandId;saved=existing;return document;}
   saved={id,kind:"assistant-request",scope:subject.value.scope,state:"active",requestRevision:(existing?.requestRevision||0)+1,trigger:args.trigger,delivery:args.delivery,repeat:args.repeat,intervalSeconds:args.intervalSeconds||null,text:args.text||"Напоминание пользователя",waitForUser:false,gateRef:null,nextDueAt:at,source:{kind:"human",inputId:input.value.id},accountGeneration:this.runtime.accountGeneration(),lastCommandId:commandId,createdAt:existing?.createdAt||new Date(this.runtime.clock()).toISOString()};
   if(existing)Object.assign(existing,saved);else document.entries.push(saved);return document;
  },{assertCurrent:bridge.commitGuard(input.frame,actor)});
  this.runtime.publish();const time=saved.nextDueAt?new Intl.DateTimeFormat("ru-RU",{timeZone:saved.trigger.timeZone,dateStyle:"short",timeStyle:"medium"}).format(new Date(saved.nextDueAt)):null;
  return {saved:true,requestRef:bridge.issue("request",{id:saved.id,revision:saved.requestRevision},input.frame),state:saved.state,nextDueAt:saved.nextDueAt,scheduledLocal:time,timeZone:saved.trigger.timeZone,...(saved.trigger.kind==="owner"?{nativeWaitChanged:false,waitReleased:Boolean(saved.releasedAt),allowedActions:this.actions(saved),explanation:"Отменено уведомление. Native ожидание не менялось; для снятия существующего ожидания по решению человека используй release_wait."}:{waitInstalled:false})};
 }
 async ownerChange(args,actor,bridge,input,old){
  const subject=await bridge.resolve(args.subjectRef,"subject",actor),condition=await bridge.resolve(args.trigger.conditionRef,"condition",actor),adapter=bridge.launchAdapters[condition.value.toolId];
  if(subject.value.scope.projectId&&subject.value.scope.projectId!==condition.value.projectId||subject.value.scope.kind==="work-item")throw fail("ADVISOR_REQUEST_SCOPE","Условие относится к другому поручению; прочитайте контекст нужного проекта.");
  if(!adapter?.inspectCondition||args.waitForUser&&!adapter.installWait)throw fail("ADVISOR_REQUEST_GATE_UNAVAILABLE","У владельца нет подтверждённого условия или native ожидания.");
  if(!["once","changes"].includes(args.repeat)||args.intervalSeconds!==undefined)throw fail("ADVISOR_REQUEST_INTERVAL","Условие владельца поддерживает once или changes без интервала.");
  if(old)throw fail("ADVISOR_REQUEST_REPLACE_REQUIRED","Условие владельца заменяется новой просьбой после отмены прежней; установленное ожидание снимается отдельно.");
  if(args.waitForUser)await bridge.confirmProjectAction?.(actor,{action:"Установить ожидание решения пользователя",projectId:condition.value.projectId,targetId:condition.value.taskId||condition.value.draftId,details:args.text},{frame:condition.frame});
  const id=`request:${crypto.createHash("sha256").update(actor.requestId+JSON.stringify(args)).digest("hex").slice(0,40)}`,guard=bridge.commitGuard(condition.frame,actor);let saved;
  await bridge.assertFrame(input.frame,actor);await this.runtime.documents.store("notes").update(null,doc=>{
   saved=doc.entries.find(e=>e.id===id);if(saved)return doc;
   saved={id,kind:"assistant-request",requestRevision:1,state:condition.value.taskId?(args.waitForUser?"installing":"active"):"pending-binding",scope:subject.value.scope,trigger:{kind:"owner"},condition:condition.value,delivery:args.delivery,repeat:args.repeat,text:args.text||"Покажите результат инструмента",waitForUser:args.waitForUser,accountGeneration:this.runtime.accountGeneration(),source:{kind:"human",inputId:input.value.id},lastObservedVersion:null,createdAt:new Date(this.runtime.clock()).toISOString()};doc.entries.push(saved);return doc;
  },{assertCurrent:guard});
  if(saved.state==="installing")saved=await this.installOwnerWait(saved,guard);
  this.runtime.publish();return {saved:true,requestRef:bridge.issue("request",{id,revision:saved.requestRevision},condition.frame),state:saved.state,waitInstalled:saved.waitForUser&&saved.state==="active",pendingBinding:saved.state==="pending-binding"};
 }
 async installOwnerWait(request,assertCurrent){
  const guard=()=>{assertCurrent?.();const current=this.runtime.documents.store("notes").value?.entries.find(e=>e.id===request.id);if(!current||current.requestRevision!==request.requestRevision||current.state!=="installing")throw fail("ADVISOR_REQUEST_STALE","Просьба об ожидании изменилась до native записи.");};
  const adapter=this.runtime.canvasBridge.launchAdapters[request.condition.toolId];let receipt;
  try{if(!adapter?.installWait)throw fail("ADVISOR_REQUEST_GATE_UNAVAILABLE","У владельца недоступна установка native ожидания.");receipt=await adapter.installWait(request,{assertCurrent:guard});if(receipt?.installed!==true)throw fail("ADVISOR_REQUEST_GATE_UNAVAILABLE","Владелец не подтвердил native ожидание.");}
  catch(error){let failed;const permanent=["ADVISOR_REQUEST_TOO_LATE","ADVISOR_REQUEST_GATE_UNAVAILABLE","STALE_REVISION"].includes(error.code);await this.runtime.documents.store("notes").update(null,doc=>{const current=doc.entries.find(e=>e.id===request.id);if(current?.requestRevision===request.requestRevision&&current.state==="installing"){current.installAttempts=(current.installAttempts||0)+1;current.installError={code:error.code||"ADVISOR_REQUEST_INSTALL_UNKNOWN",message:error.message};current.installRetryAt=permanent?null:this.runtime.clock()+Math.min(60000,1000*2**Math.min(current.installAttempts,6));if(permanent){current.state="install-failed";failed=current;}}return doc;});if(failed)await this.publishInstallFailure(failed);throw error;}
  let saved;
  await this.runtime.documents.store("notes").update(null,doc=>{const current=doc.entries.find(e=>e.id===request.id);if(current?.requestRevision===request.requestRevision&&current.state==="installing"){current.state="active";current.gateReceipt=receipt;}saved=current;return doc;});return saved;
 }
 async publishInstallFailure(request){
  const sourceId=`condition-install:${request.id}:${request.requestRevision}`;
  const result=await this.runtime.activityQueue.insert({sourceId,source:request.condition.toolId,type:"reminder",priority:"high",projectId:request.condition.projectId,taskId:request.condition.taskId,requestId:request.id,requestRevision:request.requestRevision,text:`Не удалось установить ожидание: ${request.text}. ${request.installError.message} Инструмент не подтверждает удержание. Не сообщай, что он остановлен; проверь native статус и объясни пользователю причину.`});
  await this.runtime.documents.store("notes").update(null,doc=>{const current=doc.entries.find(e=>e.id===request.id);if(current?.state==="install-failed"&&current.requestRevision===request.requestRevision)current.failureOccurrenceRef=sourceId;return doc;});this.runtime.publish();return result.inserted?1:0;
 }
 async bindDraft(draftId,target,{assertCurrent}){
  const requests=(await this.runtime.documents.get("notes")).entries.filter(e=>e.kind==="assistant-request"&&["pending-binding","installing","active","install-failed"].includes(e.state)&&e.condition?.draftId===draftId&&e.accountGeneration===this.runtime.accountGeneration());
  if(requests.some(r=>r.state==="install-failed"))throw fail("ADVISOR_REQUEST_INSTALL_FAILED","Ожидание не установлено; прежнюю просьбу нужно явно отменить или заменить до приёма работы.");
  for(const request of requests){if(request.condition.projectId!==target.projectId)throw fail("ADVISOR_REQUEST_SCOPE","Native привязка относится к другому проекту.");let saved;
   await this.runtime.documents.store("notes").update(null,doc=>{const current=doc.entries.find(e=>e.id===request.id);if(!["pending-binding","installing","active"].includes(current.state))return doc;if(current.condition.taskId&&current.condition.taskId!==target.taskId)throw fail("ADVISOR_REQUEST_SCOPE","Условие уже связано с другой native задачей.");current.condition={...current.condition,taskId:target.taskId};current.state=current.waitForUser?"installing":"active";saved=current;return doc;},{assertCurrent});
   if(saved?.state==="installing")await this.installOwnerWait(saved,assertCurrent);
  }
 }
 async releaseOwnerWait(args,actor,bridge,input,ref){
  if(!ref)throw fail("ADVISOR_REQUEST_STALE","Прочитайте адрес ожидания.");const request=(await this.runtime.documents.get("notes")).entries.find(e=>e.id===ref.value.id);
  if(!request||request.requestRevision!==ref.value.revision||request.trigger.kind!=="owner"||!request.condition.taskId||!request.waitForUser)throw fail("ADVISOR_REQUEST_GATE_UNAVAILABLE","У просьбы нет установленного native ожидания.");
  const adapter=bridge.launchAdapters[request.condition.toolId],guard=bridge.commitGuard(input.frame,actor);if(!adapter?.releaseWait)throw fail("ADVISOR_REQUEST_GATE_UNAVAILABLE","Владелец не поддерживает освобождение.");
  await bridge.confirmProjectAction?.(actor,{action:"Снять ожидание решения пользователя",projectId:request.condition.projectId,targetId:request.condition.taskId,details:request.text},{frame:input.frame});
  await adapter.releaseWait(request,{assertCurrent:guard});
  await this.runtime.documents.store("notes").update(null,doc=>{const current=doc.entries.find(e=>e.id===request.id);if(current.requestRevision!==request.requestRevision)throw fail("STALE_REVISION","Просьба изменилась.");current.state=current.state==="cancelled"?"cancelled":current.repeat==="changes"?"active":"satisfied";current.releasedAt=new Date(this.runtime.clock()).toISOString();return doc;},{assertCurrent:guard});this.runtime.publish();return {released:true,requestId:request.id};
 }
 async tick(){
  if(this.ticking)return this.ticking;
  this.ticking=this._tick().finally(()=>{this.ticking=null;});return this.ticking;
 }
 async _tick(){
  const now=this.runtime.clock(),generation=this.runtime.accountGeneration(),document=await this.runtime.documents.get("notes"),open=new Set((await this.runtime.liveProjectRoots()).map(p=>p.projectId));let inserted=0;
   if(now>=this.reconcileNotBefore&&(this.nativeDirty||now>=this.nextReconcile)){
    this.nativeDirty=false;this.reconcileNotBefore=now+1000;
    try{await this.runtime.reconcileNativeAttention();this.nextReconcile=now+(open.size?60000:3600000);}
    catch(error){
     this.nativeDirty=true;
     // This pass only reads native attention. A changed project/account scope
     // invalidates its snapshot; discard it and let the next ordinary tick read
     // the current scope. Do not turn navigation into a persistent chat error.
     if(error.code==='ADVISOR_REFERENCE_STALE')return {inserted:0,refreshRequired:true};
     this.reconcileNotBefore=now+60000;throw error;
    }
   }
  for(const request of document.entries.filter(e=>e.kind==="assistant-request"&&e.state==="install-failed"&&!e.failureOccurrenceRef&&!e.archivedAt&&e.accountGeneration===generation&&open.has(e.condition.projectId)).slice(0,10))inserted+=await this.publishInstallFailure(request);
  for(const request of document.entries.filter(e=>e.kind==="assistant-request"&&e.state==="active"&&!e.archivedAt&&e.accountGeneration===generation&&(!e.scope.projectId||open.has(e.scope.projectId))&&Date.parse(e.nextDueAt)<=now).slice(0,10)){
   const due=request.nextDueAt,sourceId=`timer:${request.id}:${request.requestRevision}:${due}`;
   const result=await this.runtime.activityQueue.insert({sourceId,source:"assistant-time",type:"reminder",priority:"high",projectId:request.scope.projectId,workItemId:request.scope.workItemId,requestId:request.id,requestRevision:request.requestRevision,text:request.text});if(result.inserted)inserted++;
   // Only advance after durable inbox acceptance. A crash before this write
   // repeats the same source ID; a missed interval is coalesced, never replayed.
   await this.runtime.documents.store("notes").update(null,current=>{const entry=current.entries.find(e=>e.id===request.id);if(!entry||entry.requestRevision!==request.requestRevision||entry.state!=="active"||entry.nextDueAt!==due)return current;entry.lastOccurrenceRef=sourceId;if(entry.repeat==="once"){entry.state="reached";entry.nextDueAt=null;}else{const period=entry.intervalSeconds*1000;entry.nextDueAt=new Date(Date.parse(due)+(Math.floor((now-Date.parse(due))/period)+1)*period).toISOString();}return current;});
  }
  const ownerRequests=document.entries.filter(e=>e.kind==="assistant-request"&&e.trigger?.kind==="owner"&&["active","installing"].includes(e.state)&&e.condition?.taskId&&!e.archivedAt&&e.accountGeneration===generation&&open.has(e.condition.projectId));
  const offset=this.ownerOffset||0,batch=[...ownerRequests.slice(offset),...ownerRequests.slice(0,offset)].slice(0,10);this.ownerOffset=ownerRequests.length?(offset+batch.length)%ownerRequests.length:0;
  for(let request of batch){
   const frame=await this.runtime.canvasBridge.frame(),guard=this.runtime.canvasBridge.commitGuard(frame);if(request.state==="installing"){if(request.installRetryAt>now)continue;try{request=await this.installOwnerWait(request,guard);}catch(error){this.runtime.lastError={code:error.code||"ADVISOR_REQUEST_INSTALL_UNKNOWN",message:error.message};continue;}}
   const adapter=this.runtime.canvasBridge.launchAdapters[request.condition.toolId];if(!adapter?.inspectCondition)continue;const observed=await adapter.inspectCondition(request.condition);guard();const result=observed.result;if(!result||result.version===request.lastObservedVersion)continue;
   if(request.waitForUser&&!observed.gates?.some(g=>g.id===request.id&&g.requestRevision===request.requestRevision&&g.status==="reached"))throw fail("ADVISOR_REQUEST_GATE_UNCONFIRMED","Результат готов, но native ожидание не подтверждено.");
   const sourceId=`condition:${request.id}:${request.requestRevision}:${result.version}`,accepted=await this.runtime.activityQueue.insert({sourceId,source:request.condition.toolId,type:"reminder",priority:"high",projectId:request.condition.projectId,taskId:request.condition.taskId,requestId:request.id,requestRevision:request.requestRevision,text:`${request.text}\nРезультат роли ${request.condition.role}: ${result.summary}\nЗадание: ${request.condition.taskId}; job: ${result.jobId}. ${request.waitForUser?"Native ожидание установлено; ACK показа его не снимает.":"Показ не останавливает инструмент."}`});if(accepted.inserted)inserted++;
   await this.runtime.documents.store("notes").update(null,doc=>{const current=doc.entries.find(e=>e.id===request.id);if(current?.requestRevision===request.requestRevision&&current.state==="active"){current.lastObservedVersion=result.version;current.lastOccurrenceRef=sourceId;current.resultRef={jobId:result.jobId,version:result.version};if(current.repeat==="once")current.state=current.waitForUser?"waiting-user":"reached";}return doc;});
  }
  if(inserted)this.runtime.publish();return {inserted};
 }
 // The native summary calls an assistant-owned gate "waiting-user". Its
 // typed condition already delivers the result; do not manufacture a second
 // formal question for the same gate. Unreadable or orphaned gates stay visible.
 async coversNativeAttention(record){
  if(record.ownerType!=="ui-design"||record.assistantWait!==true||record.status!=="waiting-user")return false;
  const requests=(await this.runtime.documents.get("notes")).entries.filter(r=>r.kind==="assistant-request"&&!r.archivedAt&&r.waitForUser===true&&["active","installing","waiting-user"].includes(r.state)&&r.accountGeneration===this.runtime.accountGeneration()&&r.condition?.toolId==="ui-design"&&r.condition.projectId===record.projectId&&r.condition.taskId===(record.taskId||record.ownerId));
  const adapter=this.runtime.canvasBridge.launchAdapters["ui-design"];if(!requests.length||!adapter?.inspectCondition)return false;
  for(const request of requests){try{const observed=await adapter.inspectCondition(request.condition);if(observed.result&&observed.gates?.some(g=>g.id===request.id&&g.requestRevision===request.requestRevision&&g.status==="reached"&&g.waitForUser===true))return true;}catch{/* Keep the generic native attention when the exact condition cannot be confirmed. */}}
  return false;
 }
 async handled(event){
  if(!event.requestId)return;
  await this.runtime.documents.store("notes").update(null,document=>{const entry=document.entries.find(e=>e.id===event.requestId&&e.kind==="assistant-request");if(entry&&entry.requestRevision===event.requestRevision&&!entry.waitForUser&&entry.state==="reached"&&entry.lastOccurrenceRef===event.sourceId)entry.state="satisfied";return document;});
 }
 async eventCurrent(event){if(!event.requestId)return true;const entry=(await this.runtime.documents.get("notes")).entries.find(e=>e.id===event.requestId);return Boolean(entry&&entry.kind==="assistant-request"&&entry.requestRevision===event.requestRevision&&!entry.archivedAt&&["active","reached","waiting-user","install-failed"].includes(entry.state)&&entry.accountGeneration===this.runtime.accountGeneration());}
 start(){if(this.timer)return;this.timer=setInterval(()=>{void this.tick().catch(error=>{this.runtime.lastError={code:error.code||"ADVISOR_TIME_FAILED",message:error.message};});},1000);this.timer.unref?.();}
 stop(){clearInterval(this.timer);this.timer=null;}
}
module.exports={AdvisorConditionalRequests};

