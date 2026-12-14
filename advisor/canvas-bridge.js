"use strict";
const crypto=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises");
const fail=(code,message)=>Object.assign(Error(message),{code});
const clone=value=>JSON.parse(JSON.stringify(value));
// Reserve a long native call id and measure the escaped Live envelope, not
// just the raw UTF-8 text. JSON/code can expand substantially on serialization.
const wireBytes=value=>Buffer.byteLength(JSON.stringify({type:'response.item.create',event_id:'x'.repeat(36),item:{type:'function_call_output',call_id:'x'.repeat(250),output:JSON.stringify({ok:true,value})}}),'utf8');
const MANUAL_ROOT=require("./manual-root");
const {MANUAL_IDS,nativeRelative,readManualDocument}=require("./manual-catalog");
const IDENTITY_KEYS=["projectId","ownerType","ownerId","nativeKind","nativeProjectId","taskId","runId","jobId","attempt","attemptId","operationId","sessionId","threadId","turnId","handoffId","workItemId","workspaceId","planId","planWorkspaceId","nativeRef"];
class AdvisorCanvasBridge{
 constructor(runtime,{center=()=>null,launchAdapters={}}={}){this.runtime=runtime;this.centerFor=center;this.launchAdapters=launchAdapters;this.refs=new Map();this.sessions=new Map();this.catalogRead=new (require("./catalog-read").AdvisorCatalogRead)(this);}
 async frame(actor={}, {catalog=false}={}){
  await actor.assertCurrent?.();const settings=await this.runtime.settingsStore.get(),manifest=await this.runtime.manifestStore.get();
  let projects;if(catalog){if(!this.runtime.projectCatalog?.listReadonly)throw fail('ADVISOR_CATALOG_UNAVAILABLE','Каталог чтения недоступен.');const excluded=new Set(settings.overviewExclusions||[]);projects=(await this.runtime.projectCatalog.listReadonly()).filter(p=>!excluded.has(p.projectId)).map(p=>({projectId:String(p.projectId),name:p.displayName||p.name||path.basename(p.sourceRoot),canonicalRoot:p.sourceRoot}));}else projects=await this.runtime.liveProjectRoots();
  return {readScope:catalog?'catalog':'live',account:this.runtime.accountGeneration(),epoch:manifest.conversationEpoch,profile:settings.profileId,projects,workspace:JSON.stringify(this.runtime.workspaceSnapshot?.()||null),scopeHash:crypto.createHash("sha256").update(JSON.stringify(projects.map(p=>[p.projectId,p.canonicalRoot]))).digest("hex")};
 }
 commitGuard(frame,actor={}){return ()=>{const value=actor.assertCurrent?.();if(value&&typeof value.then==="function"){void value.catch(()=>{});throw fail("ADVISOR_ASYNC_COMMIT_GUARD","Для commit требуется синхронная проверка текущего хода.");}if(this.runtime.accountGeneration()!==frame.account||this.runtime.manifestStore.value.conversationEpoch!==frame.epoch||this.runtime.settingsStore.value.profileId!==frame.profile||JSON.stringify(this.runtime.workspaceSnapshot?.()||null)!==frame.workspace)throw fail("ADVISOR_REFERENCE_STALE","Область изменилась перед записью.");};}
 async assertFrame(frame,actor={}){const current=await this.frame(actor,{catalog:frame.readScope==='catalog'});if(["account","epoch","profile","scopeHash"].some(k=>frame[k]!==current[k]))throw fail("ADVISOR_REFERENCE_STALE","Область Ассистента изменилась; прочитайте её заново.");}
 issue(kind,value,frame){
  if(this.refs.size>=2000){for(const [key,ref] of this.refs)if(ref.expires<=this.runtime.clock())this.refs.delete(key);}
  // These are disposable addresses, not native receipts or authority. Keep
  // fresh reads usable in a long conversation without increasing the bound.
  while(this.refs.size>=2000)this.refs.delete(this.refs.keys().next().value);
  const ref=`canvas:${kind}:${crypto.randomUUID()}`;this.refs.set(ref,{kind,value:kind==="center-page"?{...value}:clone(value),frame,expires:this.runtime.clock()+30*60*1000});return ref;
 }
 async resolve(ref,kind,actor){const entry=this.refs.get(ref),stale=()=>fail("ADVISOR_REFERENCE_STALE","Ссылка недействительна; прочитайте текущие сведения.");if(!entry||entry.kind!==kind||entry.expires<=this.runtime.clock())throw stale();await this.assertFrame(entry.frame,actor);if(this.refs.get(ref)!==entry||entry.expires<=this.runtime.clock())throw stale();this.refs.delete(ref);this.refs.set(ref,entry);return entry;}
 async session(projectId,frame){
  if(!frame.projects.some(p=>p.projectId===projectId))throw fail("ADVISOR_PROJECT_NOT_OPEN","Проект не открыт в разрешённой области.");
  const center=this.centerFor();if(!center)throw fail("ADVISOR_CENTER_UNAVAILABLE","Центр управления ещё не готов.");
  const key=JSON.stringify([frame.account,frame.epoch,frame.scopeHash,frame.readScope||"live",projectId]);let session=this.sessions.get(key);
  if(!session){for(const [oldKey,old]of this.sessions)if(old.projectId===projectId&&(old.readScope||"live")===(frame.readScope||"live")){old.center.closeSession(old.id);this.sessions.delete(oldKey);}const opened=center.openSession({scope:projectId});session={id:opened.centerSessionId,projectId,center,readScope:frame.readScope||"live"};this.sessions.set(key,session);while(this.sessions.size>64){const oldest=this.sessions.keys().next().value,retired=this.sessions.get(oldest);retired.center.closeSession(retired.id);this.sessions.delete(oldest);}}
  return session;
 }
 async assertGlobalScope(frame,actor){
  const center=this.centerFor();
  if(!center?.catalog?.listReadonly||!frame.projects.length)throw fail('ADVISOR_GLOBAL_SCOPE_UNAVAILABLE','Общая команда недоступна: нет полного подтверждённого охвата проектов.');
  const projects=await center.catalog.listReadonly(),normalize=records=>records.map(p=>[String(p.projectId),path.resolve(p.sourceRoot||p.canonicalRoot).toLowerCase()]).sort((a,b)=>a[0].localeCompare(b[0]));
  if(!Array.isArray(projects)||projects.some(p=>!p?.projectId||typeof p.sourceRoot!=='string'||!p.sourceRoot.trim())||JSON.stringify(normalize(projects))!==JSON.stringify(normalize(frame.projects)))throw fail('ADVISOR_GLOBAL_SCOPE_UNAVAILABLE','Общая команда охватывает проекты вне текущего доступа. Управляйте разрешёнными проектами отдельно.');
  await this.assertFrame(frame,actor);return center;
 }
 async globalSession(frame,actor){
  const center=await this.assertGlobalScope(frame,actor),key=JSON.stringify([frame.account,frame.epoch,frame.scopeHash,'global-execution']);let session=this.sessions.get(key);
  if(!session){for(const [oldKey,old]of this.sessions)if(old.global){old.center.closeSession(old.id);this.sessions.delete(oldKey);}const opened=center.openSession({scope:'all'});session={id:opened.centerSessionId,projectId:null,global:true,center};this.sessions.set(key,session);while(this.sessions.size>64){const oldest=this.sessions.keys().next().value,retired=this.sessions.get(oldest);retired.center.closeSession(retired.id);this.sessions.delete(oldest);}}return session;
 }
 targetSession(target,frame,actor){return target.nativeKind==='execution-scope'&&target.scope==='global'?this.globalSession(frame,actor):this.session(target.projectId,frame);}
 textPage(text,frame,metadata={},offset=0){
  let end=offset,bytes=0;const boundaries=[offset];for(const character of text.slice(offset)){const size=Buffer.byteLength(character,"utf8");if(bytes+size>4500)break;bytes+=size;end+=character.length;boundaries.push(end);}
  const candidate=end=>({...metadata,text:text.slice(offset,end),coverage:{complete:end===text.length,start:offset,end,totalCharacters:text.length},nextCursor:end<text.length?'canvas:text-page:'+'x'.repeat(36):null});
  if(wireBytes(candidate(end))>8192){let low=0,high=boundaries.length-1;while(low<high){const middle=Math.ceil((low+high)/2);if(wireBytes(candidate(boundaries[middle]))<=8192)low=middle;else high=middle-1;}end=boundaries[low];}
  if(wireBytes(candidate(end))>8192||end===offset&&offset<text.length)throw fail('ADVISOR_PAGE_METADATA_LIMIT','Метаданные страницы слишком велики; запросите более узкую область.');
  const nextCursor=end<text.length?this.issue("text-page",{text,metadata,offset:end},frame):null;
  return {...metadata,text:text.slice(offset,end),coverage:{complete:!nextCursor,start:offset,end,totalCharacters:text.length},nextCursor};
 }
 conditionChoices(target,frame){
  const toolId=target.toolId||target.ownerType,adapter=this.launchAdapters[toolId];if(!adapter?.conditionRoles)return [];
  return adapter.conditionRoles.map(role=>({label:`Результат роли ${role}`,waitSupported:true,conditionRef:this.issue("condition",{toolId,projectId:target.projectId,taskId:target.taskId||null,draftId:target.draftId||null,role},frame)}));
 }
 async manualDocument(id,actor){
  const selection=actor?.instructionSet;
  if(selection?.schemaVersion==='AdvisorInstructionSet.v7'){
   require('./instructions').conversationInstructions.resolve(selection);
   const {text,contentHash}=await readManualDocument({version:selection.manualVersion,locale:selection.locale,id});
   return {text,metadata:{version:contentHash,locale:selection.locale,manualVersion:selection.manualVersion}};
  }
  const text=await fs.readFile(path.join(MANUAL_ROOT,nativeRelative(id)),"utf8");
  return {text,metadata:{version:crypto.createHash("sha256").update(text).digest("hex")}};
 }
 async manual(args,actor){
  const frame=await this.frame(actor);
  if(args.view==="page"){const ref=await this.resolve(args.cursor,"text-page",actor);return this.textPage(ref.value.text,ref.frame,ref.value.metadata,ref.value.offset);}
  if(args.view==="index"){const {text,metadata}=await this.manualDocument("index",actor);await this.assertFrame(frame,actor);return this.textPage(text,frame,{toolId:"index",...metadata});}
  if(!MANUAL_IDS.has(args.toolId))throw fail("ADVISOR_MANUAL_UNKNOWN","Нет такой карточки справочника.");
  if(args.toolId==="model-api"&&args.section?.startsWith("module:")){
   const instructions=require("./instructions"),id=args.section.slice(7),definition=instructions.manifest.modules.find(m=>m.id===id&&m.kind==="on-demand");
   if(!definition)throw fail("ADVISOR_MANUAL_UNKNOWN","Нет такого дополнительного модуля инструкции.");
   const text=instructions.moduleText(id,{instructionSet:actor.instructionSet??null});await this.assertFrame(frame,actor);return this.textPage(text,frame,{toolId:args.toolId,section:args.section,version:instructions.version,contentHash:instructions.hash(text)});
  }
  const document=await this.manualDocument(args.toolId,actor),{metadata}=document;
  let text=document.text;
  const headings=[...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map(match=>match[1].trim()),sections=[];let sectionBytes=0;
  for(const heading of headings){const size=Buffer.byteLength(JSON.stringify(heading),'utf8')+1;if(sectionBytes+size>1200)break;sections.push(heading);sectionBytes+=size;}
  if(args.section){const lines=text.split(/\r?\n/),start=lines.findIndex(line=>/^#{1,6}\s/.test(line)&&line.replace(/^#+\s*/,"").trim()===args.section);if(start<0)throw fail("ADVISOR_MANUAL_SECTION_UNKNOWN","Укажите точное название раздела. Разделы карточки: "+sections.join("; ")+(sections.length<headings.length?"; остальные названия видны в тексте карточки.":"."));const level=lines[start].match(/^#+/)[0].length;let end=start+1;while(end<lines.length&&!(new RegExp("^#{1,"+level+"}\\s")).test(lines[end]))end++;text=lines.slice(start,end).join("\n");}
  await this.assertFrame(frame,actor);const page=this.textPage(text,frame,{toolId:args.toolId,section:args.section||null,...metadata,...(!args.section?{sections,sectionsCoverage:{complete:sections.length===headings.length,total:headings.length}}:{})});
  // Heading navigation belongs only to the first card page, not every chunk.
  if(page.nextCursor&&!args.section){const next=this.refs.get(page.nextCursor);delete next.value.metadata.sections;delete next.value.metadata.sectionsCoverage;}
  return page;
 }
 async controlRead(args,actor){
  if(this.catalogRead.handles(args))return this.catalogRead.read(args,actor);
  const frame=await this.frame(actor);
  if(args.view==="page"){const kind=this.refs.get(args.cursor)?.kind;if(kind==="native-section-page"){const ref=await this.resolve(args.cursor,"native-section-page",actor);return this.readNativeSection(ref.value,ref.frame,actor);}if(kind==="text-page"){const ref=await this.resolve(args.cursor,"text-page",actor);return this.textPage(ref.value.text,ref.frame,ref.value.metadata,ref.value.offset);}const ref=await this.resolve(args.cursor,"center-page",actor);return this.recordPage(ref.value.records,ref.value.metadata,ref.frame,ref.value.offset);}
  if(args.view==="launch-options"){
   const session=await this.session(args.projectId,frame),adapter=this.launchAdapters[args.toolId];
   if(!adapter?.describe)return {toolId:args.toolId,projectId:args.projectId,available:false,reason:"Адресная подготовка этого инструмента ещё не подключена; чтение и управление доступны отдельно."};
   const options=await adapter.describe(args.projectId);await this.assertFrame(frame,actor);
   return {...options,operationRef:this.issue("operation",{toolId:args.toolId,projectId:args.projectId,options},frame),sourceInputRef:await this.sourceReference(actor,frame)};
  }
  if(args.view==="overview"){
   const ids=args.projectIds||frame.projects.map(p=>p.projectId),records=[],states=[];let sharedModelCapacity=null;
   for(const projectId of ids){const session=await this.session(projectId,frame),snapshot=await session.center.overview(session.id);
    const fullCoverage=snapshot.sourceCoverage,coverage=Array.isArray(fullCoverage)?fullCoverage.map(row=>({ownerType:row.ownerType,complete:row.complete,...(row.issues?.length?{issues:row.issues}:{})})):fullCoverage;
    const coverageCursor=fullCoverage?this.issue('text-page',{text:JSON.stringify(fullCoverage),metadata:{format:'json',source:'canvas-source-coverage',projectId},offset:0},frame):null;
    sharedModelCapacity=snapshot.capacity?{scope:'application',unit:'model-slots',includesCoordinator:true,...snapshot.capacity}:null;
    states.push({projectId,workload:{scope:'project',status:snapshot.aggregate.status||'unavailable',counts:snapshot.aggregate.counts||null,complete:Array.isArray(fullCoverage)?fullCoverage.every(row=>row.complete===true):null},degraded:snapshot.degraded,coverage,coverageCursor});
    for(const record of snapshot.aggregate.breakdown){const target=Object.fromEntries(IDENTITY_KEYS.filter(k=>record[k]!==undefined).map(k=>[k,record[k]]));records.push({...record,_canvasTarget:{target,sessionId:session.id}});}
    const scopeTarget={nativeKind:"execution-scope",ownerType:"execution-scope",ownerId:projectId,scope:"project",projectId,expectedSessionRevision:snapshot.sessionRevision};
    records.push({projectId,ownerType:"execution-scope",title:"Полная остановка проекта",_canvasTarget:{target:scopeTarget,sessionId:session.id}});
    records.push({projectId,ownerType:"execution-scope",title:"Пауза и продолжение очереди проекта",_canvasTarget:{target:{...scopeTarget,view:"upper-control"},sessionId:session.id}});
   }
   let globalControls={available:false,reason:'REQUESTED_PROJECT_SUBSET'};
   if(!args.projectIds){
    try{const session=await this.globalSession(frame,actor),revision=session.center.sessions.get(session.id)?.revision||1;
     for(const view of ['stop-inventory','upper-control'])records.push({projectId:null,ownerType:'execution-scope',ownerId:'global',title:view==='upper-control'?'Пауза и продолжение общей очереди приложения':'Полная остановка всех разрешённых проектов',_canvasTarget:{target:{nativeKind:'execution-scope',ownerType:'execution-scope',ownerId:'global',scope:'global',view,projectId:null,expectedSessionRevision:revision},sessionId:session.id}});
     globalControls={available:true};
    }catch(error){if(error.code!=='ADVISOR_GLOBAL_SCOPE_UNAVAILABLE')throw error;globalControls={available:false,reason:error.code};}
   }
   await this.assertFrame(frame,actor);return this.recordPage(records,{projects:states,sharedModelCapacity,globalControls},frame,0);
  }
  const ref=await this.resolve(args.targetRef,"target",actor),session=await this.targetSession(ref.value.target,ref.frame,actor);
  if(session.id!==ref.value.sessionId)throw fail("ADVISOR_REFERENCE_STALE","Сессия Центра изменилась.");
  const target={...ref.value.target};
  // Scope identities remain the same after our own command; their read fence
  // belongs to the private Center session, not to a particular native run.
  // Refresh that fence only on an explicit read, before observing new CAS data.
  if(target.nativeKind==="execution-scope")target.expectedSessionRevision=session.center.sessions.get(session.id)?.revision||target.expectedSessionRevision;
  const card=await session.center.detail(session.id,target);await this.assertFrame(ref.frame,actor);
  ref.value.target=target;
  if(args.view==="section")return this.readNativeSection({owner:ref.value,targetRef:args.targetRef,section:args.section,...(args.channel!==undefined?{channel:args.channel}:{}),...(args.reference!==undefined?{reference:args.reference}:{})},ref.frame,actor,{session,target,card});
  ref.value.observed=clone(card);ref.value.sessionRevision=card.sessionRevision||session.center.sessions.get(session.id)?.revision;
  const conditions=this.conditionChoices(ref.value.target,ref.frame);
  const conditionalWaitSupport={available:conditions.length>0,notice:conditions.length
   ?"Only the listed conditions expose a named native wait. Install the exact set_assistant_request(waitForUser=true) and verify its receipt before a launch/resume limited by that boundary; a control command alone does not install it."
   :"This target exposes no named result/review wait. Queue pause/resume and polling do not guarantee a stop before a chosen phase. Before a boundary-limited launch/resume, verify an installed matching wait on the exact owner; otherwise explain the limitation and agree a different scope first."};
  return this.textPage(JSON.stringify({...card,conditionalWaitSupport}),ref.frame,{format:"json",targetRef:args.targetRef,allowedActions:card.allowedActions||[],conditions});
 }
 async readNativeSection(request,frame,actor,prepared=null){
  const {owner,section,channel,reference,cursor,targetRef}=request;
  const session=prepared?.session||await this.targetSession(owner.target,frame,actor);
  if(session.id!==owner.sessionId)throw fail("ADVISOR_REFERENCE_STALE","Сессия Центра изменилась.");
  const target=prepared?.target||{...owner.target},card=prepared?.card||await session.center.detail(session.id,target);
  // The owner checks its source-bound cursor; it never comes from model JSON.
  // A section hash and an owner-card revision describe different snapshots.
  const result=await session.center.section(session.id,{...target,section,...(channel!==undefined?{channel}:{}),...(reference!==undefined?{reference}:{}),...(cursor!==undefined?{cursor}:{})}),after=await session.center.detail(session.id,target);
  if(JSON.stringify(card.revision)!==JSON.stringify(after.revision))throw fail('STALE_REVISION','Задача изменилась во время чтения раздела; прочитайте её заново.');
  await this.assertFrame(frame,actor);
  const output=clone(result),data=output.data;
  if(owner.target.ownerType==='idea-architect'&&section==='materials'&&reference&&data?.document?.text&&typeof data.document.sha256==='string'){
    const assertCurrent=this.commitGuard(frame,actor),manifest=await this.runtime.manifestStore.get();assertCurrent();
    const material=await this.runtime.materials.importTextSnapshot({text:data.document.text,name:reference.split('/').at(-1),projectId:owner.target.projectId,conversationEpoch:manifest.conversationEpoch,provenance:{owner:'idea-architect',workspaceId:owner.target.workspaceId||owner.target.ownerId,reference,sha256:data.document.sha256},assertCurrent});
    output.materialRef=this.issue('material',{id:material.id,projectId:material.projectId},frame);
  }
  // Only native page containers, never arbitrary records within their items.
  const containers=data&&typeof data==='object'?[data,...Object.values(data).filter(v=>v&&typeof v==='object'&&!Array.isArray(v))]:[];
  for(const value of containers)if(value.cursor!=null&&(Array.isArray(value.items)||Array.isArray(value.messages))){
   value.cursor=this.issue('native-section-page',{owner:{target:owner.target,sessionId:owner.sessionId},targetRef,section,...(channel!==undefined?{channel}:{}),...(reference!==undefined?{reference}:{}),cursor:value.cursor},frame);
  }
  return this.textPage(JSON.stringify(output),frame,{format:"json",targetRef,section});
 }
 recordPage(records,metadata,frame,offset){
  let bytes=0,end=offset;const selected=[];
  while(end<records.length){let row=records[end];const { _canvasTarget,...visible}=row;
   let n=Buffer.byteLength(JSON.stringify(visible),"utf8")+120;if(end>offset&&bytes+n>4500)break;
   if(n>4500)row=Object.fromEntries(["projectId","ownerType","ownerId","nativeKind","status","title","targetRef"].filter(k=>row[k]!==undefined).map(k=>[k,row[k]]));else row=visible;
   selected.push({...row,...(_canvasTarget?{targetRef:this.issue("target",_canvasTarget,frame)}:{})});bytes+=Math.min(n,4500);end++;
  }
  const cursor=end<records.length?this.issue("center-page",{records,metadata,offset:end},frame):null;
  const result={...metadata,records:selected,coverage:{complete:!cursor,start:offset,end,total:records.length},nextCursor:cursor};
  return wireBytes(result)<=8192?result:this.textPage(JSON.stringify(result),frame,{format:'json',source:'canvas-control-records'});
 }
 async control(args,actor){
  let dispatched=false;
  try{
  const ref=await this.resolve(args.targetRef,"target",actor);if(!ref.value.observed)throw fail("ADVISOR_CONTROL_READ_REQUIRED","Сначала прочитайте detail этой цели.");
  const authority=await require('./control-authority').authorizeControl(this.runtime,ref.value.target,actor,this,ref.frame,args.action),session=await this.targetSession(ref.value.target,ref.frame,actor),prior=ref.value.observed;
  const guard=ref.value.target.nativeKind==='execution-scope'&&ref.value.target.scope==='global'?async()=>{authority.assertCurrent();await this.assertGlobalScope(ref.frame,actor);authority.assertCurrent();}:authority.assertCurrent;
  // A replay must reach the native receipt lookup even when our own command
  // changed the revision/capabilities. The owner performs CAS for fresh intents.
  ref.value.commands||={};
  if(ref.value.commands[args.action]){dispatched=true;return await session.center.command(session.id,ref.value.commands[args.action],{assertCurrent:guard});}
  const current=await session.center.detail(session.id,ref.value.target);
  if(JSON.stringify(current.revision)!==JSON.stringify(prior.revision)||JSON.stringify(current.controlRevision)!==JSON.stringify(prior.controlRevision))throw fail("STALE_REVISION","Состояние цели изменилось; прочитайте detail заново.");
  if(!current.allowedActions?.includes(args.action))throw fail("ACTION_NOT_ALLOWED","Эта команда сейчас недоступна.");
  const request={...ref.value.target,commandId:`advisor-control-${crypto.createHash("sha256").update(authority.identity+"\0"+JSON.stringify(ref.value.target)+"\0"+args.action+"\0"+JSON.stringify(prior.controlRevision??prior.revision)).digest("hex").slice(0,48)}`,action:args.action,expectedRevision:prior.controlRevision??prior.revision,expectedSessionRevision:ref.value.sessionRevision,...(prior.controlRevision!==undefined?{expectedNativeRevision:prior.revision}:{})};
  // This binding was issued by the native owner on the preceding detail read,
  // never supplied by the model. The owner repeats its exact CAS before effect.
  if(prior.queueTarget)request.queueTarget=clone(prior.queueTarget);
  delete request.view;
  await this.assertFrame(ref.frame,actor);await guard();ref.value.commands[args.action]=request;dispatched=true;return await session.center.command(session.id,request,{assertCurrent:guard});
  }catch(error){if(!dispatched)error.nativeDispatchNotStarted=true;throw error;}
 }
 async requireHuman(actor){
  await actor?.assertCurrent?.();const id=actor?.inputId;if(!id)throw fail("ADVISOR_HUMAN_SOURCE_REQUIRED","Нужен адрес действительного поручения человека.");
  const input=(await this.runtime.textInputsStore.get()).entries.find(v=>v.id===id),event=await this.runtime.timeline.find(id);
  if(input?.origin==="event"||input?.origin==="timer"||event?.kind!=="userMessage"||event.inputMode==="system")throw fail("ADVISOR_HUMAN_SOURCE_REQUIRED","Служебное событие не является разрешением человека.");return {id,text:event.text,input};
 }
 async confirmProjectAction(actor,target,{human=null,frame=null}={}){
  try{
  const confirm=this.runtime.confirmProjectAction;if(!confirm)return null;
  const source=human||await this.requireHuman(actor),basis=frame||await this.frame(actor),guard=this.commitGuard(basis,actor);
  const project=target.projectId?basis.projects.find(item=>item.projectId===target.projectId):null;
  if(target.projectId&&!project)throw fail("ADVISOR_PROJECT_NOT_OPEN","Проект действия больше не открыт в разрешённой области.");
  guard();
  const eventId="action-confirmation:"+crypto.createHash("sha256").update(JSON.stringify([actor.requestId||null,source.id,basis.account,basis.epoch,target])).digest("hex");
  if(await this.runtime.audit.find(eventId)){guard();return eventId;}
  const accepted=await confirm({...target,project:project?.name,projects:basis.projects.map(item=>item.name),input:source.text});
  guard();
  if(accepted!==true)throw Object.assign(fail("ADVISOR_PROJECT_ACTION_NOT_CONFIRMED","Действие по этому адресу не подтверждено в Canvas."),{nativeDispatchNotStarted:true});
  await this.runtime.audit.append({eventId,kind:"action",inputMode:"system",status:"accepted",projectRefs:target.projectId?[target.projectId]:[],text:JSON.stringify({sourceId:source.id,action:target.action,projectId:target.projectId||null,targetId:target.targetId,accountGeneration:basis.account})},{assertCurrent:guard});
  guard();return eventId;
  }catch(error){error.nativeDispatchNotStarted=true;throw error;}
 }
 async requireCurrentHumanSource(reference,actor){
  if(!actor?.inputId||reference.value.id!==actor.inputId)throw fail("ADVISOR_HUMAN_SOURCE_REQUIRED","Сохранённая ссылка на прежнюю реплику не является новым поручением человека.");
  return this.requireHuman(actor);
 }
 async sourceReference(actor,frame){
  try{const source=await this.requireHuman(actor);return this.issue("human-input",{id:source.id},frame);}catch(error){if(error.code!=="ADVISOR_HUMAN_SOURCE_REQUIRED")throw error;return null;}
 }
 async contextReferences(address,actor){
  const frame=await this.frame(actor),scope=address.workItemId?{kind:"work-item",projectId:address.projectId||null,workItemId:address.workItemId}:address.projectId?{kind:"project",projectId:address.projectId,workItemId:null}:{kind:"global",projectId:null,workItemId:null};
  const policy=await this.runtime.operatingPolicy.read(address);
  const sourceInputRef=await this.sourceReference(actor,frame);
  const preparationPage=await this.runtime.workPreparation.referencePage(address,this,frame),materials=(await this.runtime.materials.list()).filter(e=>(!e.projectId||frame.projects.some(p=>p.projectId===e.projectId))&&(!address.projectId||!e.projectId||e.projectId===address.projectId)).slice(-20).map(e=>({materialRef:this.issue("material",{id:e.id,projectId:e.projectId},frame),name:e.name,kind:e.kind}));
  const requests=await this.runtime.conditionalRequests.list(address);
  return {...preparationPage,materials,requests:requests.map(e=>({requestRef:this.issue("request",{id:e.id,revision:e.requestRevision},frame),state:e.state,allowedActions:this.runtime.conditionalRequests.actions(e),text:e.text,nextDueAt:e.nextDueAt,repeat:e.repeat,waitForUser:e.waitForUser,condition:e.condition||null,installError:e.installError||null,installRetryAt:e.installRetryAt||null})),subjectRef:this.issue("subject",{scope},frame),sourceInputRef,effectivePolicy:policy.effective,policySources:policy.sources,policies:policy.entries.map(e=>({policyRef:this.issue("policy",{id:e.id,revision:e.policyRevision},frame),scope:e.scope,decisions:e.decisions,validUntil:e.validUntil,approvedRoutes:(e.approvedRoutes||[]).filter(r=>(!address.projectId||r.projectId===address.projectId)&&frame.projects.some(p=>p.projectId===r.projectId&&p.canonicalRoot===r.canonicalRoot)).map(({projectId,toolId})=>({projectId,toolId}))}))};
 }
 async contextRead(args,actor){
  if(args.cursor){
   if(args.projectId!==undefined||args.workItemId!==undefined)throw fail("ADVISOR_CONTEXT_PAGE_SCOPE","Страница уже привязана к области; передайте только cursor.");
   if(this.refs.get(args.cursor)?.kind==="preparation-page"){
    const ref=await this.resolve(args.cursor,"preparation-page",actor),{address,revision,offset}=ref.value;
    const data=await this.runtime.workPreparation.referencePage(address,this,ref.frame,{revision,offset});await this.assertFrame(ref.frame,actor);
    return this.contextPage(data,ref.frame,address);
   }
   const ref=await this.resolve(args.cursor,"text-page",actor);if(ref.value.metadata.source!=="advisor-context")throw fail("ADVISOR_CONTEXT_PAGE_SCOPE","Это страница другого источника.");
   return this.textPage(ref.value.text,ref.frame,ref.value.metadata,ref.value.offset);
  }
  const frame=await this.frame(actor),context=await this.runtime.readContext(args),references=await this.contextReferences(context.packed,actor);
  // Put the addressed native navigation first in a bounded JSON page. Large
  // historical working records must not bury the current owner's read handles.
  // The full context and its existing page/coverage contract are retained.
  const data={preparations:references.preparations,...context.packed,...references};
  await this.assertFrame(frame,actor);
  return this.contextPage(data,frame,context.packed);
 }
 contextPage(data,frame,address){
  const text=JSON.stringify(data);
  if(Buffer.byteLength(text,"utf8")<=6000&&wireBytes({...data,coverage:{complete:true},nextCursor:null})<=8192)return {...data,coverage:{complete:true},nextCursor:null};
  return this.textPage(text,frame,{source:"advisor-context",format:"json",projectId:address.projectId,workItemId:address.workItemId});
 }
 async attentionRead(args,actor){
  const frame=await this.frame(actor),page=await this.runtime.activityQueue.list({limit:args.limit||10,includeDelivered:true,projectIds:frame.projects.map(p=>p.projectId),eligible:item=>item.delivery!=="resolved"&&item.processing?.state!=="handled"});
  await this.assertFrame(frame,actor);
  return {...page,coverage:{complete:page.items.length===page.total},items:page.items.map(item=>({...item,attentionRef:this.issue("attention",{sourceId:item.sourceId},frame)}))};
 }
 async attentionAck(args,actor){
  const ref=await this.resolve(args.attentionRef,"attention",actor),event=await this.runtime.activityQueue.find(ref.value.sourceId);if(!event)throw fail("ADVISOR_ATTENTION_STALE","Событие больше не найдено.");
   if(args.outcome==="deferred"){if(args.notifyUser===false)throw fail("ADVISOR_ATTENTION_UNCONFIRMED","Отложенная обработка не может скрыть сообщение о неизвестном исходе.");return {handled:false,deferred:true,sourceId:event.sourceId};}
  const pending=(await this.runtime.documents.get("assignments")).entries.some(e=>e.kind==="assistant-preparation"&&["uncertain","dispatching"].includes(e.state)&&e.projectId===event.projectId);
  if(pending||this.runtime.uncertainToolCalls?.size)throw fail("ADVISOR_ATTENTION_UNCONFIRMED","Есть действие с неизвестным исходом; событие пока не снято с внимания.");
   await this.assertFrame(ref.frame,actor);await this.runtime.activityQueue.handled(event.sourceId,{notifyUser:args.notifyUser,inputId:actor.inputId});await this.runtime.conditionalRequests.handled(event);
   return {handled:true,sourceId:event.sourceId,humanAcceptance:false,notificationDelivered:false,...(args.notifyUser===false?{notifyUser:false}:{} )};
 }
 invalidateOwner(projectId,ownerType,ownerId){
  const invalid=new Set(),matches=target=>target?.projectId===projectId&&target.ownerType===ownerType&&(target.ownerId===ownerId||target.workspaceId===ownerId);
  let changed;do{changed=false;for(const [key,entry]of this.refs){const value=entry.value;if(matches(value.target)||matches(value.owner?.target)||invalid.has(value.targetRef)||invalid.has(value.metadata?.targetRef)){this.refs.delete(key);invalid.add(key);changed=true;}}}while(changed);return invalid.size;
 }
 dispose(){for(const session of this.sessions.values())session.center.closeSession(session.id);this.sessions.clear();this.refs.clear();}
}
module.exports={AdvisorCanvasBridge,MANUAL_IDS};
