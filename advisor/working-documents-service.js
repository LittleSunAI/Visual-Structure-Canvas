"use strict";
const crypto=require("node:crypto");
const PERSONAL=new Set(["notes","observations","questions","memory"]),RULES=new Set(["permissions","prohibitions"]),SECTIONS=new Set(["userAndAgreements","environment","verifiedPractices"]);
const fail=(code,message)=>{throw Object.assign(new Error(message),{code});};
const clean=(value,max)=>String(value??"").trim().slice(0,max);
function entryScope(entry){const scope=entry.scope||{};return {kind:scope.kind||(entry.workItemId?"work-item":entry.projectId?"project":"global"),projectId:scope.projectId||entry.projectId||null,workItemId:scope.workItemId||entry.workItemId||null};}
function active(entry){return !entry.archivedAt&&entry.state!=="archived";}
class AdvisorWorkingDocumentsService{
 constructor({documents,getProjects,getSettings,resolveEvidence=async()=>false,clock=Date.now}){this.documents=documents;this.getProjects=getProjects;this.getSettings=getSettings;this.resolveEvidence=resolveEvidence;this.clock=clock;}
 async scope(input={},actor={role:"user"}){
  let scope=actor.role==="analyst"?{kind:actor.workItemId?"work-item":actor.projectId?"project":"global",projectId:actor.projectId||null,workItemId:actor.workItemId||null}:entryScope({scope:input});
  if(!["global","project","work-item"].includes(scope.kind))fail("INVALID_RECORD_SCOPE","Неизвестная область записи.");
  if(scope.kind==="global"){if(scope.projectId||scope.workItemId)fail("INVALID_RECORD_SCOPE","Общая запись не должна содержать адрес проекта или дела.");return scope;}
  if(scope.kind==="work-item"){
   const work=(await this.documents.get("assignments")).entries.find(e=>e.id===scope.workItemId&&["work-item","assistant-preparation"].includes(e.kind)||e.kind==="assistant-preparation"&&e.workItemId===scope.workItemId);if(!work)fail("RECORD_WORK_NOT_FOUND","Дело записи не найдено.");
   if(scope.projectId&&scope.projectId!==work.projectId)fail("RECORD_SCOPE_CONFLICT","Проект не соответствует делу.");scope={...scope,projectId:work.projectId||null,workItemId:work.kind==="assistant-preparation"?work.workItemId||work.id:work.id};
  }
  if(scope.kind==="project"&&!scope.projectId)fail("INVALID_RECORD_SCOPE","Нужен адрес проекта.");
  if(scope.projectId&&!(await this.getProjects()).some(p=>p.projectId===scope.projectId))fail("RECORD_PROJECT_CLOSED","Проект записи не открыт или недоступен.");
  return scope;
 }
 async read(document,{actor={role:"user"},projectId=null,workItemId=null,includeArchived=false}={}){
  if(document==="memory"&&actor.role!=="user"&&!(await this.getSettings()).memoryEnabled)fail("ADVISOR_MEMORY_DISABLED","Чтение сохранённой памяти отключено.");
  if(actor.role==="analyst"||workItemId){const scope=await this.scope({kind:"work-item",projectId,workItemId},actor);projectId=scope.projectId;workItemId=scope.workItemId;}
  const value=await this.documents.get(document),projects=new Set((await this.getProjects()).map(p=>p.projectId));
  if(projectId&&!projects.has(projectId))fail("RECORD_PROJECT_CLOSED","Проект записи не открыт или недоступен.");
  const visible=e=>{const scope=entryScope(e);return (includeArchived||active(e))&&(!scope.projectId||projects.has(scope.projectId))&&(!projectId||!scope.projectId||scope.projectId===projectId)&&(!scope.workItemId||!workItemId||scope.workItemId===workItemId);};
  return {...value,entries:value.entries.filter(visible),...(document==="memory"?{sections:Object.fromEntries(Object.entries(value.sections).map(([section,entries])=>[section,entries.filter(visible)]))}:{})};
 }
 async save(input,actor={role:"user"}){
  const document=String(input.document||"");if(!PERSONAL.has(document)&&!RULES.has(document))fail("INVALID_RECORD_DOCUMENT","Этот документ изменяется специальным сервисом.");
  if(RULES.has(document)&&actor.role!=="user")fail("RULE_REQUIRES_USER_INPUT","Разрешение или запрет сохраняется отдельным явным действием пользователя.");
  if(actor.role==="analyst"&&document!=="observations")fail("ANALYST_RECORD_DENIED","Аналитик может сохранить только улучшение своего поручения.");
  const scope=await this.scope(input.scope||{},actor),title=clean(input.title,200),text=clean(input.text,10000),section=document==="memory"?String(input.section||"userAndAgreements"):null;
  if(!title||!text)fail("INVALID_RECORD_TEXT","Нужны краткое название и текст записи.");if(section&&!SECTIONS.has(section))fail("INVALID_MEMORY_SECTION","Неизвестный раздел памяти.");
  const requestId=clean(actor.requestId||(actor.role==="user"?`user:${crypto.randomUUID()}`:""),1000),entryId=input.entryId?String(input.entryId):null;if(entryId&&!Number.isInteger(input.expectedRevision))fail("RECORD_REVISION_REQUIRED","Перед правкой прочитайте актуальную revision документа.");
  if(actor.role!=="user"&&!requestId)fail("RECORD_SOURCE_REQUIRED","Не подтверждён источник записи.");
  let previousEntry=null;if(entryId){const previous=await this.read(document,{actor,includeArchived:true}),list=section?previous.sections[section]:previous.entries,prior=list.find(e=>e.id===entryId);if(!prior)fail("RECORD_NOT_FOUND","Запись не найдена или недоступна.");const priorScope=await this.scope(entryScope(prior));if(actor.role==="analyst"&&JSON.stringify(priorScope)!==JSON.stringify(scope))fail("ANALYST_RECORD_DENIED","Аналитик не изменяет запись другого поручения.");previousEntry=prior;}
  const id=entryId||`record:${requestId?crypto.createHash("sha256").update(`${document}\0${requestId}`).digest("hex").slice(0,32):crypto.randomUUID()}`;
  let extra={};if(document==="observations"){
   const state=input.state||previousEntry?.state||"new",confidence=input.confidence||previousEntry?.confidence||"suspected";if(!["new","planned","resolved","dismissed"].includes(state)||!["suspected","confirmed"].includes(confidence))fail("INVALID_IMPROVEMENT_STATE","Неизвестное состояние улучшения.");
   const refs=input.evidenceRefs??previousEntry?.evidenceRefs??[];if(!Array.isArray(refs))fail("INVALID_IMPROVEMENT_EVIDENCE","Нужен список адресов результатов.");
   const trusted=actor.evidenceRefs||[],evidenceRefs=[...new Set([...trusted,...refs].map(v=>clean(v,500)).filter(Boolean))].slice(0,12),relatedWorkItemId=input.relatedWorkItemId??previousEntry?.relatedWorkItemId??null;
   for(const ref of evidenceRefs)if(!(state!=="resolved"&&trusted.includes(ref))&&!await this.resolveEvidence(ref,scope))fail("INVALID_IMPROVEMENT_EVIDENCE","Указанный результат этой области не найден или ещё не завершён.");
   if(state==="resolved"&&!evidenceRefs.length)fail("IMPROVEMENT_EVIDENCE_REQUIRED","Для завершённого улучшения нужно основание результата.");
   if(state==="planned"&&!relatedWorkItemId)fail("IMPROVEMENT_WORK_REQUIRED","Запланированное улучшение нужно связать с существующим делом.");
   if(relatedWorkItemId){const related=await this.scope({kind:"work-item",workItemId:relatedWorkItemId});if(related.projectId!==scope.projectId)fail("RECORD_SCOPE_CONFLICT","Связанное дело относится к другому проекту.");}
   extra={state,confidence,evidenceRefs,relatedWorkItemId};
  }
  const fingerprint=crypto.createHash("sha256").update(JSON.stringify({document,title,text,scope,section,extra})).digest("hex"),source={...Object.fromEntries(["role","assignmentId","threadId","turnId","inputId"].filter(key=>actor[key]).map(key=>[key,String(actor[key])])),requestId};let saved;
  const result=await this.documents.store(document).update(input.expectedRevision??null,current=>{
   const list=section?current.sections[section]:current.entries,index=list.findIndex(e=>e.id===id),prior=index>=0?list[index]:null;
   if(!entryId&&prior){if(prior.requestFingerprint!==fingerprint)fail("RECORD_REQUEST_CONFLICT","Этот вызов уже сохранил другую запись.");saved=prior;return current;}
   if(entryId&&!prior)fail("RECORD_NOT_FOUND","Запись не найдена в выбранном разделе.");if(prior?.origin==="product-default")fail("BUILTIN_RULE_IMMUTABLE","Встроенное правило сохраняется неизменным.");
   saved={...prior,id,title,text,scope,projectId:scope.projectId,workItemId:scope.workItemId,...extra,...(document==="questions"?{state:prior?.state||"open"}:{}),source,requestFingerprint:fingerprint,createdAt:prior?.createdAt||new Date(this.clock()).toISOString(),updatedAt:new Date(this.clock()).toISOString()};
   if(index<0)list.push(saved);else list[index]=saved;return current;
  },{assertCurrent:actor.assertCurrent}).catch(error=>{if(error.code==="STALE_REVISION")error.message="Записи изменились. Перечитайте раздел перед сохранением; свежие данные не перезаписаны.";throw error;});return {saved:true,document,entryId:id,revision:result.revision,entry:saved};
 }
 async archive({document,entryId,expectedRevision,section},actor={role:"user"}){
  if(!PERSONAL.has(document)&&!RULES.has(document))fail("INVALID_RECORD_DOCUMENT","Документ имеет специальный жизненный цикл.");if(RULES.has(document)&&actor.role!=="user"||actor.role==="analyst")fail("RECORD_ARCHIVE_DENIED","Это действие доступно только пользователю.");
  if(!Number.isInteger(expectedRevision))fail("RECORD_REVISION_REQUIRED","Нужна текущая revision документа.");
  const prior=(await this.read(document,{actor,includeArchived:true})),list=document==="memory"?prior.sections[section]:prior.entries,entry=list?.find(e=>e.id===entryId);if(!entry)fail("RECORD_NOT_FOUND","Запись не найдена.");if(entry.origin==="product-default")fail("BUILTIN_RULE_IMMUTABLE","Встроенное правило нельзя убрать.");await this.scope(entryScope(entry),actor);
  const result=await this.documents.store(document).update(expectedRevision,current=>{const list=document==="memory"?current.sections[section]:current.entries;const e=list.find(e=>e.id===entryId);e.archivedAt=new Date(this.clock()).toISOString();return current;},{assertCurrent:actor.assertCurrent});return {archived:true,document,entryId,revision:result.revision};
 }
 async mutateLegacy(input,actor={role:"user"}){
  const c=input.command||{};if(c.type==="upsert"){const e=c.entry||{};const existing=await this.read(input.document,{actor,includeArchived:true});const list=input.document==="memory"?existing.sections[c.section||"userAndAgreements"]:existing.entries,found=list?.some(v=>v.id===e.id);return this.save({document:input.document,title:e.title||e.statement||e.formulation||"Запись",text:e.text||e.statement||e.description||e.formulation,scope:entryScope(e),section:c.section,entryId:found?e.id:null,expectedRevision:input.expectedRevision},actor);}
  if(c.type==="remove")return this.archive({document:input.document,entryId:String(c.id||""),expectedRevision:input.expectedRevision,section:c.section},actor);
  fail("INVALID_DOCUMENT_COMMAND","Используйте адресное сохранение или архивацию записи.");
 }
}
module.exports={AdvisorWorkingDocumentsService,entryScope,active,SECTIONS};
