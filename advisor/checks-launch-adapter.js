"use strict";
const crypto=require("node:crypto");
const {canonicalHash,normalizeCreateInput}=require("../project-checks/domain");
const {listBuiltInCheckers}=require("../project-checks/checker-catalog");
const {physicalPath}=require("../multi-project/model-source-permissions");
const fail=(code,message)=>Object.assign(Error(message),{code});
const fields=new Set(["mode","scopeStrategy","scopeKind","capsuleIds","groupIds","checkerIds","totalPasses","participationMode","permissionMode","reviewPolicyDefault","finalChecksEnabled","exclusions","protectedPaths","attachments","retryBudget","specConsistencyEnabled"]);
class AdvisorChecksLaunchAdapter{
 constructor({service,resolveProject,runInProject,selectedProfile}){Object.assign(this,{service,resolveProject,runInProject,selectedProfile});this.supportsMaterials=false;}
 async inProject(projectId,operation){const context=await this.resolveProject(projectId);return this.runInProject(context,()=>operation(context));}
 async describe(projectId){return this.inProject(projectId,async()=>{
  const profile=await this.selectedProfile(),roleProfiles=Object.fromEntries(["advisor","checkers","analysis","executor","control","specAuthor","specAnalyzer","specEditor"].map(role=>[role,{modelId:profile.modelId,reasoningEffort:profile.reasoningEffort}]));
  const settings=normalizeCreateInput({roleProfiles}),checkers=listBuiltInCheckers().filter(item=>item.criteria.every(c=>typeof c==="string"||!c.method||c.method==="static-read"));
  return {available:Boolean(this.service.queueAdapter&&this.service.checkBriefService&&this.service.findingReviewService&&this.service.checkAdvisorService&&profile.modelId),toolId:"project-check",projectId,settingsRevision:canonicalHash({settings,checkers}),settingsSnapshot:settings,checkers:checkers.map(c=>({checkerId:c.checkerId,title:c.title,hash:c.hash})),importantChoices:["scopeKind=selection требует непустые capsuleIds или groupIds. attachments=[относительный путь] добавляет файл как материал и не ограничивает область проверки этим файлом. Без выбранных капсул/групп сохрани whole-project и явно объясни ограничение. Текст поручения передаётся отдельным goal, не полем settingsOverride.instruction.","mode: structured — пошаговая проверка, quick — быстрая серия с явным totalPasses. checkerIds — конкретные проверяющие из списка.","participationMode: user-led — ведёт пользователь, collaborative — совместная работа, automatic — самостоятельная работа инструмента.","permissionMode: review-required — исправления только после согласования; automatic-safe — разрешённые безопасные действия автоматически. Это не настройка разбора замечаний.","reviewPolicyDefault: required — обязательный разбор результатов прохода с человеком; automatic — разбор без обязательного участия человека. Если пользователь просит согласовывать найденные замечания, нужен required даже при совместном participationMode. Не заменяй это только фразой в поручении."],supportedOverrides:[...fields],limitations:["Этот вход запускает статическую проверку. Динамические методы и исправления требуют отдельного native решения.","Модели берутся из сохранённого выбора Codex, не из старой сессии проверки.","Материалы задаются native attachments — относительными путями проекта."]};
 });}
 async prepare({projectId,goal,settingsOverride={}}){
  const unsupported=Object.keys(settingsOverride).filter(k=>!fields.has(k));
  if(unsupported.length)throw fail("ADVISOR_CHECK_SETTINGS_INVALID",`Недопустимые настройки проверки: ${unsupported.slice(0,8).map(key=>key.slice(0,80)).join(', ')}. Разрешены: ${[...fields].join(', ')}. Поручение передаётся отдельным goal, не settingsOverride.instruction.`);
  const required=["mode","checkerIds","participationMode","permissionMode","reviewPolicyDefault",...(settingsOverride.mode==="quick"?["totalPasses"]:[])],missing=required.filter(k=>!Object.hasOwn(settingsOverride,k));if(missing.length)return {state:"needs-input",missing};
  const options=await this.describe(projectId),input=normalizeCreateInput({...options.settingsSnapshot,...settingsOverride,title:goal.slice(0,200),goal,instruction:goal});
  for(const key of Object.keys(settingsOverride))if(canonicalHash(settingsOverride[key])!==canonicalHash(input[key]))throw fail("ADVISOR_CHECK_SETTINGS_INVALID",`Настройка ${key} не соответствует native формату; значение не заменено умолчанием.`);
  if(input.scopeKind==="selection"&&!input.capsuleIds.length&&!input.groupIds.length)throw fail("EMPTY_PROJECT_CHECK_SCOPE","Выберите капсулы или группы проверки.");
  const catalog=listBuiltInCheckers(),selected=catalog.filter(c=>input.checkerIds.includes(c.checkerId));if(selected.length!==input.checkerIds.length||selected.some(c=>!options.checkers.some(o=>o.checkerId===c.checkerId)))throw fail("ADVISOR_CHECK_SETTINGS_INVALID","Этот вход поддерживает только перечисленных статических проверяющих.");
  return {settingsSnapshot:{input,checkerSnapshotHash:canonicalHash(selected)}};
 }
 sessionId(id){const h=crypto.createHash("sha256").update(id).digest("hex").slice(0,32);return `check-${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;}
 creation(draft){return {commandId:draft.id,fingerprint:draft.fingerprint,inputHash:canonicalHash(draft.settingsSnapshot)};}
 receipt(draft,session,job){return {accepted:true,projectId:draft.projectId,toolId:"project-check",ownerType:"project-check",nativeKind:"check-session",ownerId:session.sessionId,sessionId:session.sessionId,queueJobId:job?.jobId||null,executionState:"read-native-status"};}
 async launch(draft,{assertCurrent}){return this.inProject(draft.projectId,async context=>{
  assertCurrent();let session=await this.service.store.getReadonly(context.sourceRoot,this.sessionId(draft.id),{projectId:draft.projectId});
  if(!session){session=await this.service.create(context.sourceRoot,draft.settingsSnapshot.input,{sessionId:this.sessionId(draft.id),assistantCreation:this.creation(draft),checkerSnapshotHash:draft.settingsSnapshot.checkerSnapshotHash,assertCurrent});}
  return this.reconcileSession(draft,context,session,assertCurrent);
 });}
 async reconcile(draft,{assertCurrent}){return this.inProject(draft.projectId,async context=>{
  const session=await this.service.store.getReadonly(context.sourceRoot,this.sessionId(draft.id),{projectId:draft.projectId});if(!session)return {notAccepted:true,effectAbsent:true};
  return this.reconcileSession(draft,context,session,assertCurrent);
 });}
 async reconcileSession(draft,context,session,assertCurrent){
  assertCurrent();if(canonicalHash(session.assistantCreation||{})!==canonicalHash(this.creation(draft)))throw fail("ADVISOR_CHECK_ACCEPTANCE_CONFLICT","Сессия проверки не подтверждает подготовленное поручение.");
  const root=context.sourceRoot,boundary=this.service.queueAdapter,id=session.sessionId,operationId=crypto.createHash("sha256").update(JSON.stringify([id,draft.id])).digest("hex");
  if(session.phase==="draft"&&session.revision===1&&session.commandIds.length===0){
   session=await this.service.startProjectCheck(root,id,{commandId:draft.id,expectedRevision:1,assertEffectCurrent:assertCurrent});
  }
  if(!session.commandIds.includes(draft.id))throw fail("ADVISOR_CHECK_ACCEPTANCE_CONFLICT","Сессию изменили до запуска; новая проверка не создана.");
  let receipt=await this.service.store.readCycleReceiptReadonly(root,id,operationId,{projectId:draft.projectId});
  if(receipt&&(receipt.commandId!==draft.id||physicalPath(receipt.sourceRoot)!==physicalPath(root)))throw fail("ADVISOR_CHECK_ACCEPTANCE_CONFLICT","Native квитанция проверки относится к другой команде или корню.");
  let job=receipt&&boundary.find(receipt);
  if(!job&&(!receipt||receipt.state==="accepted")&&session.phase==="preparing-check"&&session.pendingRun?.kind==="check-preflight"&&session.pendingRun.commandId===draft.id&&session.pendingRun.stage==="queued"){
   // Re-admit only this saved initial invocation. Never restart a check body or
   // bypass a human pause, edited brief, recovery state or stopped execution.
   await boundary.schedule(root,session,draft.id,()=>{throw fail("ADVISOR_CHECK_DISPATCH_INVALID","Проверка исполняется только штатной очередью.");},{assertCurrent});
   receipt=await this.service.store.readCycleReceiptReadonly(root,id,operationId,{projectId:draft.projectId});job=receipt&&boundary.find(receipt);
  }
  assertCurrent();if(job)return this.receipt(draft,session,job);
  if(receipt&&["completed","cancelled","error"].includes(receipt.state)&&receipt.effectStopped===true)return this.receipt(draft,session,null);
  return null;
 }
}
module.exports={AdvisorChecksLaunchAdapter};
