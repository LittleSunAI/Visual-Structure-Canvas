"use strict";
const crypto=require("node:crypto");
const {validateRunPolicyOverride,runSettingsSnapshot}=require("../project-workflow/unified-project-settings");
const fail=(code,message)=>Object.assign(Error(message),{code});
const hash=value=>crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
class AdvisorWorkPreparation{
 constructor(runtime){this.runtime=runtime;this.launching=new Map();}
 policySubjects(draft,bridge,frame){
  return {subjectRef:bridge.issue('subject',{scope:{kind:'work-item',projectId:draft.projectId,workItemId:draft.workItemId||draft.id}},frame),projectQueuePolicy:{subjectRef:bridge.issue('subject',{scope:{kind:'project',projectId:draft.projectId}},frame),instruction:'Только если человек поручил позже управлять очередью ЭТОГО проекта, сейчас сохрани отдельно inTool=automatic по этому subjectRef с указанным им сроком. Разрешение дела не охватывает очередь проекта; событие позже не сможет сохранить согласие человека. Без такого поручения эту область не используй.'}};
 }
 async inheritedMaterials(origin,bridge){
  if(origin.parent?.toolId!=='idea-architect')return [];
  const adapter=bridge.launchAdapters['idea-architect'];if(!adapter?.readHandoff)throw fail('ADVISOR_NATIVE_MATERIALS_UNSUPPORTED','Чтение документа исходной идеи недоступно.');
  const source=await adapter.readHandoff(origin.parent,{assertCurrent:origin.assertCurrent}),manifest=await this.runtime.manifestStore.get();origin.assertCurrent();
  const item=await this.runtime.materials.importTextSnapshot({...source,projectId:origin.parent.projectId,conversationEpoch:manifest.conversationEpoch,assertCurrent:origin.assertCurrent});return [item.id];
 }
 preparationId(actor,origin,toolId){
  // Multiple tool calls while handling one event refer to the same next step.
  // A different body conflicts below; a new human input remains a new request.
  const identity=origin.fields.continuationOf&&actor.inputId?['continuation',this.runtime.accountGeneration(),actor.inputId,origin.fields.continuationOf,toolId]:actor.requestId;
  return `draft:${hash(identity).slice(0,40)}`;
 }
 async describe(projectId){
  const launcher=this.runtime.projectLauncher;if(!launcher)throw fail("ADVISOR_LAUNCH_UNAVAILABLE","Штатное Внедрение ещё не готово.");
  await this.runtime.analysis.project(projectId);
  const project=await launcher.projectStore.readProjectReadonly(projectId);
  if(!project)return {available:false,reason:"Сначала сохраните исходные настройки Внедрения этого проекта.",toolId:"project-workflow",projectId};
  return {available:true,toolId:"project-workflow",projectId,projectSettingsRevision:project.projectSettingsRevision,settingsSnapshot:runSettingsSnapshot(project,"PROJECT"),importantChoices:["settingsOverride.route: DIRECT или PROJECT","settingsOverride.questionMode: ask_user или advisor_answers при отсутствии применимой политики"],supportedRoutes:["DIRECT","PROJECT"],settingsLayout:{container:"settingsOverride",route:["DIRECT","PROJECT"],questionMode:["ask_user","advisor_answers"]},settingsOverride:"route и questionMode передаются ВНУТРИ settingsOverride, не на верхнем уровне prepare_canvas_work. Остальные разовые настройки — штатные поля validateRunPolicyOverride; модели ролей остаются сохранёнными пользователем."};
 }
 async prepare(args,actor,bridge){
  let mutationStarted=false;try{
  const operation=await bridge.resolve(args.operationRef,"operation",actor),origin=await require('./preparation-origin').resolveOrigin(this.runtime,args,actor,bridge,operation),source=origin.source,originGuard=origin.assertCurrent,frameGuard=bridge.commitGuard(operation.frame,actor),assertCurrent=()=>{frameGuard();originGuard();};
  origin.assertCurrent=assertCurrent;
  if(operation.value.toolId!=="project-workflow"){mutationStarted=true;return await this.prepareNative(args,actor,bridge,operation,source,origin);}
  const projectId=operation.value.projectId,current=await this.describe(projectId);if(!current.available)return {state:"needs-input",reason:current.reason};
  if(current.projectSettingsRevision!==operation.value.options.projectSettingsRevision)throw fail("STALE_REVISION","Настройки Внедрения изменились; прочитайте их заново.");
  const {route,questionMode,...overrides}=args.settingsOverride||{},policy=await this.runtime.operatingPolicy.read({projectId});
  if(!["DIRECT","PROJECT"].includes(route))return {state:"needs-input",missing:["route"],settingsLocation:"settingsOverride",message:"Передайте settingsOverride.route: PROJECT с подготовкой либо DIRECT для прямой работы. route не является верхним полем команды."};
  const answerMode=questionMode||(policy.sources.answerOwner?policy.effective.answerOwner==="assistant"?"advisor_answers":"ask_user":null);
  if(!["ask_user","advisor_answers"].includes(answerMode))return {state:"needs-input",missing:["questionMode"],settingsLocation:"settingsOverride",message:"Кто отвечает: вы (settingsOverride.questionMode=ask_user) или Ассистент (advisor_answers)? questionMode не является верхним полем команды."};
  const override=Object.keys(overrides).length?validateRunPolicyOverride(overrides):null,project=await this.runtime.projectLauncher.projectStore.readProjectReadonly(projectId),snapshot=runSettingsSnapshot(project,route,override);
  const materialIds=await this.inheritedMaterials(origin,bridge);for(const ref of args.materialRefs||[]){const material=await bridge.resolve(ref,"material",actor);if(material.value.projectId&&material.value.projectId!==projectId)throw fail("ADVISOR_MATERIAL_PROJECT","Материал принадлежит другому проекту.");materialIds.push(material.value.id);}
  const id=this.preparationId(actor,origin,'project-workflow'),fingerprint=hash({projectId,goal:args.goal,route,answerMode,override,materialIds,revision:current.projectSettingsRevision,...(origin.fields.continuationOf?{continuationOf:origin.fields.continuationOf}:{})});let saved;
  await bridge.assertFrame(operation.frame,actor);assertCurrent();
  mutationStarted=true;await this.runtime.documents.store("assignments").update(null,document=>{
   const prior=document.entries.find(e=>e.id===id);if(prior){if(prior.fingerprint!==fingerprint)throw fail("ADVISOR_PREPARATION_CONFLICT","Тот же вызов уже подготовил другое поручение.");saved=prior;return document;}
   saved={id,kind:"assistant-preparation",draftRevision:1,state:"ready",projectId,toolId:"project-workflow",goal:args.goal,title:args.goal.slice(0,140),route,questionMode:answerMode,settingsMode:override?"override":"current",settingsOverride:override,settingsSnapshot:snapshot,projectSettingsRevision:current.projectSettingsRevision,materialIds,fingerprint,sourceInputId:source.value.id,accountGeneration:this.runtime.accountGeneration(),workItemId:`work:${id}`,createdAt:new Date(this.runtime.clock()).toISOString(),...origin.fields};document.entries.push(saved);return document;
  },{assertCurrent});
  return {state:saved.state,draftRef:bridge.issue("draft",{id,revision:saved.draftRevision},operation.frame),...this.policySubjects(saved,bridge,operation.frame),projectId,toolId:saved.toolId,settingsSnapshot:saved.settingsSnapshot,started:false};
  }catch(error){if(!mutationStarted)error.nativeDispatchNotStarted=true;throw error;}
 }
 async launch(args,actor,bridge){
  const ref=await bridge.resolve(args.draftRef,"draft",actor).catch(error=>{error.nativeDispatchNotStarted=true;throw error;}),key=ref.value.id;
  if(this.launching.has(key))return this.launching.get(key);const operation=this._launch(ref,actor,bridge);this.launching.set(key,operation);try{return await operation;}finally{this.launching.delete(key);}
 }
 async _launch(ref,actor,bridge){
  let mutationStarted=false;try{
  const document=await this.runtime.documents.get("assignments"),draft=document.entries.find(e=>e.id===ref.value.id&&e.kind==="assistant-preparation");
  if(!draft||draft.draftRevision!==ref.value.revision)throw fail("STALE_REVISION","Подготовка изменена; прочитайте её заново.");
  if(draft.state==="accepted")return {...draft.receipt,reconciled:true};
  if(draft.toolId!=="project-workflow"){mutationStarted=true;return await this.launchNative(draft,ref,actor,bridge);}
  await bridge.assertFrame(ref.frame,actor);const authority=await this.runtime.operatingPolicy.authorizeLaunch(draft,actor,bridge,ref.frame);
  if(draft.state!=="ready"){mutationStarted=true;
   const guard=authority.assertCurrent,receipt=await this.runtime.projectLauncher.reconcile?.(draft.workItemId,{assertCurrent:guard});guard();
   if(!receipt)throw fail("ADVISOR_LAUNCH_UNCONFIRMED","Прежняя передача требует сверки; повторный запуск не выполнен.");
   await this.runtime.documents.confirmWorkItemLaunch(draft.workItemId,receipt,{assertCurrent:guard});
   await this.runtime.documents.store("assignments").update(null,current=>{const entry=current.entries.find(e=>e.id===draft.id);if(entry.state!==draft.state)throw fail("STALE_REVISION","Исход передачи изменился во время сверки.");entry.state="accepted";entry.receipt=receipt;entry.acceptedAt=new Date(this.runtime.clock()).toISOString();return current;},{assertCurrent:guard});
   this.runtime.publish();return {...receipt,state:"accepted",executionState:"read-native-status",draftConsumed:true};
  }
  const project=await this.runtime.projectLauncher.projectStore.readProjectReadonly(draft.projectId);
  if(project?.projectSettingsRevision!==draft.projectSettingsRevision)throw fail("STALE_REVISION","Настройки изменились после подготовки.");
  mutationStarted=true;await this.runtime.documents.saveWorkItem({id:draft.workItemId,title:draft.title,description:draft.goal,projectId:draft.projectId,origin:"assistant-preparation"});
  if(draft.materialIds.length)await this.runtime.materials.bind(draft.materialIds,draft.workItemId,"implementation",draft.projectId);
  const guard=authority.assertCurrent;guard();
  await this.runtime.documents.store("assignments").update(null,current=>{const entry=current.entries.find(e=>e.id===draft.id);if(entry.state!=="ready")throw fail("ADVISOR_LAUNCH_UNCONFIRMED","Передача уже началась.");entry.state="dispatching";const {assertCurrent,...record}=authority;entry.launchAuthority=record;return current;},{assertCurrent:guard});
  try{
   const receipt=await this.runtime.projectLauncher.launch({workItemId:draft.workItemId,route:draft.route,questionMode:draft.questionMode,settingsMode:draft.settingsMode,settingsOverride:draft.settingsOverride,expectedProjectSettingsRevision:draft.projectSettingsRevision,expectedSettingsSnapshot:draft.settingsSnapshot,approved:true,assertCurrent:guard});
   await this.runtime.documents.store("assignments").update(null,current=>{const entry=current.entries.find(e=>e.id===draft.id);entry.state="accepted";entry.receipt=receipt;entry.acceptedAt=new Date(this.runtime.clock()).toISOString();return current;});
   this.runtime.publish();return {...receipt,state:"accepted",executionState:"read-native-status",draftConsumed:true};
  }catch(error){await this.runtime.documents.store("assignments").update(null,current=>{const entry=current.entries.find(e=>e.id===draft.id);entry.state=error.nativeDispatchNotStarted===true||error.code==="ADVISOR_MATERIAL_RESOURCE_BUSY"?"ready":"uncertain";entry.error={code:error.code||"LAUNCH_UNKNOWN",message:error.message};return current;});throw error;}
  }catch(error){if(!mutationStarted)error.nativeDispatchNotStarted=true;throw error;}
 }
 async prepareNative(args,actor,bridge,operation,source,origin){
  let mutationStarted=false;try{
  const {toolId,projectId}=operation.value,adapter=bridge.launchAdapters[toolId];if(!adapter?.prepare||!adapter.launch)throw fail("ADVISOR_LAUNCH_UNAVAILABLE","Подготовка этого владельца ещё не подключена.");
  if(adapter.supportsMaterials===false&&args.materialRefs?.length)throw fail("ADVISOR_NATIVE_MATERIALS_UNSUPPORTED","Этот native вход не принимает комплект материалов Ассистента. Используйте поддержанные пути проекта из текущих настроек инструмента.");
  const options=await adapter.describe(projectId);if(!options.available||options.settingsRevision!==operation.value.options.settingsRevision)throw fail("STALE_REVISION","Настройки инструмента изменились; прочитайте их заново.");
  const prepared=await adapter.prepare({projectId,goal:args.goal,settingsOverride:args.settingsOverride,policy:await this.runtime.operatingPolicy.read({projectId})});if(prepared.state==="needs-input")return prepared;
  const materialIds=await this.inheritedMaterials(origin,bridge);for(const id of args.materialRefs||[]){const ref=await bridge.resolve(id,"material",actor);if(ref.value.projectId&&ref.value.projectId!==projectId)throw fail("ADVISOR_MATERIAL_PROJECT","Материал другого проекта.");materialIds.push(ref.value.id);}
  const id=this.preparationId(actor,origin,toolId),fingerprint=hash({toolId,projectId,goal:args.goal,settings:prepared.settingsSnapshot,materialIds,revision:options.settingsRevision,...(origin.fields.continuationOf?{continuationOf:origin.fields.continuationOf}:{})});let saved;
  await bridge.assertFrame(operation.frame,actor);mutationStarted=true;await this.runtime.documents.store("assignments").update(null,document=>{
   saved=document.entries.find(e=>e.id===id);if(saved){if(saved.fingerprint!==fingerprint)throw fail("ADVISOR_PREPARATION_CONFLICT","Тот же вызов подготовил другое поручение.");return document;}
   saved={id,kind:"assistant-preparation",toolId,projectId,draftRevision:1,state:"ready",goal:args.goal,title:args.goal.slice(0,140),settingsSnapshot:prepared.settingsSnapshot,nativeSettingsRevision:options.settingsRevision,materialIds,fingerprint,sourceInputId:source.value.id,accountGeneration:this.runtime.accountGeneration(),createdAt:new Date(this.runtime.clock()).toISOString(),...origin.fields};document.entries.push(saved);return document;
  },{assertCurrent:origin.assertCurrent});
  return {state:saved.state,draftRef:bridge.issue("draft",{id,revision:saved.draftRevision},operation.frame),...this.policySubjects(saved,bridge,operation.frame),toolId,projectId,settingsSnapshot:saved.settingsSnapshot,conditions:bridge.conditionChoices({toolId,projectId,draftId:id},operation.frame),started:false};
  }catch(error){if(!mutationStarted)error.nativeDispatchNotStarted=true;throw error;}
 }
 async launchNative(draft,ref,actor,bridge){
  let mutationStarted=false;try{
  const adapter=bridge.launchAdapters[draft.toolId];if(!adapter?.launch)throw fail("ADVISOR_LAUNCH_UNAVAILABLE","Native запуск ещё не подключён.");
  await bridge.assertFrame(ref.frame,actor);const authority=await this.runtime.operatingPolicy.authorizeLaunch(draft,actor,bridge,ref.frame),guard=authority.assertCurrent;
  const accept=async receipt=>{if(receipt?.accepted!==true||!(receipt.taskId||receipt.jobId||receipt.ownerId))throw fail("ADVISOR_NATIVE_RECEIPT_INVALID","Нет подтверждённого адреса принятой работы.");await this.runtime.documents.store("assignments").update(null,document=>{const entry=document.entries.find(e=>e.id===draft.id);entry.state="accepted";entry.receipt=receipt;entry.acceptedAt=new Date(this.runtime.clock()).toISOString();return document;});this.runtime.publish();return {...receipt,state:"accepted",draftConsumed:true};};
  if(draft.state!=="ready"){mutationStarted=true;
   const receipt=await adapter.reconcile?.(draft,{assertCurrent:guard});guard();if(receipt?.accepted===true)return accept(receipt);
   if(receipt?.notAccepted===true&&receipt.effectAbsent===true){await this.runtime.documents.store("assignments").update(null,doc=>{const entry=doc.entries.find(e=>e.id===draft.id);if(entry.state!==draft.state)throw fail("STALE_REVISION","Исход передачи изменился во время сверки.");entry.state="ready";return doc;},{assertCurrent:guard});return this.launchNative({...draft,state:"ready"},ref,actor,bridge);}
   throw fail("ADVISOR_LAUNCH_UNCONFIRMED","Прежняя передача не подтверждена; повторного запуска не было.");
  }
  const current=await adapter.describe(draft.projectId);if(current.settingsRevision!==draft.nativeSettingsRevision)throw fail("STALE_REVISION","Настройки инструмента изменились после подготовки.");
  mutationStarted=true;await this.runtime.documents.store("assignments").update(null,document=>{const entry=document.entries.find(e=>e.id===draft.id);if(entry.state!=="ready")throw fail("ADVISOR_LAUNCH_UNCONFIRMED","Передача уже началась.");entry.state="dispatching";const {assertCurrent,...record}=authority;entry.launchAuthority=record;return document;},{assertCurrent:guard});
  try{return await accept(await adapter.launch(draft,{assertCurrent:guard}));}
  catch(error){await this.runtime.documents.store("assignments").update(null,document=>{const entry=document.entries.find(e=>e.id===draft.id);entry.state=error.nativeDispatchNotStarted===true?"ready":"uncertain";entry.error={code:error.code||"LAUNCH_UNKNOWN",message:error.message};return document;});throw error;}
  }catch(error){if(!mutationStarted)error.nativeDispatchNotStarted=true;throw error;}
 }
 async references(address,bridge,frame){return (await this.referencePage(address,bridge,frame)).preparations;}
 async referencePage(address,bridge,frame,{offset=0,revision=null}={}){
  const policies=await this.runtime.documents.get("permissions"),document=await this.runtime.documents.get("assignments"),preparations=document.entries;
  if(revision!==null&&revision!==document.revision)throw fail("ADVISOR_PREPARATION_PAGE_STALE","Список поручений изменился; прочитайте контекст заново.");
  const eligible=preparations.filter(e=>e.kind==="assistant-preparation"&&frame.projects.some(p=>p.projectId===e.projectId)&&(!address.projectId||e.projectId===address.projectId)&&(!address.workItemId||e.id===address.workItemId||e.workItemId===address.workItemId)&&e.accountGeneration===this.runtime.accountGeneration());
  const end=Math.max(0,eligible.length-offset),start=Math.max(0,end-12),nextOffset=offset+end-start;
  const records=eligible.slice(start,end).map(e=>{
   const policy=this.runtime.operatingPolicy.resolvePreparation(policies,e,preparations);
   return {
    draftRef:bridge.issue("draft",{id:e.id,revision:e.draftRevision},frame),state:e.state,projectId:e.projectId,toolId:e.toolId,title:e.title,receipt:e.receipt||null,...(e.stageReceipt?{stageReceipt:e.stageReceipt}:{}),
    ...(e.state==='accepted'&&bridge.launchAdapters[e.toolId]?.readStep&&bridge.launchAdapters[e.toolId]?.advanceStep?{continuationRead:{tool:'advance_canvas_work',action:'read',purpose:'Проверь доступность следующего штатного шага этой принятой работы по draftRef. Чтение ничего не запускает; общей карточки Центра для этого недостаточно.'}}:{}),
    policy:policy.effective,policyScope:{projectId:e.projectId,workItemId:e.workItemId||e.id},routePolicyScope:policy.routeAddress,
    ...(e.continuationOf?{continuationOf:e.continuationOf}:{}),...(policy.routeUnavailable?{routeUnavailable:policy.routeUnavailable}:{}),
    subjectRef:bridge.issue("subject",{scope:{kind:"work-item",projectId:e.projectId,workItemId:e.workItemId||e.id}},frame),
    conditions:bridge.conditionChoices({toolId:e.toolId,projectId:e.projectId,draftId:e.id,taskId:e.receipt?.taskId},frame)
   };
  });
  const complete=nextOffset>=eligible.length;
  return {preparations:records,preparationsCoverage:{complete,total:eligible.length,returned:records.length,offset,order:"newest-pages-first"},preparationsCursor:complete?null:bridge.issue("preparation-page",{address:{projectId:address.projectId||null,workItemId:address.workItemId||null},revision:document.revision,offset:nextOffset},frame)};
 }
}
module.exports={AdvisorWorkPreparation};

