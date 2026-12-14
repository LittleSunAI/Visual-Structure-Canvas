"use strict";

const fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto"),{EventEmitter}=require("node:events");
const {AtomicJsonStore}=require("../multi-project/atomic-json-store");
const {savedBriefText}=require('../multi-project/control-center-read-utils');
const {ToolPreferencesStore}=require("../multi-project/tool-preferences-store");
const {LoggingOperationStore}=require("./operation-store");
const {LEVELS,CATEGORIES,normalizeSettings,normalizeProfile}=require("./config");
const {scanProject,canonical,inside,sha}=require("./scanner");
const {insertPoints,removePoints,syntax}=require("./instrumenter");
const {RUNTIME}=require("./runtime-template");
const {LoggingFileAction,restoreFields}=require("./file-action");
const {sourceEnvironment}=require("./source-environment");
const {projectCommands}=require("./commands");
const now=()=>new Date().toISOString(),clone=value=>JSON.parse(JSON.stringify(value));
const error=(code,message)=>Object.assign(new Error(message),{code});
const safeId=value=>/^[a-f0-9-]{36}$/i.test(String(value||""));

const {MODEL_INSTRUCTIONS,handoff,decode}=require("./model-contract");
const {captureLoggingInstructions,loggingInstructionParts}=require("./instruction-parts");
const {InstructionCatalog}=require("../localization/instruction-catalog");
const loggingPresentation=require('./summary-presentation');

class ProjectLoggingService extends EventEmitter{
  constructor({rootForProject,modelAdapter=null,lifecycleAdapter=null,getInstructionLocale=()=>"ru"}={}){super();if(typeof rootForProject!=="function")throw new Error("rootForProject required");this.rootForProject=rootForProject;this.modelAdapter=modelAdapter;this.lifecycleAdapter=lifecycleAdapter;this.getInstructionLocale=getInstructionLocale;this.instructionCatalog=new InstructionCatalog();this.running=new Map();this.profileSerial=new Map();this.operationStore=new LoggingOperationStore((projectId,operationId)=>this.operationPath(projectId,operationId));this.preferencesStore=new ToolPreferencesStore({rootForProject:id=>this.paths(id).root,normalize:normalizeSettings,allowedKeys:Object.keys(normalizeSettings({})).filter(key=>key!=="schemaVersion")});}
  async preferences({projectId}){return this.preferencesStore.read(projectId);}
  async preferencesReadonly(projectId,options={}){return this.preferencesStore.readReadonly(projectId,options);}
  async savePreferences({projectId,changes,expectedRevision}){return this.preferencesStore.patch(projectId,changes,{expectedRevision});}
  _profileCommit(projectId,updater,{bounded=false}={}){const id=String(projectId),previous=this.profileSerial.get(id)||Promise.resolve();const operation=previous.catch(()=>{}).then(async()=>{const file=this.paths(id).profile,store=new AtomicJsonStore({filePath:file});if(bounded)await this._checkProfilePathReadonly(id);const current=bounded?await store.readBounded(null,{maxBytes:4*1024*1024}):await store.read(null);if(bounded)await this._checkProfilePathReadonly(id);const next=await updater(current);if(JSON.stringify(next)===JSON.stringify(current))return current;if(next===null){await fs.unlink(file).catch(cause=>{if(cause.code!=="ENOENT")throw cause;});return null;}if(bounded)await this._checkProfilePathReadonly(id);await store.write(next);return next;}).finally(()=>{if(this.profileSerial.get(id)===operation)this.profileSerial.delete(id);});this.profileSerial.set(id,operation);return operation;}
  _profileVersion(projectId,manifest,profile){return 'sha256:'+sha(JSON.stringify([String(projectId),require('../multi-project/model-source-permissions').physicalPath(this.paths(projectId).root),manifest,profile]));}
  _profileDisplay(projectId,manifest,profile){return profile?{...profile,profileRevision:this._profileVersion(projectId,manifest,profile)}:null;}
  async _checkProfilePathReadonly(projectId){const paths=this.paths(projectId);for(const file of [paths.root,paths.profile])try{if((await fs.lstat(file)).isSymbolicLink())throw error('LOGGING_READ_LINK','Linked runtime profile is unavailable.');}catch(cause){if(cause.code!=='ENOENT')throw cause;}}
  async manifestReadonly(projectId,{signal}={}){
    const paths=this.paths(projectId),check=async()=>{for(const file of [paths.root,paths.manifest])try{if((await fs.lstat(file)).isSymbolicLink())throw error('LOGGING_READ_LINK','Linked logging manifest is unavailable.');}catch(cause){if(cause.code!=='ENOENT')throw cause;}};
    await check();const value=await new AtomicJsonStore({filePath:paths.manifest}).readBounded(null,{maxBytes:4*1024*1024,signal});await check();
    if(value&&!(value.schemaVersion===1&&value.projectId===String(projectId)&&Array.isArray(value.points)&&Array.isArray(value.sets)))throw error('LOGGING_REGISTRY_DAMAGED','Logging manifest identity is invalid.');return value;
  }
  async profileSnapshotReadonly(projectId,{signal}={}){
    const profile=await this.runtimeProfileReadonly(projectId,{signal,maxBytes:4*1024*1024}),manifest=await this.manifestReadonly(projectId,{signal});
    if(!profile||!manifest)throw error('LOGGING_NOT_INSTALLED','Текущий профиль установленного логирования не получен.');const version=this._profileVersion(projectId,manifest,profile);
    if(version!==this._profileVersion(projectId,await this.manifestReadonly(projectId,{signal}),await this.runtimeProfileReadonly(projectId,{signal,maxBytes:4*1024*1024})))throw error('CENTER_READ_CHANGED','Профиль или состав установки изменились при чтении.');return this._profileDisplay(projectId,manifest,profile);
  }
  async replayProfileMutation(scope){
    const {request,envelope,runtime}=scope,physical=require('../multi-project/model-source-permissions').physicalPath;
    if(request?.status!=='completed')throw scope.error;
    if(request.projectId!==envelope.projectId||request.idempotencyKey!==envelope.commandId||!request.resourceClaims?.some(c=>c.domain==='logging'&&c.mode==='write'&&c.namespace==='project-baseline'&&physical(c.resourceRoot)===physical(runtime.canvasStoreRoot)))throw error('TARGET_MISMATCH','Квитанция изменения относится к другой области профиля.');
    const profile=await this.profileSnapshotReadonly(envelope.projectId);return {...profile,nativeProfileAck:{replayed:true,commandId:envelope.commandId,requestId:request.requestId,originalResultRetained:false,resultScope:'current-project-runtime-profile'}};
  }
  setModelAdapter(adapter){this.modelAdapter=adapter;}
  setQueueAdapter(adapter){this.queueAdapter=adapter;}
  setTurnRunner(runner){this.turnRunner=runner;}
  setLifecycleAdapter(adapter){this.lifecycleAdapter=adapter;}
  setReadThread(adapter){this.readThread=adapter;}
  async saveQueuedAdvisorRequest(projectId,operationId,invocationId,request){await new AtomicJsonStore({filePath:path.join(path.dirname(this.operationPath(projectId,operationId)),"advisor-requests",`${invocationId}.json`)}).write(request);}
  async resumeQueuedInvocation(receipt){
    if(!this.queueAdapter?.isNativeControl())throw error("CYCLE_LEASE_REQUIRED","Продолжение логирования требует сохранённого допуска.");
    if(["remove","rebind","reconcile"].includes(receipt.kind)){const saved=await this.queuedActionRequest(receipt);await this._scheduleDirect(saved.state,saved.request,receipt.kind);return;}
    const state=await this.operation(receipt.projectId,receipt.operationId),key=`${receipt.projectId}:${receipt.operationId}${receipt.kind==="advisor"?":advisor":""}`;
    if(this.running.has(key))throw error("LOGGING_STILL_ACTIVE","Прежний запуск ещё выполняется.");
    if(receipt.kind==="advisor"){const request=await new AtomicJsonStore({filePath:path.join(path.dirname(this.operationPath(receipt.projectId,receipt.operationId)),"advisor-requests",`${receipt.invocationId}.json`)}).read(null);if(request?.projectId!==receipt.projectId||request.operationId!==receipt.operationId)throw error("TARGET_MISMATCH","Поручение советнику изменилось.");await this._scheduleAdvisor(request,state);return;}
    if(state.executionStopProofRequired||state.generalExecutionControl&&state.generalExecutionControl.action!=='CONTINUE')throw error('EXECUTION_CONTROL_CONFLICT','Продолжение удерживается текущим намерением или доказательством остановки.');
    state.pauseRequested=false;state.stopRequested=false;state.lastError=null;state.status=state.plan?"PLANNED":"ANALYZING";await this.saveOperation(state);await this._schedule(state);
  }
  async controlQueuedInvocation(receipt,action,{immediate=false}={}){
    if(!this.queueAdapter?.isNativeControl())throw error("CYCLE_LEASE_REQUIRED","Остановка логирования требует сохранённого допуска.");
    if(["remove","rebind","reconcile"].includes(receipt.kind)){const entry=this.running.get(`${receipt.projectId}:${receipt.operationId}`);if(entry){entry.controller.abort(action);await entry.stop?.();}return;}
    if(receipt.kind!=="advisor"){const entry=this.running.get(`${receipt.projectId}:${receipt.operationId}`);if(action==="pause"&&!entry?.nativeExecuting)return;await this.control({projectId:receipt.projectId,operationId:receipt.operationId,type:action==="pause"?"pause":"stop-now"});
      if(immediate&&action==="pause")this.requestExecutionInterrupt({...receipt,reason:"application-shutdown"});
      // A queued writer never enters invoke's stop handler. Save its native
      // stopped projection before acknowledging cancellation of that invocation.
      if(action==="cancel"&&receipt.effectStopped===true&&!entry?.nativeExecuting){const state=await this.operation(receipt.projectId,receipt.operationId);state.status="STOPPED";state.stopRequested=true;await this.saveOperation(state);}return;}
    const entry=this.running.get(`${receipt.projectId}:${receipt.operationId}:advisor`);if(!entry||action==="pause"&&!entry.nativeExecuting)return;entry.controller.abort(action);await entry.stop?.();
  }
  actionRequestFile(projectId,operationId,invocationId,kind){if(!safeId(operationId)||!safeId(invocationId))throw error("LOGGING_OPERATION_INVALID","Неверная привязка прямого действия.");return kind==="reconcile"?path.join(this.paths(projectId).root,"catalog-requests",`${invocationId}.json`):path.join(path.dirname(this.operationPath(projectId,operationId)),"native-actions",`${invocationId}.json`);}
  async saveQueuedActionRequest(state,invocationId,kind,request){await new AtomicJsonStore({filePath:this.actionRequestFile(state.projectId,state.operationId,invocationId,kind)}).write({state:{projectId:state.projectId,operationId:state.operationId,projectRoot:state.projectRoot},kind,request:{...request,projectId:state.projectId,projectRoot:state.projectRoot}});}
  async queuedActionRequest(receipt){const saved=await new AtomicJsonStore({filePath:this.actionRequestFile(receipt.projectId,receipt.operationId,receipt.invocationId,receipt.kind)}).read(null);if(saved?.state?.projectId!==receipt.projectId||saved.state.operationId!==receipt.operationId||saved.kind!==receipt.kind||require("../multi-project/model-source-permissions").physicalPath(saved.state.projectRoot)!==receipt.sourceRoot)throw error("TARGET_MISMATCH","Прямое действие логирования изменилось.");return saved;}
  async catalogActionState(receipt){return (await this.queuedActionRequest(receipt)).state;}
  async directActionProjection(receipt){if(receipt.state==="cancelled")return {cancelled:true,operationId:receipt.operationId};if(receipt.kind!=="remove")return this.catalog({projectId:receipt.projectId});const state=await this.operation(receipt.projectId,receipt.operationId),journal=await new LoggingFileAction({projectRoot:state.projectRoot,storeRoot:this.paths(receipt.projectId).root,operationRoot:path.dirname(this.operationPath(receipt.projectId,receipt.operationId)),name:"remove"}).load();return journal?.phase==="COMMITTED"?journal.receipt:state;}
  async _scheduleDirect(state,request,kind){
    if(require("../multi-project/model-source-permissions").physicalPath(request.projectRoot)!==require("../multi-project/model-source-permissions").physicalPath(state.projectRoot))throw error("TARGET_MISMATCH","Прямое действие относится к другому проекту.");
    const bound={...request,projectId:state.projectId,projectRoot:state.projectRoot},invoke=(cyclePermit,nativeInvocationId)=>{
      if(kind==="remove")return this.removeSet(bound);if(kind==="rebind")return this.repairBindings(bound);
      const action=()=>this.reconcile(bound);return this.lifecycleAdapter?.run?this.lifecycleAdapter.run({projectId:state.projectId,sourceRoot:state.projectRoot,ownerId:state.operationId,operationId:state.operationId,nativeInvocationId,kind:"reconcile",cyclePermit},action):action();
    };
    const scheduled=this.queueAdapter.schedule(state,{},invoke,{kind,request:bound});scheduled.catch(()=>{});await scheduled.accepted;return {promise:scheduled};
  }
  async _queueReconcile(request){const state={projectId:String(request.projectId),operationId:crypto.randomUUID(),projectRoot:request.projectRoot},scheduled=await this._scheduleDirect(state,request,"reconcile");return scheduled.promise;}
  _turnSummary(turn){if(!turn)return null;const {attemptId,threadId,turnId,status,startedAt,completedAt,model,reasoningEffort,lastError,profileSource}=turn;return {attemptId,threadId,turnId,status,startedAt,completedAt,model,reasoningEffort,lastError,profileSource,preview:String(turn.rawText||"").slice(0,240)};}
  async viewOperation(projectId,operationId){
    const state=await this.operation(projectId,operationId),{loggingCatalog,modelTurns,inventory,...view}=state;
    return {...view,summaryCaption:loggingPresentation.read(state),lastErrorCaption:loggingPresentation.errorCaption(state.lastError),
      chat:state.chat.slice(-100),chatLimited:state.chat.length>100,
      inventory:inventory?{inspected:inventory.inspected,files:inventory.files.map(file=>({path:file.path})),unsupported:inventory.unsupported}:null,
      modelTurns:Object.fromEntries(Object.entries(modelTurns||{}).map(([role,turn])=>[role,{...this._turnSummary(turn),history:(turn.history||[]).map(item=>this._turnSummary(item))}]))};
  }
  async conversations({projectId,operationId}){const state=await this.operation(projectId,operationId),groups=new Map();for(const [role,current] of Object.entries(state.modelTurns||{}))for(const turn of [...current.history||[],current]){if(!turn.threadId)continue;let group=groups.get(turn.threadId);if(!group){group={threadId:turn.threadId,role,attempts:[]};groups.set(turn.threadId,group);}group.attempts.push(this._turnSummary(turn));}return [...groups.values()].map(group=>({...group,latest:group.attempts.at(-1)}));}
  async conversation({projectId,operationId,threadId}){
    const state=await this.operation(projectId,operationId),turns=[];for(const current of Object.values(state.modelTurns||{}))for(const turn of [...current.history||[],current])if(turn.threadId===threadId)turns.push(turn);
    if(!turns.length)throw error("LOGGING_THREAD_NOT_OWNED","Чат не принадлежит этому запуску логирования.");
    const messages=[];for(const turn of turns){if(turn.messages?.length)messages.push(...turn.messages);else{if(turn.requestText)messages.push({role:"user",text:turn.requestText});if(turn.rawText)messages.push({role:"assistant",text:turn.rawText});}}let source="saved",notice=null;
    if(this.readThread)try{const read=await this.readThread(threadId);if(Array.isArray(read?.messages)){messages.splice(0,messages.length,...read.messages);source="thread";}}catch(cause){notice=`История сервера недоступна; показаны сохранённые сообщения. ${cause.message}`;}
    return {projectId:String(projectId),operationId,threadId,messages,source,notice};
  }
  async history({projectId,operationId}){const state=await this.operation(projectId,operationId),actions=[];for(const name of ["apply","remove","legacy-return","rebind"]){const action=new LoggingFileAction({projectRoot:state.projectRoot,storeRoot:this.paths(projectId).root,operationRoot:path.dirname(this.operationPath(projectId,operationId)),name}),record=await action.load();if(record)actions.push({name,phase:record.phase,preparedAt:record.preparedAt,committedAt:record.committedAt,restoredAt:record.restoredAt,files:record.entries.map(item=>({path:item.relative,area:item.area,started:item.started,written:item.written})),receipt:record.receipt});}return {projectId:String(projectId),operationId,actions,verification:state.verification,rollback:state.rollback,settings:state.settings};}
  _readonlyFileAction(projectId,operationId,name){if(!['apply','remove','legacy-return','rebind'].includes(name))throw error('TARGET_MISMATCH','Unknown native file action.');return new LoggingFileAction({projectRoot:null,storeRoot:this.paths(projectId).root,operationRoot:path.dirname(this.operationPath(projectId,operationId)),name});}
  async historyReadonly(projectId,operationId,{signal}={}){
    const actions=[],files=[],issues=[],revisions=[];
    for(const name of ['apply','remove','legacy-return','rebind'])try{const record=await this._readonlyFileAction(projectId,operationId,name).loadReadonly({signal});revisions.push([name,record?.sourceRevision??null]);if(!record)continue;const v=record.value;actions.push({id:v.id,name,phase:v.phase,preparedAt:v.preparedAt,committedAt:v.committedAt,restoredAt:v.restoredAt,fileCount:v.entries.length,sourceRevision:record.sourceRevision,receipt:v.receipt??null});
      for(const [index,entry]of v.entries.entries())files.push({action:name,journalId:v.id,index,path:entry.relative,area:entry.area,kind:entry.kind,started:entry.started===true,written:entry.written===true,...Object.fromEntries(['before','after'].map(side=>[side,entry[side]===null?{exists:false}:{exists:true,hash:'sha256:'+entry[side+'Hash'],reference:`logging-file:${name}:${v.id}:${index}:${side}`}]))});
    }catch(cause){if(signal?.aborted||['CENTER_READ_CHANGED','CENTER_READ_LIMIT'].includes(cause.code))throw cause;issues.push({action:name,code:cause.code||'LOGGING_FILE_ACTION_UNAVAILABLE'});revisions.push([name,'unavailable',cause.code]);}
    return {actions,files,sourceRevision:require('../multi-project/control-center-read-utils').savedRevision(revisions),coverage:{complete:issues.length===0,issues}};
  }
  async fileVersionReadonly(projectId,operationId,{reference,expectedDocumentHash,signal}={}){
    const match=typeof reference==='string'&&reference.match(/^logging-file:(apply|remove|legacy-return|rebind):([a-f0-9-]{36}):(0|[1-9][0-9]*):(before|after)$/i);if(!match)throw error('TARGET_MISMATCH','Invalid native file action reference.');
    return this._readonlyFileAction(projectId,operationId,match[1]).readVersionReadonly({journalId:match[2],index:Number(match[3]),version:match[4],expectedHash:expectedDocumentHash,signal});
  }
  async source({projectId,projectRoot,catalogId}){const catalog=await this.catalog({projectId}),record=catalog.records.find(item=>item.catalogId===catalogId);if(!record)throw error("LOGGING_CATALOG_ENTRY_MISSING","Запись каталога не найдена.");const file=await require("./file-action").bounded(projectRoot,record.path);if((await fs.stat(file)).size>1024*1024)throw error("LOGGING_SOURCE_LIMIT","Файл больше 1 МиБ; используйте редактор проекта.");return {path:record.path,line:record.line,text:await fs.readFile(file,"utf8")};}
  async catalog({projectId}){return new AtomicJsonStore({filePath:path.join(this.paths(projectId).root,"catalog.json")}).read({schemaVersion:1,projectId:String(projectId),records:[],coverage:null});}
  reconcile(request){if(this.queueAdapter&&!this.queueAdapter.isNativeControl())return this._queueReconcile(request);this.catalogSerial||=new Map();const key=String(request.projectId),previous=this.catalogSerial.get(key)||Promise.resolve(),pending=previous.catch(()=>{}).then(()=>this._reconcile(request)).finally(()=>{if(this.catalogSerial.get(key)===pending)this.catalogSerial.delete(key);});this.catalogSerial.set(key,pending);return pending;}
  async _reconcile({projectId,projectRoot,includePaths=[]}){
    const {discover,updateCatalog}=require("./catalog"),paths=this.paths(projectId),previous=await this.catalog({projectId}),issues=[];let manifest;
    try{manifest=await this.manifest(projectId);}catch(cause){issues.push({kind:"manifest",message:cause.message});manifest={points:[],sets:[],runtime:null};}
    const evidence=await require('./recovery-manifest').recoveryManifest({projectId,projectRoot,storeRoot:paths.root});issues.push(...evidence.issues);
    const currentIds=new Set(manifest.points.map(point=>point.pointId)),recovered=(evidence.manifest?.points||[]).filter(point=>!currentIds.has(point.pointId)),known={...manifest,points:[...manifest.points,...recovered]};
    const found=await discover(projectRoot,{storeRoot:paths.root,includePaths,manifest:known});
    for(const row of found.records)if(recovered.some(point=>point.pointId===row.pointId)&&row.ownership==='canvas'){row.state='unregistered';row.recoveryProof=evidence.proof;}
    if(recovered.length)issues.push({kind:'registry',message:'Есть сохранённые сведения о прежних точках. Подтверждённые находки можно отдельно вернуть в список; исходники и сбор при сверке не меняются.'});
    try{const profile=await new AtomicJsonStore({filePath:paths.profile}).read(null);if(manifest.points.length&&!profile)issues.push({kind:"profile",message:"Профиль управляемых точек отсутствует."});}catch(cause){issues.push({kind:"profile",message:cause.message});}
    if(manifest.runtime)try{const file=await require("./file-action").bounded(projectRoot,manifest.runtime.path),text=await fs.readFile(file,"utf8");if(sha(text)!==manifest.runtime.hash)issues.push({kind:"runtime",message:"Управляемый runtime изменён."});}catch(cause){issues.push({kind:"runtime",message:cause.message});}
    if(manifest.runtime)try{const config=JSON.parse(await fs.readFile(await require('./file-action').bounded(projectRoot,manifest.runtime.configPath||'__vsc_logging__/config.json'),'utf8'));if(config.schemaVersion!==1||config.projectId!==String(projectId)||path.resolve(config.profilePath)!==path.resolve(paths.profile)||path.resolve(config.eventsRoot)!==path.resolve(paths.events))issues.push({kind:'config',message:'Параметры runtime не совпадают с владельцем проекта.'});}catch(cause){issues.push({kind:'config',message:cause.message});}
    const selected=relative=>!includePaths.length||includePaths.some(scope=>relative===scope||relative.startsWith(scope+"/"));
    for(const point of manifest.points)if(!found.records.some(record=>record.pointId===point.pointId))found.records.push({...point,catalogId:previous.records.find(record=>record.pointId===point.pointId)?.catalogId,source:point.origin?.source||"Canvas",ownership:"canvas",confidence:"confirmed",kind:point.kind||"function-entry",description:point.name,state:selected(point.path)&&!found.uninspected.some(item=>item.path===point.path)?"missing":"uninspected",callText:"",convertible:false});
    const result=updateCatalog(previous,found.records,{projectId,inspectedPaths:found.inspectedPaths,uninspected:found.uninspected,includePaths,full:includePaths.length===0});result.issues=issues;
    const events=await this.events({projectId,limit:1});if(events.corruptLines||events.errors.length)result.issues.push({kind:"events",message:`Журнал частично повреждён: ${events.corruptLines} строк, ${events.errors.length} ошибок чтения.`});
    await new AtomicJsonStore({filePath:path.join(paths.root,"catalog.json")}).write(result);this.emit("changed",{projectId:String(projectId),catalog:true});return result;
  }
  setCodeMapService(service){this.codeMapService=service;}
  async repairBindings({projectId,projectRoot,catalogIds=[]}){
    if(this.queueAdapter&&!this.queueAdapter.isNativeControl()){
      const catalog=await this.catalog({projectId}),selected=catalog.records.filter(value=>catalogIds.includes(value.catalogId)),evidence=await require("./recovery-manifest").recoveryManifest({projectId,projectRoot,storeRoot:this.paths(projectId).root});let manifest;try{manifest=await this.manifest(projectId);}catch(_){manifest=evidence.manifest;}
      const point=(manifest?.points||[]).find(value=>selected.some(row=>row.pointId===value.pointId))||(evidence.manifest?.points||[]).find(value=>selected.some(row=>row.pointId===value.pointId)),operationId=point?.setIds?.[0];if(!operationId)throw error("LOGGING_REPAIR_UNCONFIRMED","Нет подтверждённого владельца выбранных привязок.");
      const state=await this.operation(projectId,operationId),scheduled=await this._scheduleDirect(state,{projectId,projectRoot,catalogIds},"rebind");return scheduled.promise;
    }
    const catalog=await this.catalog({projectId}),chosen=catalog.records.filter(row=>catalogIds.includes(row.catalogId));
    if(!chosen.length)throw error('LOGGING_REPAIR_EMPTY','Выберите подтверждённые перемещённые точки.');
    const paths=this.paths(projectId),evidence=await require('./recovery-manifest').recoveryManifest({projectId,projectRoot,storeRoot:paths.root});let manifest;try{manifest=await this.manifest(projectId);}catch(_){manifest={schemaVersion:1,projectId:String(projectId),revision:0,points:[],sets:[],runtime:null};}
    const points=chosen.map(row=>manifest.points.find(point=>point.pointId===row.pointId)||evidence.manifest?.points.find(point=>point.pointId===row.pointId)),operationId=points[0]?.setIds?.[0];
    if(!operationId||points.some(point=>!point))throw error('LOGGING_REPAIR_UNCONFIRMED','Нет подтверждения принадлежности для этой привязки.');
    const key=`${projectId}:${operationId}`;if(this.running.has(key))throw error('LOGGING_STILL_ACTIVE','Дождитесь текущего действия.');
    const entry={controller:new AbortController(),state:null,promise:null};this.running.set(key,entry);
    entry.promise=(async()=>{try{const state=await this.operation(projectId,operationId);entry.state=state;const action=async()=>{await this._withResources(state,entry,async()=>{
      const before=await fs.readFile(paths.manifest,'utf8').catch(cause=>{if(cause.code==='ENOENT')return null;throw cause;});let current,damaged=false;try{current=await this.manifest(projectId);}catch(_){damaged=true;current={schemaVersion:1,projectId:String(projectId),revision:0,points:[],sets:[],runtime:null};}
      const known={...current,points:[...current.points,...points.filter(point=>!current.points.some(row=>row.pointId===point.pointId))]},fresh=await require('./catalog').discover(projectRoot,{storeRoot:paths.root,manifest:known}),next=clone(current);
      const runtime=current.runtime||evidence.manifest?.runtime;if(!runtime||sha(await fs.readFile(await require('./file-action').bounded(projectRoot,runtime.path),'utf8'))!==runtime.hash)throw error('LOGGING_REPAIR_RUNTIME','Runtime отсутствует или изменён; принадлежность не подтверждена.');
      next.runtime=clone(runtime);
      if(fresh.uninspected.some(item=>/\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/.test(item.path)))throw error('LOGGING_REPAIR_INCOMPLETE','Не все JavaScript-источники обследованы; уникальность UUID не подтверждена.');
      for(const row of chosen){const matches=fresh.records.filter(item=>item.pointId===row.pointId),point=known.points.find(item=>item.pointId===row.pointId);if(matches.length!==1||matches[0].ownership!=='canvas'||!['matched','moved'].includes(matches[0].state)||!point)throw error('LOGGING_REPAIR_UNCONFIRMED','Точка изменилась или неоднозначна. Сверьте каталог заново.');const updated={...clone(point),path:matches[0].path,statementLine:matches[0].line},existing=next.points.find(item=>item.pointId===point.pointId);if(existing)Object.assign(existing,updated);else next.points.push(updated);
        for(const setId of point.setIds||[]){let set=next.sets.find(item=>item.setId===setId);if(!set){const saved=evidence.manifest?.sets.find(item=>item.setId===setId);if(!saved)throw error('LOGGING_REPAIR_UNCONFIRMED','Квитанция добавления отсутствует.');set={...clone(saved),pointIds:[]};next.sets.push(set);}set.pointIds=[...new Set([...(set.pointIds||[]),point.pointId])];}}
      next.revision=Number(current.revision||0)+1;const action=new LoggingFileAction({projectRoot,storeRoot:paths.root,operationRoot:path.dirname(this.operationPath(projectId,operationId)),name:'rebind'});
      const pending=await action.load();if(pending&&!['COMMITTED','ROLLED_BACK'].includes(pending.phase))await this._restoreFileAction(projectId,action);
      if(before!==await fs.readFile(paths.manifest,'utf8').catch(cause=>{if(cause.code==='ENOENT')return null;throw cause;}))throw error('LOGGING_SOURCE_CHANGED','Реестр изменился; повторите сверку.');
      if(entry.controller.signal.aborted)throw error('LOGGING_STOPPED','Обновление привязки остановлено.');await action.prepare([{area:'store',kind:damaged?'registry-recovery':'manifest',relative:'manifest.json',before,after:JSON.stringify(next,null,2)+'\n'}],{pointIds:chosen.map(row=>row.pointId)});await action.apply({beforeCommit:()=>({rebound:chosen.length})});
    });return await this.reconcile({projectId,projectRoot});};return await (this.lifecycleAdapter?.run?this.lifecycleAdapter.run({projectId,ownerId:operationId,operationId,kind:'project-logging-rebind',signal:entry.controller.signal,onLeaseLost:()=>entry.controller.abort('admission-lost')},action):action());}finally{this.running.delete(key);}})();return entry.promise;
  }
  paths(projectId){const root=path.resolve(this.rootForProject(String(projectId)));return {root,manifest:path.join(root,"manifest.json"),profile:path.join(root,"profile.json"),operations:path.join(root,"operations"),events:path.join(root,"events")};}
  operationPath(projectId,operationId){if(!safeId(operationId))throw error("LOGGING_OPERATION_INVALID","Некорректный идентификатор операции.");return path.join(this.paths(projectId).operations,operationId,"state.json");}
  async operationReadonly(projectId,operationId,options={}){
    const paths=this.paths(projectId),file=this.operationPath(projectId,operationId),relative=path.relative(paths.root,file);
    const check=async()=>{let current=paths.root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink())throw error('LOGGING_READ_LINK','Linked logging source is unavailable.');}catch(cause){if(cause.code!=='ENOENT')throw cause;}}};
    await check();const value=await this.operationStore.readReadonly(projectId,operationId,options);await check();return value;
  }
  async operationsReadonly(projectId,{afterId=null,limit=30,maxEntries=5000,signal}={}){
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>10000)throw new TypeError('Invalid logging page budget.');if(afterId!==null&&!safeId(afterId))throw error('LOGGING_OPERATION_INVALID','Invalid logging cursor.');
    const paths=this.paths(projectId),names=[],issues=[];let handle,limited=false;
    try{for(const target of [paths.root,paths.operations])if((await fs.lstat(target)).isSymbolicLink())throw error('LOGGING_READ_LINK','Linked logging store is unavailable.');handle=await fs.opendir(paths.operations);}catch(cause){if(cause.code==='ENOENT')return {records:[],nextCursor:null,coverage:{complete:true,storeAbsent:true}};throw cause;}
    try{let entry,scanned=0;while((entry=await handle.read())){signal?.throwIfAborted();if(++scanned>maxEntries){limited=true;break;}if(entry.isSymbolicLink()){issues.push({code:'LOGGING_OPERATION_LINK'});continue;}if(entry.isDirectory()&&safeId(entry.name))names.push(entry.name);}}finally{await handle.close();}
    const available=names.sort().filter(name=>afterId===null||name>afterId),records=[];
    for(const operationId of available.slice(0,limit)){signal?.throwIfAborted();try{const state=await this.operationReadonly(projectId,operationId,{signal});if(!state)throw error('LOGGING_OPERATION_NOT_FOUND','Listed logging operation is absent.');records.push({projectId:state.projectId,operationId:state.operationId,status:state.status,stage:state.stage,revision:state.revision,overviewBrief:{binding:{projectId:state.projectId,ownerType:'project-logging',nativeKind:'logging-operation',ownerId:state.operationId,revision:state.revision},operationKind:'logging-install',preset:state.settings?.preset??null,scopeKind:state.settings?.scopeKind??null,selectedPaths:state.settings?.scopeKind==='selected'&&Array.isArray(state.settings.includePaths)?state.settings.includePaths.slice(0,2).map(value=>savedBriefText(value,120)):[],assignment:null,work:[],outcome:savedBriefText(state.summary,320),outcomePresentation:require('./summary-presentation').read(state),savedOnly:true,partial:false},createdAt:state.createdAt,updatedAt:state.updatedAt,completedAt:state.completedAt,summary:typeof state.summary==='string'?state.summary:null});}catch(cause){if(signal?.aborted)throw cause;issues.push({operationId,code:'LOGGING_OPERATION_UNAVAILABLE'});}}
    return {records,nextCursor:!limited&&available.length>limit?available[limit-1]:null,coverage:{complete:!limited&&!issues.length,directoryLimited:limited,issues}};
  }
  async manifest(projectId){const value=await new AtomicJsonStore({filePath:this.paths(projectId).manifest}).read({schemaVersion:1,projectId:String(projectId),revision:0,points:[],sets:[],runtime:null});if(!value||value.schemaVersion!==1||value.projectId!==String(projectId)||!Array.isArray(value.points)||!Array.isArray(value.sets))throw error('LOGGING_REGISTRY_DAMAGED','Реестр точек повреждён или принадлежит другому проекту. Исходный файл сохранён.');return value;}
  async operation(projectId,operationId){const state=await this.operationStore.read(projectId,operationId);if(!state)throw error("LOGGING_OPERATION_NOT_FOUND","Операция логирования не найдена.");return state;}
  async saveOperation(state){const saved=await this.operationStore.save(state);this.emit("changed",{projectId:saved.projectId,operationId:saved.operationId,status:saved.status,revision:saved.revision});return saved;}
  _adoptExecution(state){
    const active=this.running.get(`${state.projectId}:${state.operationId}`)?.state;
    if(active)this.operationStore.adoptFields(active,state,['pauseRequested','stopRequested','executionStopProofRequired','generalExecutionControl','generalExecutionReceipts','status']);
    this.emit('changed',{projectId:state.projectId,operationId:state.operationId,status:state.status,revision:state.revision});
  }
  async commitExecutionControl(projectId,operationId,request,{beforeCommit,sourceQueueRevision,centerBinding=null}={}){
    const result=await this.operationStore.commit(projectId,operationId,async current=>{
      await this.operationReadonly(projectId,operationId,{maxBytes:4*1024*1024});
      const accepted=require('./execution-control').apply(current,request);
      if(centerBinding){
        const revision=require('../multi-project/control-center-read-utils').savedRevision;
        if(accepted.replayed&&revision(accepted.receipt.centerBinding)!==revision(centerBinding))throw error('EXECUTION_CONTROL_CONFLICT','Native Center binding differs from the accepted intent.');
        if(!accepted.replayed){accepted.receipt.centerBinding=structuredClone(centerBinding);accepted.state.generalExecutionReceipts=require('../multi-project/bounded-control-receipts').retainNativeControlReceipts(accepted.state.generalExecutionReceipts);}
      }
      if(accepted.replayed)return {value:{receipt:accepted.receipt,replayed:true}};
      await beforeCommit?.();if(sourceQueueRevision){const revision=sourceQueueRevision();if(!Number.isSafeInteger(revision)||revision<0)throw Error('Invalid native queue revision.');accepted.receipt.sourceQueueRevision=revision;accepted.state.generalExecutionControl.sourceQueueRevision=revision;}
      accepted.state.generalExecutionReceipts=require('../multi-project/bounded-control-receipts').retainNativeControlReceipts(accepted.state.generalExecutionReceipts);return {next:accepted.state,value:{receipt:accepted.receipt,replayed:false}};
    });this._adoptExecution(result.state);return result.value;
  }
  async confirmExecutionResume(projectId,operationId,{revision,commandId,beforeCommit}={}){
    const result=await this.operationStore.commit(projectId,operationId,async current=>{
      if(typeof beforeCommit!=='function')throw error('NATIVE_STOP_UNCONFIRMED','Продолжение требует доказанной остановки владельцев.');
      if(current.generalExecutionControl?.revision!==revision||current.generalExecutionControl.commandId!==commandId||current.generalExecutionControl.action!=='CONTINUE'||current.accountSwitchPending||current.lastError?.nativeEffectUnknown)throw error('EXECUTION_CONTROL_CONFLICT','Продолжение заменено новым намерением.');
      await beforeCommit();return {next:{...current,executionStopProofRequired:false,pauseRequested:false,stopRequested:false}};
    });this._adoptExecution(result.state);return result.state;
  }
  requestExecutionInterrupt({projectId,operationId,reason="general-interrupt"}){
    const active=this.running.get(`${projectId}:${operationId}`);if(!active?.nativeExecuting)return;
    active.controller.abort(reason);void Promise.resolve().then(()=>active.stop?.()).catch(cause=>this.emit('control-diagnostic',{projectId,operationId,code:cause.code||'NATIVE_INTERRUPT_UNCONFIRMED'}));
  }
  async overview({projectId,projectRoot}){
    const paths=this.paths(projectId),issues=[];
    let manifest={points:[],sets:[]},profile=null;
    try{manifest=await this.manifest(projectId);}catch(cause){issues.push({kind:"manifest",message:cause.message});}
    try{profile=await new AtomicJsonStore({filePath:paths.profile}).read(null);}catch(cause){issues.push({kind:"profile",message:cause.message});}
    const {operations,categories,unavailable}=await this.operationSummaries(projectId);
    if(unavailable)issues.push({kind:"operations",message:`Не удалось прочитать добавления: ${unavailable}.`});
    const eventFiles=await fs.readdir(paths.events).catch(()=>[]);
    const knownCategories=[...new Set([...manifest.points.map(point=>point.category),...categories])];
    return {projectId,projectRoot,manifest,profile:this._profileDisplay(projectId,manifest,profile),issues,operations,
      operationsComplete:unavailable===0,knownCategories,eventFiles:eventFiles.length,storeRoot:paths.root};
  }
  async operationSummaries(projectId){
    const paths=this.paths(projectId);
    let entries;
    try{
      for(const directory of [paths.root,paths.operations]){
        if((await fs.lstat(directory)).isSymbolicLink())throw error('LOGGING_READ_LINK','Каталог добавлений недоступен.');
      }
      entries=await fs.readdir(paths.operations,{withFileTypes:true});
    }catch(cause){
      return {operations:[],categories:[],unavailable:cause.code==='ENOENT'?0:1};
    }
    this.operationSummaryCache??=new Map();
    const prior=this.operationSummaryCache.get(projectId)||new Map(),next=new Map();
    const ids=entries.filter(entry=>safeId(entry.name)&&(entry.isDirectory()||entry.isSymbolicLink())).map(entry=>entry.name);
    const operations=[],categories=new Set();
    let unavailable=0;
    for(let offset=0;offset<ids.length;offset+=8){
      const rows=await Promise.all(ids.slice(offset,offset+8).map(async id=>{
        const file=this.operationPath(projectId,id);
        const fingerprint=async()=>{
          if((await fs.lstat(path.dirname(file))).isSymbolicLink())return null;
          const stat=await fs.lstat(file);
          return stat.isFile()?JSON.stringify([stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs]):null;
        };
        try{
          const key=await fingerprint();
          if(!key)return null;
          const cached=prior.get(id);
          if(cached?.key===key)return cached;
          const state=await this.operationReadonly(projectId,id,{maxBytes:4*1024*1024});
          if(!state||key!==await fingerprint())return null;
          const {operationId,status,createdAt,updatedAt,completedAt,title,summary}=state;
          return {key,operation:{operationId,status,createdAt,updatedAt,completedAt,title,summary:savedBriefText(summary,320)},
            categories:[...new Set((state.plan?.candidates||[]).map(point=>point.category))]};
        }catch(_){return null;}
      }));
      for(const row of rows){
        if(!row){unavailable++;continue;}
        next.set(row.operation.operationId,row);
        operations.push(row.operation);
        for(const category of row.categories)categories.add(category);
      }
    }
    this.operationSummaryCache.delete(projectId);
    this.operationSummaryCache.set(projectId,next);
    if(this.operationSummaryCache.size>8)this.operationSummaryCache.delete(this.operationSummaryCache.keys().next().value);
    const time=value=>Date.parse(value)||0;
    operations.sort((a,b)=>time(b.createdAt)-time(a.createdAt)||String(b.operationId).localeCompare(String(a.operationId)));
    return {operations,categories,unavailable};
  }
  async start({projectId,projectRoot,settings={},brief=""},{operationId:preparedId=null,assistantCreation=null,assertCurrent}={}){const root=await canonical(projectRoot),store=await canonical(this.paths(projectId).root);if(root===store)throw error("LOGGING_STORAGE_OVERLAP","Каталог данных совпадает с проектом.");const normalized=normalizeSettings(settings);if(normalized.scopeKind==='selected'&&!normalized.includePaths.some(value=>String(value).trim()))throw error('LOGGING_SCOPE_EMPTY','Выберите файл или папку для логирования. Пустая область не заменяется всем проектом.');const operationId=preparedId||crypto.randomUUID();if(!safeId(operationId)||preparedId&&(!assistantCreation||typeof assertCurrent!=="function"))throw error("LOGGING_PREPARATION_INVALID","Подготовленный запуск требует native адрес и проверку текущего поручения.");
    const existing=preparedId?await this.operationStore.readReadonly(projectId,operationId,{maxBytes:4*1024*1024}):null;
    const instructionSet=existing?existing.instructionSet||null:captureLoggingInstructions(this.getInstructionLocale(),this.instructionCatalog);
    let state={schemaVersion:1,projectId:String(projectId),projectRoot:root,operationId,settings:normalized,
...(instructionSet?{instructionSet,instructionSetHash:instructionSet.hash}:{}),...(assistantCreation?{assistantCreation:clone(assistantCreation),assistantBrief:String(brief)}:{}),status:"ANALYZING",phase:"inventory",revision:0,createdAt:now(),updatedAt:now(),completedAt:null,summary:"",inventory:null,plan:null,review:null,verification:null,chat:[],lastError:null,progress:{done:0,total:0},pauseRequested:false,stopRequested:false};if(assistantCreation){
    assertCurrent();const saved=await this.operationStore.createInitial(state,{assertCurrent});state=saved.state;
    const same=require("node:util").isDeepStrictEqual;
    if(!same(state.assistantCreation,assistantCreation)||!same(state.settings,normalized)||state.projectRoot!==root||state.assistantBrief!==String(brief))throw error("LOGGING_PREPARATION_CONFLICT","Native операция отличается от подготовленного поручения.");
    if(!saved.created&&(state.revision!==1||state.status!=="ANALYZING"||state.phase!=="inventory"||state.inventory||state.plan||state.pauseRequested||state.stopRequested||state.accountSwitchPending||state.executionStopProofRequired||state.generalExecutionControl||Object.keys(state.modelTurns||{}).length))throw error("LOGGING_PREPARATION_UNCONFIRMED","Сохранённая операция уже менялась; начальный запуск не повторён.");
    await this._schedule(state,{assertCurrent,initialInvocationId:assistantCreation.invocationId});
  }else{await fs.mkdir(path.dirname(this.operationPath(projectId,operationId)),{recursive:true});await this.saveOperation(state);await this._schedule(state);}return clone(state);}
  async advancePreparedApply(request,options){return require('./assistant-stage').advance(this,request,options);}
  async _schedule(state,{assertCurrent,initialInvocationId=null,commandIdentity=null}={}){
    const key=`${state.projectId}:${state.operationId}`;if(this.running.has(key))return;
    const controller=new AbortController(),entry={controller,stop:null,promise:null,state,nativeExecuting:false};this.running.set(key,entry);
    const invoke=async(cyclePermit=null,nativeInvocationId=crypto.randomUUID())=>{entry.nativeInvocationId=nativeInvocationId;entry.nativeExecuting=true;try{const action=()=>this._run(state,entry);return await (this.lifecycleAdapter?.run?this.lifecycleAdapter.run({projectId:state.projectId,sourceRoot:state.projectRoot,ownerId:state.operationId,operationId:state.operationId,nativeInvocationId,kind:"writer",cyclePermit,signal:controller.signal,onLeaseLost:()=>controller.abort("admission-lost")},action):action());}
      catch(cause){const closing=controller.signal.reason==="application-shutdown"&&state.pauseRequested&&!state.stopRequested;const technical=(closing||["LOGGING_PAUSED","usage_limit_exceeded","ADMISSION_GENERATION_CHANGED","PROVIDER_ACCESS_BLOCKED","ADMISSION_CLOSED"].includes(cause.code))&&!cause.nativeEffectUnknown;state.status=technical?"PAUSED":state.stopRequested||controller.signal.aborted?"STOPPED":"FAILED";state.lastError=technical||state.status==="STOPPED"&&!cause.nativeEffectUnknown?null:{code:cause.code||"LOGGING_FAILED",message:cause.message||String(cause),nativeEffectUnknown:cause.nativeEffectUnknown===true};await this.saveOperation(state);throw cause;}
      finally{entry.nativeExecuting=false;}};
    const scheduled=this.queueAdapter?this.queueAdapter.schedule(state,entry,invoke,{assertCurrent,initialInvocationId,commandIdentity}):invoke();entry.promise=scheduled.catch(()=>{}).finally(()=>{if(this.running.get(key)===entry)this.running.delete(key);});await scheduled.accepted;
  }
  async control({projectId,operationId,type,accountCheckpoint=false}){const controlled=await this.queueAdapter?.controlOperation({projectId,operationId,type,accountCheckpoint});if(controlled)return controlled;const stored=await this.operation(projectId,operationId),active=this.running.get(`${projectId}:${operationId}`),state=active?.state||stored;if(type==="pause"){state.pauseRequested=true;await this.saveOperation(state);return state;}if(type==="stop-now"){state.stopRequested=true;if(!accountCheckpoint){state.accountSwitchPending=false;const advisorState=this.running.get(`${projectId}:${operationId}:advisor`)?.state;if(advisorState)advisorState.accountSwitchPending=false;}await this.saveOperation(state);active?.controller.abort("user-stop");try{await active?.stop?.();}catch(_){}const advisor=this.running.get(`${projectId}:${operationId}:advisor`);if(advisor){advisor.controller.abort("user-stop");try{await advisor.stop?.();}catch(_){}}return state;}if(type==="resume"){if(active)throw error("LOGGING_STILL_ACTIVE","Дождитесь подтверждения остановки текущего хода.");if(!["PAUSED","STOPPED","FAILED"].includes(state.status))throw error("LOGGING_NOT_PAUSED","Эту операцию нельзя продолжить сейчас.");state.pauseRequested=false;state.stopRequested=false;state.lastError=null;state.status=state.plan?"PLANNED":"ANALYZING";await this.saveOperation(state);await this._schedule(state);return state;}if(type==="verify"){if(!state.receipt?.installed||!["UNVERIFIED","FAILED","STOPPED"].includes(state.status))throw error("LOGGING_NOT_VERIFIABLE","Нет сохранённой установки для повторной проверки.");if(active)throw error("LOGGING_STILL_ACTIVE","Проверка ещё выполняется.");state.verificationRetry=crypto.randomUUID();state.verification=null;state.lastError=null;state.stopRequested=false;state.pauseRequested=false;state.status="PLANNED";await this.saveOperation(state);await this._schedule(state);return state;}if(type==="apply"){if(state.status!=="REVIEWING")throw error("LOGGING_NOT_REVIEWING","План ещё не готов к применению.");state.applyApproved=true;state.status="PLANNED";await this.saveOperation(state);await this._schedule(state);return state;}throw error("LOGGING_COMMAND_INVALID","Неизвестная команда логирования.");}
  async checkpointForAccountSwitch({projectId,operationId}){
    const key=`${projectId}:${operationId}`,entries=[this.running.get(key),this.running.get(key+":advisor")].filter(Boolean),before=await this.operation(projectId,operationId);
    if(!entries.length)return {resumable:before.accountSwitchPending===true,projectId:String(projectId),operationId:String(operationId)};
    before.accountSwitchPending=true;for(const active of entries)if(active.state)active.state.accountSwitchPending=true;
    await this.saveOperation(before);await this.control({projectId,operationId,type:"stop-now",accountCheckpoint:true});await Promise.allSettled(entries.map(active=>active.promise));
    return {resumable:true,projectId:String(projectId),operationId:String(operationId)};
  }
  async resumeAfterAccountSwitch({projectId,operationId}){
    const key=`${projectId}:${operationId}`,state=await this.operation(projectId,operationId);
    if(this.running.has(key)||this.running.has(key+":advisor")||state.accountSwitchPending!==true)return state;
    state.accountSwitchPending=false;
    if(state.pauseRequested){await this.saveOperation(state);return state;}
    state.stopRequested=false;await this.saveOperation(state);
    if(state.pendingAdvisor?.status==="interrupted")await this.advisorMessage({projectId,operationId,...state.pendingAdvisor});
    if(["STOPPED","PAUSED","FAILED"].includes(state.status))return this.control({projectId,operationId,type:"resume"});return this.operation(projectId,operationId);
  }
  async _checkpoint(state,nextPhase){
    const result=await this.operationStore.commit(state.projectId,state.operationId,current=>{
      const stopped=Boolean(current.stopRequested),paused=Boolean(current.pauseRequested||current.executionStopProofRequired);
      return {next:{...current,...(!stopped&&!paused?{phase:nextPhase}:{}),status:stopped?'STOPPED':paused?'PAUSED':nextPhase==='apply'?'APPLYING':nextPhase==='verify'?'VERIFYING':'ANALYZING'},value:{stopped,paused}};
    });this.operationStore.adoptFields(state,result.state,['pauseRequested','stopRequested','executionStopProofRequired','generalExecutionControl','generalExecutionReceipts','status','phase']);this._adoptExecution(result.state);
    if(result.value.stopped)throw error('LOGGING_STOPPED','Операция остановлена.');return !result.value.paused;
  }
  async _run(state,entry){const {projectId,projectRoot,settings}=state,paths=this.paths(projectId);if(!state.loggingCatalog){if(!await this._checkpoint(state,"reconcile"))return;state.loggingCatalog=await this.reconcile({projectId,projectRoot,includePaths:settings.reconcileBeforeStart||settings.scopeKind!=="selected"?[]:settings.includePaths});await this.saveOperation(state);}if(!state.inventory){if(!await this._checkpoint(state,"inventory"))return;const inventory=await scanProject(projectRoot,{storeRoot:paths.root,includePaths:settings.scopeKind==="selected"?settings.includePaths:[]});state.inventory={...inventory,files:inventory.files.map(file=>({...file,symbols:file.symbols.slice(0,1000)}))};state.progress={done:inventory.inspected,total:inventory.inspected};require('./summary-presentation').assign(state,'inventory',{files:inventory.files.length,excluded:inventory.unsupported.length});await this.saveOperation(state);}
    if(!state.plan){if(!await this._checkpoint(state,"catalog"))return;const inventory=state.inventory,manifest=await this.manifest(projectId),input={settings,existingLogs:state.loggingCatalog.records.filter(row=>state.inventory.files.some(file=>file.path===row.path)),catalogIssues:state.loggingCatalog.issues,inventory:{files:inventory.files.map(file=>({path:file.path,extension:file.extension,symbols:file.symbols})),unsupported:inventory.unsupported},installed:manifest.points.map(point=>({path:point.path,name:point.name,line:point.line,category:point.category}))};const analysis=await this._model(state,"loggingAnalyzer",input,entry);const plan=this._validatePlan(state,analysis,manifest);state.plan=plan;if(analysis.summary){state.summary=analysis.summary;delete state.summaryPresentation;}else require('./summary-presentation').assign(state,'prepared',{points:plan.candidates.length});await this.saveOperation(state);}
    if(!state.plan.candidates.some(item=>item.status==="READY")){await this._finishEmpty(state);return;}
    if(!state.review){if(!await this._checkpoint(state,"review"))return;const review=await this._model(state,"loggingPlanReviewer",{settings,inventory:state.inventory,plan:state.plan},entry),rejected=new Map((review.rejected||[]).map(item=>[item.pointId||`${item.path}:${item.name}:${item.line}`,item.reason]));for(const candidate of state.plan.candidates){const reason=rejected.get(candidate.pointId)||rejected.get(`${candidate.path}:${candidate.name}:${candidate.line}`);if(reason){candidate.status="REJECTED";candidate.reason=reason;}}state.review={summary:review.summary||"",warnings:Array.isArray(review.warnings)?review.warnings:[]};await this.saveOperation(state);}
    if(!state.plan.candidates.some(item=>item.status==="READY")){await this._finishEmpty(state);return;}
    if(settings.reviewBeforeApply&&!state.applyApproved){state.status="REVIEWING";state.phase="review";await this.saveOperation(state);return;}
    if(!state.receipt){if(!await this._checkpoint(state,"apply"))return;state.receipt=await this._apply(state,entry);await this.saveOperation(state);}const receipt=state.receipt;if(!receipt.installed){await this._finishEmpty(state);return;}
    if(!await this._checkpoint(state,"verify"))return;
    try{
      const verificationEvidence=await this._appliedEvidence(state,receipt);
      if(!verificationEvidence.allFilesMatch)throw error("LOGGING_VERIFICATION_EVIDENCE_MISMATCH","Фактические файлы не совпадают с квитанцией.");
      const modelResult=await this._model(state,"loggingVerifier",{settings,plan:state.plan,receipt,verificationEvidence,retry:state.verificationRetry||null},entry),finalEvidence=await this._appliedEvidence(state,receipt);
      if(!finalEvidence.allFilesMatch)throw error("LOGGING_VERIFICATION_EVIDENCE_MISMATCH","Файлы изменились во время независимой проверки.");
      state.verification={...modelResult,evidenceConfirmedAt:finalEvidence.capturedAt};await this.saveOperation(state);
      if(modelResult.verdict==="FAIL")throw error("LOGGING_VERIFICATION_FAILED",modelResult.summary||"Доказанная ошибка установки.");
      if(modelResult.verdict!=="PASS"){state.status="UNVERIFIED";state.phase="verify";state.outcome="evidence-gap";require('./summary-presentation').assign(state,'evidenceGap',{});await this.saveOperation(state);return;}
    }catch(cause){
      if(cause.code==="LOGGING_VERIFICATION_FAILED"){try{state.rollback=await this._rollbackApplied(state,entry);state.receipt=null;await this.saveOperation(state);}catch(recovery){throw error("LOGGING_RECOVERY_CONFLICT",`Возврат не завершён: ${recovery.message}. Исходная ошибка: ${cause.message}`);}throw cause;}
      if(entry.controller.signal.aborted)throw cause;
      state.status="UNVERIFIED";state.phase="verify";state.outcome="evidence-gap";state.lastError={code:cause.code||"LOGGING_VERIFICATION_UNAVAILABLE",message:cause.message};require('./summary-presentation').assign(state,'verificationIncomplete',{});await this.saveOperation(state);return;
    }
    await this._activateConfirmed(state,entry);
    try{state.loggingCatalog=await this.reconcile({projectId,projectRoot,includePaths:settings.scopeKind==="selected"?settings.includePaths:[]});}catch(cause){state.catalogError={code:cause.code||"LOGGING_CATALOG_FAILED",message:cause.message};state.review.warnings.push(`Каталог не обновился: ${cause.message}`);}
    if(this.codeMapService)try{await this.codeMapService.scan(projectRoot);}catch(cause){state.review.warnings.push(`Карта кода не обновилась: ${cause.message}`);}
    state.status="COMPLETED";state.phase="complete";state.completedAt=now();state.outcome=state.plan.skipped.length||state.plan.candidates.some(item=>item.status!=="READY")?"partial":"installed";
    require('./summary-presentation').assign(state,'installed',{points:receipt.installed});await this.saveOperation(state);
  }
  async _finishEmpty(state){state.status="COMPLETED";state.phase="complete";state.completedAt=now();state.outcome="empty";require('./summary-presentation').assign(state,'empty',{});await this.saveOperation(state);}
  async _activateConfirmed(state,entry){
    if(!state.receipt?.pendingPointIds?.length)return;
    await this._profileCommit(state.projectId,current=>{
      if(!current)return current;const rules={...current.pointRules};
      for(const id of state.receipt.pendingPointIds)if(rules[id]==="off"&&current.pointRuleEdits?.[id]===state.receipt.guardEdits?.[id])delete rules[id];
      return {...current,pointRules:rules,updatedAt:now()};
    });
  }
  async _model(state,role,payload,entry){
    if(state.assistantBrief)payload={...payload,userRequest:state.assistantBrief};
    if(role==='loggingAdvisor'&&!payload.materials?.length&&!payload.materialHistory?.length){payload={...payload};delete payload.materials;delete payload.materialHistory;}
    if(!this.modelAdapter?.run)throw error("LOGGING_MODEL_UNAVAILABLE","Модель для анализа логирования не подключена.");
    if(entry.controller.signal.aborted)throw error("LOGGING_STOPPED","Ход остановлен до отправки.");
    if(role!=="loggingAdvisor"&&state.pauseRequested)throw error("LOGGING_PAUSED","Логирование приостановлено перед следующим модельным ходом.");
    state.modelTurns||={};const fingerprint=clone(payload);if(fingerprint.verificationEvidence)delete fingerprint.verificationEvidence.capturedAt;
    const inputHash=sha(JSON.stringify(fingerprint)),previous=state.modelTurns[role],sameInput=previous?.inputHash===inputHash;
    const instructionSet=state.instructionSet||null,instructionSetHash=instructionSet?.hash||null;
    if((state.instructionSetHash??null)!==instructionSetHash||previous&&(previous.instructionSetHash??null)!==instructionSetHash){
      throw error("LOGGING_INSTRUCTION_CHANGED","Закреплённая инструкция логирования не соответствует этому запуску.");
    }
    if(sameInput&&previous.output){
      loggingInstructionParts(instructionSet);
      return previous.output;
    }
    const threadId=(sameInput||(role==="loggingAdvisor"||role==="loggingVerifier"))?previous?.threadId||null:null,attemptId=crypto.randomUUID();
    const history=clone(previous?.history||[]);if(previous&&!history.some(item=>item.attemptId===previous.attemptId))history.push({...previous,history:undefined});
    const turn={attemptId,inputHash,threadId,turnId:null,status:"running",startedAt:now(),model:state.settings.roleProfiles?.[role]?.model||null,reasoningEffort:state.settings.roleProfiles?.[role]?.reasoningEffort||null,history,...(instructionSetHash?{instructionSetHash}:{})};state.modelTurns[role]=turn;entry.stop=null;
    const bind=async patch=>{Object.assign(state.modelTurns[role],patch);await this.saveOperation(state);Object.assign(turn,state.modelTurns[role]);};
    await bind({requestText:handoff(role,payload,instructionSet)});
    try{
      const request={projectId:state.projectId,projectRoot:state.projectRoot,operationId:state.operationId,role,inputHash,settings:state.settings,payload,requestText:turn.requestText,instructionSet,threadId,signal:entry.controller.signal,onThreadSelected:value=>bind({threadId:value}),onStarted:value=>bind({threadId:value.threadId,turnId:value.turnId}),registerStop:fn=>{entry.stop=fn;if(entry.controller.signal.aborted)void Promise.resolve(fn()).catch(()=>{});}};
      let result;entry.modelPending=true;try{result=this.turnRunner?await this.turnRunner.run(request,bindings=>this.modelAdapter.run({...request,...bindings})):await this.modelAdapter.run(request);}finally{entry.modelPending=false;}
      const parsed=decode(role,result,payload);
      await bind({rawText:parsed.text,messages:Array.isArray(result?.messages)?result.messages:[],activities:Array.isArray(result?.activities)?result.activities:[],threadId:result?.threadId||turn.threadId,turnId:result?.turnId||turn.turnId,model:result?.modelId||turn.model,reasoningEffort:result?.reasoningEffort||turn.reasoningEffort,instructionDelivery:result?.instructionDelivery||null,...(result?.usage?{usage:clone(result.usage)}:{}),profileSource:result?.modelId?"actual":"configured",completedAt:now()});
      if(entry.controller.signal.aborted)throw error("LOGGING_STOPPED","Ход остановлен до принятия результата.");
      if(!parsed.usable)throw error("LOGGING_MODEL_UNCLEAR",parsed.reason||"Ответ сохранён, но действие не определено.");
      await bind({status:"completed",output:parsed.output});return parsed.output;
    }catch(cause){await bind({status:entry.controller.signal.aborted?"interrupted":"failed",lastError:{code:cause.code||"LOGGING_MODEL_FAILED",message:cause.message||String(cause)},completedAt:now()});throw cause;}finally{entry.stop=null;}
  }
  async _appliedEvidence(state,receipt){const paths=this.paths(state.projectId),files=[];for(const change of receipt.changes||[]){const target=await require("./file-action").bounded(state.projectRoot,change.relative),relative=path.relative(state.projectRoot,target);if(relative.startsWith("..")||path.isAbsolute(relative))throw error("LOGGING_PATH_ESCAPE",`Файл ${change.relative} выходит за границы проекта.`);const content=await fs.readFile(target).catch(cause=>cause.code==="ENOENT"?null:Promise.reject(cause)),actualHash=content===null?null:sha(content);files.push({relative:change.relative,exists:content!==null,expectedHash:change.after,actualHash,matchesExpected:content!==null&&actualHash===change.after});}const appliedManifest=await this.manifest(state.projectId),appliedProfile=await new AtomicJsonStore({filePath:paths.profile}).read(null),operationSet=appliedManifest.sets.find(item=>item.setId===state.operationId)||null,operationPointIds=new Set(operationSet?.pointIds||[]),points=appliedManifest.points.filter(point=>operationPointIds.has(point.pointId));return {stage:"installed-before-product-run",capturedAt:now(),runtimeEventsRequired:false,runtimeEventsReason:"Продукт после установки ещё не запускался; динамические события проверяются отдельным продуктовым прогоном.",allFilesMatch:files.every(item=>item.matchesExpected),files,appliedManifest:{revision:appliedManifest.revision,runtime:appliedManifest.runtime,set:operationSet,points,uniquePointIds:new Set(points.map(point=>point.pointId)).size===points.length},appliedProfile};}
  _validatePlan(state,analysis,manifest){const files=new Map(state.inventory.files.map(file=>[file.path,file])),installed=new Set(manifest.points.map(point=>`${point.path}:${point.name}`)),candidates=[],skipped=[];for(const raw of analysis.assignments||[]){const file=files.get(String(raw.path)),symbol=file?.symbols.find(item=>item.name===raw.name&&item.line===raw.line);if(!symbol){skipped.push({path:raw.path,name:raw.name,reason:"Якорь не найден в инвентаре."});continue;}if(state.loggingCatalog?.records.some(row=>row.path===file.path&&row.pointId&&["unregistered","changed","duplicate"].includes(row.state))){skipped.push({path:file.path,name:symbol.name,reason:"Прежние управляемые точки требуют сверки реестра; новое добавление сюда пропущено."});continue;}const category=String(raw.category),level=Object.hasOwn(LEVELS,raw.level)?raw.level:symbol.level,desired=state.settings.perCategory[category]||state.settings.level,selected=state.settings.categoryMode==="all"?!state.settings.excludedCategories.includes(category):state.settings.categories.includes(category);if(!selected||LEVELS[level]>LEVELS[desired])continue;const key=`${file.path}:${symbol.name}:${symbol.line}`;if(installed.has(`${file.path}:${symbol.name}`)){skipped.push({path:file.path,name:symbol.name,reason:"Точка уже установлена."});continue;}if(candidates.some(item=>`${item.path}:${item.name}:${item.line}`===key))continue;if([".ts",".tsx",".mts",".cts",".jsx"].includes(file.extension)){skipped.push({path:file.path,name:symbol.name,reason:"Для этого стека не подтверждён автономный runtime; автоматическая вставка отключена."});continue;}candidates.push({pointId:crypto.randomUUID(),path:file.path,name:symbol.name,line:symbol.line,params:symbol.params||[],category,level,requiredLevel:LEVELS[level],reason:String(raw.reason||""),status:"READY",fileHash:file.hash});}for(const raw of analysis.conversions||[]){
    const record=state.loggingCatalog?.records.find(item=>item.catalogId===raw.catalogId),file=record&&files.get(record.path),category=String(raw.category||"domain"),level=Object.hasOwn(LEVELS,raw.level)?raw.level:"normal",desired=state.settings.perCategory[category]||state.settings.level,selected=state.settings.categoryMode==="all"?!state.settings.excludedCategories.includes(category):state.settings.categories.includes(category);
    if(!record||!file){skipped.push({path:record?.path||"",reason:"Выбранный прежний лог не найден в области установки."});continue;}
    if(!state.settings.convertExisting||state.settings.conversionIds.length&&!state.settings.conversionIds.includes(record.catalogId)){skipped.push({path:record.path,name:record.description,reason:"Перевод этого прежнего лога не выбран."});continue;}
    if(!record.convertible||!["found","matched","moved"].includes(record.state)){skipped.push({path:record.path,name:record.description,reason:record.conversionReason||"Способ перевода не подтверждён или привязка неоднозначна."});continue;}
    if(!selected||LEVELS[level]>LEVELS[desired])continue;
    if(candidates.some(point=>point.origin?.catalogId===record.catalogId))continue;
    candidates.push({pointId:crypto.randomUUID(),path:record.path,name:record.caller||record.description,line:record.line,category,level,requiredLevel:LEVELS[level],reason:String(raw.reason||""),status:"READY",kind:"converted-console",fileHash:record.fileHash,origin:{source:record.source,ownership:record.ownership,catalogId:record.catalogId,start:record.start,end:record.end,method:record.method,callText:record.callText}});
  }
  return {schemaVersion:1,revision:1,candidates,skipped,unsupported:state.inventory.unsupported,modelUnsupported:analysis.unsupported||[]};}
  async _restoreFileAction(projectId,action){return action.rollback({restoreEntry:async(item,before,after)=>{if(item.kind!=="profile")return false;await this._profileCommit(projectId,current=>restoreFields(current,before===null?null:JSON.parse(before),after===null?null:JSON.parse(after)));return true;}});}
  async _withResources(state,entry,action){const context={projectId:state.projectId,ownerId:entry.ownerId||state.operationId,operationId:state.operationId,signal:entry.controller.signal,onLeaseLost:()=>entry.controller.abort("resource-lease-lost")};return this.lifecycleAdapter?.mutate?this.lifecycleAdapter.mutate(context,action):action();}
  async _apply(state,entry){return this._withResources(state,entry,()=>this._applyFiles(state,entry));}
  async _applyFiles(state,entry){
  const {projectId,projectRoot,operationId}=state,paths=this.paths(projectId),operationRoot=path.dirname(this.operationPath(projectId,operationId));
  const action=new LoggingFileAction({projectRoot,storeRoot:paths.root,operationRoot,name:"apply"});
  const pending=await action.load();
  if(pending?.phase==="COMMITTED"){if(!pending.receipt)throw error("LOGGING_RECOVERY_CONFLICT","Сохранённый результат действия отсутствует.");return pending.receipt;}
  if(pending&&pending.phase!=="ROLLED_BACK")await this._restoreFileAction(projectId,action);
  const manifest=await this.manifest(projectId);let ready=state.plan.candidates.filter(item=>item.status==="READY");
  if(!ready.length)return {installed:0,files:[],changes:[],checks:[],message:"Нет безопасных новых точек."};
  const changes=[],grouped=new Map();
  for(const point of ready){if(!grouped.has(point.path))grouped.set(point.path,[]);grouped.get(point.path).push(point);}
  for(const [relative,points] of grouped){
    const real=await canonical(path.resolve(projectRoot,relative));if(!inside(projectRoot,real))throw error("LOGGING_PATH_ESCAPE",`Файл ${relative} выходит за границы проекта.`);
    const before=await fs.readFile(real,"utf8");if(sha(before)!==points[0].fileHash)throw error("LOGGING_SOURCE_CHANGED",`Файл ${relative} изменился после анализа.`);
    const environment=await sourceEnvironment(projectRoot,relative,before);
    const skip=reason=>{for(const point of points){point.status="SKIPPED";point.reason=reason;state.plan.skipped.push({path:point.path,name:point.name,reason});}};
    if(!environment.supported){skip(environment.reason);continue;}
    try{changes.push({relative,before,after:insertPoints(before,relative,points,{moduleKind:environment.moduleKind})});}catch(cause){if(cause.code!=="LOGGING_RUNTIME_BINDING_CONFLICT")throw cause;skip(cause.message);}
  }
  ready=ready.filter(point=>point.status==="READY");if(!ready.length)return {installed:0,files:[],changes:[],checks:[],message:"Нет безопасных новых точек в подтверждённой среде."};
  for(const relative of ["__vsc_logging__/runtime.cjs","__vsc_logging__/config.json"])if(!inside(projectRoot,await canonical(path.join(projectRoot,relative))))throw error("LOGGING_PATH_ESCAPE","Служебный каталог выходит за границы проекта.");
  const runtimeFile=path.join(projectRoot,"__vsc_logging__/runtime.cjs"),configFile=path.join(projectRoot,"__vsc_logging__/config.json");
  const read=file=>fs.readFile(file,"utf8").catch(cause=>cause.code==="ENOENT"?null:Promise.reject(cause));
  const existingRuntime=await read(runtimeFile);
  if(existingRuntime&&!manifest.runtime)throw error('LOGGING_RUNTIME_CONFLICT','Runtime существует без подтверждённого владения в реестре. Сначала сверьте прежние логи.');
  if(existingRuntime&&(!existingRuntime.includes("VSC-MANAGED-LOGGING-RUNTIME:v1")||manifest.runtime?.hash&&sha(existingRuntime)!==manifest.runtime.hash))throw error("LOGGING_RUNTIME_CONFLICT","Служебный runtime занят или изменён вне Canvas.");
  if(existingRuntime!==RUNTIME)changes.push({relative:"__vsc_logging__/runtime.cjs",before:existingRuntime,after:RUNTIME});
  const existingConfig=await read(configFile);let savedConfig=null;if(existingConfig)try{savedConfig=JSON.parse(existingConfig);if(savedConfig.schemaVersion!==1||savedConfig.projectId!==projectId||path.resolve(savedConfig.profilePath)!==path.resolve(paths.profile)||path.resolve(savedConfig.eventsRoot)!==path.resolve(paths.events))throw Error("Другой владелец runtime");}catch(cause){throw error("LOGGING_RUNTIME_CONFLICT",`Служебный конфиг изменён: ${cause.message}. Исходный файл сохранён.`);}const config={schemaVersion:1,projectId,profilePath:paths.profile,eventsRoot:paths.events};
  if(existingConfig&&!manifest.runtime)throw error("LOGGING_RUNTIME_CONFLICT","Служебный конфиг существует без управляемого реестра.");
  changes.push({relative:"__vsc_logging__/config.json",before:existingConfig,after:JSON.stringify({...savedConfig,...config},null,2)+"\n"});
  for(const change of changes)if(/\.(?:js|cjs|mjs)$/.test(change.relative))syntax(change.after,change.relative);
  const baseline=await this._checks(projectRoot,entry.controller.signal);
  const previousProfile=await new AtomicJsonStore({filePath:paths.profile}).read(null);
  const installed=[...clone(manifest.points),...ready.map(point=>({pointId:point.pointId,path:point.path,name:point.name,line:point.line,statementLine:point.statementLine,category:point.category,level:point.level,requiredLevel:point.requiredLevel,kind:point.kind||"function-entry",origin:point.origin||null,setIds:[operationId]}))];
  for(const change of changes.filter(item=>grouped.has(item.relative))){const rows=require('./catalog').analyzeCalls(change.after,change.relative,{points:installed});for(const row of rows){const point=installed.find(item=>item.pointId===row.pointId);if(point)point.statementLine=row.line;}}
  const categories=[...new Set(installed.map(point=>point.category))],maxLevel=Object.keys(LEVELS).find(key=>LEVELS[key]===Math.max(...installed.map(point=>point.requiredLevel)))||"essential";
  const oldCategories=new Set(manifest.points.map(point=>point.category)),newCategories=categories.filter(category=>!oldCategories.has(category));
  const profile=normalizeProfile(previousProfile?{...previousProfile,categories:[...new Set([...(previousProfile.categories||[]),...newCategories])]}:{enabled:true,activeLevel:state.settings.level,categories,perCategory:state.settings.perCategory,maxPerMinute:600,pointRules:{}},{maxLevel,categories});
  const pendingPointIds=ready.map(item=>item.pointId),guardEdits={...profile.pointRuleEdits};for(const id of pendingPointIds)profile.pointRules[id]="off";
  const nextManifest={...manifest,revision:Number(manifest.revision||0)+1,points:installed,sets:[...manifest.sets,{setId:operationId,createdAt:now(),pointIds:ready.map(item=>item.pointId),settings:state.settings}],runtime:{path:"__vsc_logging__/runtime.cjs",hash:sha(RUNTIME),configPath:"__vsc_logging__/config.json"}};
  const dataChanges=[{area:"store",kind:"profile",relative:"profile.json",before:await read(paths.profile),after:JSON.stringify(profile,null,2)+"\n"},{area:"store",kind:"manifest",relative:"manifest.json",before:await read(paths.manifest),after:JSON.stringify(nextManifest,null,2)+"\n"}];
  if(JSON.stringify(previousProfile)!==JSON.stringify(dataChanges[0].before===null?null:JSON.parse(dataChanges[0].before))||JSON.stringify(manifest)!==JSON.stringify(await this.manifest(projectId)))throw error("LOGGING_SOURCE_CHANGED","Профиль или реестр изменился перед подготовкой записи.");
  // Old receipts retain these conventional backup files for compatibility.
  await fs.mkdir(path.join(operationRoot,"backup"),{recursive:true});
  for(let index=0;index<changes.length;index++)if(changes[index].before!==null)await fs.writeFile(path.join(operationRoot,"backup",`${index}.bin`),changes[index].before,"utf8");
  await new AtomicJsonStore({filePath:path.join(operationRoot,"before-manifest.json")}).write(manifest);
  await new AtomicJsonStore({filePath:path.join(operationRoot,"before-profile.json")}).write(previousProfile);
  await action.prepare([...changes,...dataChanges],{operationId,pointIds:ready.map(item=>item.pointId)});
  try{return await action.apply({
    writeEntry:async(item,before,after)=>{if(state.stopRequested||entry.controller.signal.aborted)throw error("LOGGING_STOPPED","Остановка до применения следующего файла.");if(item.kind!=="profile")return false;await this._profileCommit(projectId,async current=>{if(JSON.stringify(current)!==JSON.stringify(before===null?null:JSON.parse(before)))throw error("LOGGING_SOURCE_CHANGED","Профиль изменился при установке.");await action.markStarted(item);return JSON.parse(after);});return true;},
    onWritten:(item,done)=>this.emit("progress",{projectId,operationId,phase:"apply",done,total:changes.length+dataChanges.length,path:item.relative}),
    beforeCommit:async()=>{const checks=await this._checks(projectRoot,entry.controller.signal);if(checks.some((item,index)=>(item.outcome==="failed"||!item.outcome&&item.code!==0)&&baseline[index]?.code===0))throw error("LOGGING_CHECK_REGRESSION","Проверка проекта после вставки стала неуспешной.");return {installed:ready.length,pendingPointIds,guardEdits,files:changes.map(item=>item.relative),changes:changes.map(item=>({relative:item.relative,before:item.before===null?null:sha(item.before),after:sha(item.after)})),baseline,checks,profile,manifestRevision:nextManifest.revision};}
  });}catch(cause){try{await this._restoreFileAction(projectId,action);}catch(recovery){throw error("LOGGING_RECOVERY_CONFLICT",`${recovery.message}. Исходная ошибка: ${cause.message}`);}throw cause;}
}
  async _rollbackApplied(state,entry={controller:new AbortController()}){return this._withResources(state,entry,()=>this._rollbackFiles(state));}
  async _rollbackFiles(state){
    const paths=this.paths(state.projectId),operationRoot=path.dirname(this.operationPath(state.projectId,state.operationId)),receipt=state.receipt;
    const action=new LoggingFileAction({projectRoot:state.projectRoot,storeRoot:paths.root,operationRoot,name:"apply"});if(await action.load())return this._restoreFileAction(state.projectId,action);
    const legacy=new LoggingFileAction({projectRoot:state.projectRoot,storeRoot:paths.root,operationRoot,name:"legacy-return"}),pending=await legacy.load();
    if(pending?.phase==="COMMITTED"){if(!pending.receipt)throw error("LOGGING_RECOVERY_CONFLICT","Сохранённый результат возврата отсутствует.");return pending.receipt;}
    if(pending&&pending.phase!=="ROLLED_BACK")await this._restoreFileAction(state.projectId,legacy);
    if(!receipt?.changes?.length)return {restored:0};
    const manifest=await this.manifest(state.projectId);if(manifest.revision!==receipt.manifestRevision)throw error("LOGGING_RECOVERY_CONFLICT","Реестр изменился после операции.");
    const {bounded}=require("./file-action"),beforeManifest=await bounded(paths.root,path.relative(paths.root,path.join(operationRoot,"before-manifest.json"))),beforeProfile=await bounded(paths.root,path.relative(paths.root,path.join(operationRoot,"before-profile.json")));
    const originalManifest=await new AtomicJsonStore({filePath:beforeManifest}).read(null),originalProfile=await new AtomicJsonStore({filePath:beforeProfile}).read(null);
    if(!originalManifest)throw error("LOGGING_RECOVERY_CONFLICT","Резервный реестр не найден.");
    const changes=[];
    for(let index=0;index<receipt.changes.length;index++){
      const change=receipt.changes[index],target=await bounded(state.projectRoot,change.relative),current=await fs.readFile(target,"utf8").catch(cause=>cause.code==="ENOENT"?null:Promise.reject(cause));
      if(current===null||sha(current)!==change.after)throw error("LOGGING_RECOVERY_CONFLICT",`Файл ${change.relative} изменился после установки.`);
      const backup=change.before===null?null:await fs.readFile(await bounded(paths.root,path.relative(paths.root,path.join(operationRoot,"backup",`${index}.bin`))),"utf8");
      if(backup!==null&&sha(backup)!==change.before)throw error("LOGGING_RECOVERY_CONFLICT",`Резервная версия ${change.relative} повреждена.`);
      changes.push({relative:change.relative,before:current,after:backup});
    }
    const data=[{area:"store",kind:"manifest",relative:"manifest.json",before:await fs.readFile(paths.manifest,"utf8"),after:JSON.stringify(originalManifest,null,2)+"\n"}];
    const currentProfile=await new AtomicJsonStore({filePath:paths.profile}).read(null),nextProfile=JSON.stringify(currentProfile)===JSON.stringify(receipt.profile)?originalProfile:currentProfile;
    const rawProfile=await fs.readFile(paths.profile,"utf8").catch(cause=>cause.code==="ENOENT"?null:Promise.reject(cause));
    data.push({area:"store",kind:"profile",relative:"profile.json",before:rawProfile,after:nextProfile===null?null:JSON.stringify(nextProfile,null,2)+"\n"});
    await legacy.prepare([...changes,...data]);
    try{await legacy.apply({writeEntry:async(item,before,after)=>{if(item.kind!=="profile")return false;await this._profileCommit(state.projectId,async current=>{if(JSON.stringify(current)!==JSON.stringify(before===null?null:JSON.parse(before)))throw error("LOGGING_SOURCE_CHANGED","Профиль изменился при возврате.");await legacy.markStarted(item);return after===null?null:JSON.parse(after);});return true;},beforeCommit:async()=>({restored:changes.length})});}catch(cause){await this._restoreFileAction(state.projectId,legacy);throw cause;}
    return {restored:changes.length};
  }
  async _checks(root,signal){return projectCommands(root,signal);}
  async updateProfile({projectId,patch,expectedRevision}){
    if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(k=>!['enabled','activeLevel','categories','perCategory','maxPerMinute','pointRules','runtimeLimits'].includes(k)))throw error('LOGGING_PROFILE_PATCH_INVALID','Недопустимые поля изменения профиля.');
    const own=k=>Object.hasOwn(patch,k),map=(v,predicate)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.entries(v).every(([key,value])=>predicate(key,value)),positive=v=>typeof v==='number'&&Number.isFinite(v)&&v>0;
    if(Buffer.byteLength(JSON.stringify(patch))>1024*1024||own('enabled')&&typeof patch.enabled!=='boolean'||own('activeLevel')&&!Object.hasOwn(LEVELS,patch.activeLevel)||own('categories')&&(!Array.isArray(patch.categories)||!patch.categories.every(v=>typeof v==='string'))||own('maxPerMinute')&&!positive(patch.maxPerMinute)||own('perCategory')&&!map(patch.perCategory,(_k,v)=>v===null||Object.hasOwn(LEVELS,v))||own('pointRules')&&!map(patch.pointRules,(_k,v)=>['all','off','changes','summary'].includes(v))||own('runtimeLimits')&&!map(patch.runtimeLimits,(k,v)=>Object.hasOwn(require('./runtime-limits').DEFAULT_LIMITS,k)&&positive(v)))throw error('LOGGING_PROFILE_PATCH_INVALID','Недопустимое значение настройки профиля.');
    if(expectedRevision!==undefined&&(typeof expectedRevision!=='string'||!/^sha256:[a-f0-9]{64}$/.test(expectedRevision)))throw error('LOGGING_PROFILE_REVISION_INVALID','Откройте профиль заново: версия не получена.');let manifest,display;
    await this._profileCommit(projectId,async current=>{
      if(!current)throw error('LOGGING_NOT_INSTALLED','Логирование ещё не установлено.');if(expectedRevision!==undefined&&JSON.stringify(current)!==JSON.stringify(await this.runtimeProfileReadonly(projectId,{maxBytes:4*1024*1024})))throw error('CENTER_READ_CHANGED','Профиль изменился до применения.');manifest=expectedRevision===undefined?await this.manifest(projectId):await this.manifestReadonly(projectId);if(!manifest)throw error('LOGGING_REGISTRY_DAMAGED','Состав установки не получен.');
      if(expectedRevision!==undefined&&expectedRevision!==this._profileVersion(projectId,manifest,current))throw error('LOGGING_PROFILE_REVISION_MISMATCH','Профиль или состав установки уже изменились. Обновите сведения перед применением.');
      if(current.editRevision!==undefined&&(!Number.isSafeInteger(current.editRevision)||current.editRevision<0||current.editRevision===Number.MAX_SAFE_INTEGER))throw error('LOGGING_PROFILE_REVISION_INVALID','Версия изменений профиля повреждена.');
      const points=new Set(manifest.points.map(p=>p.pointId));if(Object.keys(patch.pointRules||{}).some(id=>!points.has(id)))throw error('TARGET_MISMATCH','Правило относится к отсутствующей точке установки.');
      const installed={maxLevel:Object.keys(LEVELS).find(key=>LEVELS[key]===Math.max(1,...manifest.points.map(point=>point.requiredLevel)))||'essential',categories:[...new Set(manifest.points.map(point=>point.category))]},pointRuleEdits={...current.pointRuleEdits};
      for(const [id,value]of Object.entries(patch.pointRules||{}))if(['all','off','changes','summary'].includes(value))pointRuleEdits[id]=crypto.randomUUID();
      const updated={...normalizeProfile({...current,...patch,pointRuleEdits,perCategory:{...current.perCategory,...patch.perCategory},pointRules:{...current.pointRules,...patch.pointRules},runtimeLimits:{...current.runtimeLimits,...patch.runtimeLimits}},installed),editRevision:Number(current.editRevision||0)+1};display=this._profileDisplay(projectId,manifest,updated);return updated;
    },{bounded:expectedRevision!==undefined});
    // An observational UI subscriber must not turn a committed profile into a
    // failed native mutation or delay its ACK. No authority is emitted here.
    const event={projectId,profile:true};for(const listener of this.rawListeners('changed'))queueMicrotask(()=>{try{Promise.resolve(listener.call(this,event)).catch(()=>{});}catch(_){}});
    return display;
  }
  async _runtimeReferences(root,changes){
  const inventory=await scanProject(root),planned=new Map(changes.map(item=>[item.relative.replaceAll("\\","/"),item.after]));
  for(const item of [...inventory.files,...inventory.unsupported]){
    if(planned.has(item.path)){if(/__vscLogger|__vsc_logging__/u.test(planned.get(item.path)||""))return true;continue;}
    const target=await canonical(path.join(root,item.path));if(!inside(root,target))return true;
    const stat=await fs.stat(target);if(stat.size>1024*1024)return true;
    if(/__vscLogger|__vsc_logging__/u.test(await fs.readFile(target,"utf8")))return true;
  }
  return false;
}
  async removeSet(request){
    if(this.queueAdapter&&!this.queueAdapter.isNativeControl()){const state=await this.operation(request.projectId,request.setId),scheduled=await this._scheduleDirect(state,request,"remove");return scheduled.promise;}
    const {projectId,projectRoot,setId}=request,key=`${projectId}:${setId}`;
    if(this.running.has(key))throw error("LOGGING_STILL_ACTIVE","Дождитесь остановки текущей операции перед снятием.");
    const entry={state:null,controller:new AbortController(),stop:null,promise:null,ownerId:setId};
    this.running.set(key,entry);
    entry.promise=(async()=>{try{const state=await this.operation(projectId,setId);entry.state=state;const action=()=>this._withResources(state,entry,()=>this._removeSetFiles({...request,controller:entry.controller}));return await (this.lifecycleAdapter?.run?this.lifecycleAdapter.run({projectId,ownerId:setId,operationId:setId,kind:"project-logging-remove",signal:entry.controller.signal,onLeaseLost:()=>entry.controller.abort("admission-lost")},action):action());}finally{this.running.delete(key);}})();
    return entry.promise;
  }
  async _removeSetFiles({projectId,projectRoot,setId,controller}){
  const paths=this.paths(projectId),root=await canonical(projectRoot),operationRoot=path.dirname(this.operationPath(projectId,setId));
  const action=new LoggingFileAction({projectRoot:root,storeRoot:paths.root,operationRoot,name:"remove"}),pending=await action.load();
  if(pending?.phase==="COMMITTED"){if(!pending.receipt)throw error("LOGGING_RECOVERY_CONFLICT","Сохранённый результат снятия отсутствует.");return pending.receipt;}
  if(pending&&pending.phase!=="ROLLED_BACK")await this._restoreFileAction(projectId,action);
  const manifest=await this.manifest(projectId),set=manifest.sets.find(item=>item.setId===setId&&!item.removedAt);
  if(!set)throw error("LOGGING_SET_NOT_FOUND","Добавление уже снято или не найдено.");
  const removeIds=new Set(set.pointIds),removedPoints=manifest.points.filter(point=>removeIds.has(point.pointId)&&point.setIds.every(id=>id===setId));
  const remaining=manifest.points.filter(point=>!removedPoints.includes(point)).map(point=>removeIds.has(point.pointId)?{...point,setIds:point.setIds.filter(id=>id!==setId)}:point),grouped=new Map(),changes=[];
  for(const point of removedPoints){if(!grouped.has(point.path))grouped.set(point.path,[]);grouped.get(point.path).push(point);}
  for(const [relative,points] of grouped){const real=await canonical(path.resolve(root,relative));if(!inside(root,real))throw error("LOGGING_PATH_ESCAPE",`Файл ${relative} вне проекта.`);const before=await fs.readFile(real,"utf8");changes.push({relative,before,after:removePoints(before,relative,points)});}
  const runtimeRetained=Boolean(manifest.runtime&&(remaining.length||await this._runtimeReferences(root,changes)));
  if(manifest.runtime&&!runtimeRetained)for(const relative of [manifest.runtime.path,manifest.runtime.configPath]){
    const real=await canonical(path.resolve(root,relative));if(!inside(root,real))throw error("LOGGING_PATH_ESCAPE",`Служебный файл ${relative} вне проекта.`);const before=await fs.readFile(real,"utf8");
    if(relative===manifest.runtime.path&&sha(before)!==manifest.runtime.hash)throw error("LOGGING_RUNTIME_CONFLICT","Управляемый runtime был изменён вне Canvas.");changes.push({relative,before,after:null});
  }
  const baseline=await this._checks(root,controller.signal),previousProfile=await new AtomicJsonStore({filePath:paths.profile}).read(null);
  const categories=[...new Set(remaining.map(point=>point.category))],maxLevel=Object.keys(LEVELS).find(key=>LEVELS[key]===Math.max(1,...remaining.map(point=>point.requiredLevel)))||"essential";
  const profile=previousProfile?normalizeProfile({...previousProfile,enabled:remaining.length?previousProfile.enabled:false},{maxLevel,categories}):null;
  const next={...manifest,revision:Number(manifest.revision||0)+1,points:remaining,sets:manifest.sets.map(item=>item.setId===setId?{...item,removedAt:now()}:item),runtime:runtimeRetained?manifest.runtime:null};
  const read=file=>fs.readFile(file,"utf8").catch(cause=>cause.code==="ENOENT"?null:Promise.reject(cause));
  const data=[{area:"store",kind:"profile",relative:"profile.json",before:await read(paths.profile),after:profile===null?null:JSON.stringify(profile,null,2)+"\n"},{area:"store",kind:"manifest",relative:"manifest.json",before:await read(paths.manifest),after:JSON.stringify(next,null,2)+"\n"}];
  if(JSON.stringify(previousProfile)!==JSON.stringify(data[0].before===null?null:JSON.parse(data[0].before))||JSON.stringify(manifest)!==JSON.stringify(await this.manifest(projectId)))throw error("LOGGING_SOURCE_CHANGED","Профиль или реестр изменился перед снятием.");
  await action.prepare([...changes,...data],{setId,pointIds:removedPoints.map(point=>point.pointId)});
  try{
    const receipt=await action.apply({
      writeEntry:async(item,before,after)=>{if(item.kind!=="profile")return false;await this._profileCommit(projectId,async current=>{if(JSON.stringify(current)!==JSON.stringify(before===null?null:JSON.parse(before)))throw error("LOGGING_SOURCE_CHANGED","Профиль изменился при снятии.");await action.markStarted(item);return after===null?null:JSON.parse(after);});return true;},
      onWritten:(item,done)=>this.emit("progress",{projectId,operationId:setId,phase:"remove",done,total:changes.length+data.length,path:item.relative}),
      beforeCommit:async()=>{const checks=await this._checks(root,controller.signal);if(checks.some((item,index)=>(item.outcome==="failed"||!item.outcome&&item.code!==0)&&baseline[index]?.code===0))throw error("LOGGING_CHECK_REGRESSION","Проверка проекта после снятия стала неуспешной.");return {removed:removedPoints.length,files:changes.map(item=>item.relative),manifestRevision:next.revision,runtimeRetained,baseline,checks};}
    });
    if(manifest.runtime&&!runtimeRetained)await fs.rmdir(path.dirname(path.join(root,manifest.runtime.path))).catch(cause=>{if(!["ENOENT","ENOTEMPTY"].includes(cause.code))throw cause;});
    try{await this.reconcile({projectId,projectRoot:root});}catch(cause){receipt.warnings=[`Снятие завершено, каталог не обновился: ${cause.message}`];}this.emit("changed",{projectId,setId,removed:true});return receipt;
  }catch(cause){try{await this._restoreFileAction(projectId,action);}catch(recovery){throw error("LOGGING_RECOVERY_CONFLICT",`${recovery.message}. Исходная ошибка: ${cause.message}`);}throw cause;}
}
  async events({projectId,...filters}){return require("./event-reader").readEvents(this.paths(projectId).events,projectId,filters);}
  async runtimeProfileReadonly(projectId,{signal,maxBytes=256*1024}={}){
    if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>4*1024*1024)throw new TypeError('Invalid profile read budget.');const paths=this.paths(projectId),check=async()=>{for(const file of [paths.root,paths.profile])try{if((await fs.lstat(file)).isSymbolicLink())throw error('LOGGING_READ_LINK','Linked runtime profile is unavailable.');}catch(cause){if(cause.code!=='ENOENT')throw cause;}};
    await check();const value=await new AtomicJsonStore({filePath:paths.profile}).readBounded(null,{maxBytes,signal});await check();
    const map=(v,predicate)=>v===undefined||v&&typeof v==='object'&&!Array.isArray(v)&&Object.values(v).every(predicate);
    if(value&&!(value.schemaVersion===1&&typeof value.enabled==='boolean'&&Object.hasOwn(LEVELS,value.activeLevel)&&Array.isArray(value.categories)&&value.categories.every(v=>typeof v==='string')&&map(value.perCategory,v=>Object.hasOwn(LEVELS,v))&&map(value.pointRules,v=>['all','off','changes','summary'].includes(v))&&map(value.runtimeLimits,v=>Number.isSafeInteger(v)&&v>0)&&(value.editRevision===undefined||Number.isSafeInteger(value.editRevision)&&value.editRevision>=0)&&(value.maxPerMinute===undefined||Number.isSafeInteger(value.maxPerMinute)&&value.maxPerMinute>0)))throw error('LOGGING_PROFILE_INVALID','Saved runtime profile is invalid.');return value;
  }
  async eventsReadonly(projectId,operationId,{sourceRevision,limit,cursor,signal}={}){
    const {savedRevision}=require('../multi-project/control-center-read-utils'),state=await this.operationReadonly(projectId,operationId,{signal});
    if(!state||savedRevision(state)!==sourceRevision)throw error('CENTER_READ_CHANGED','Selected logging operation changed before event read.');
    const points=new Set((state.plan?.candidates||[]).map(point=>point.pointId)),pointIds=(state.receipt?.pendingPointIds||[]).filter(id=>points.has(id));
    return require('./event-reader-readonly').readProductEventsReadonly(this.paths(projectId).events,projectId,{operationId,pointIds,sourceRevision,limit,cursor,signal});
  }
  async advisorMessage(request){
    if(request.attachments!==undefined&&!Array.isArray(request.attachments))throw Object.assign(Error('Некорректный список материалов.'),{code:'CHAT_MATERIAL_SCOPE'});
    if(request.attachments?.length){
      const state=await this.operationReadonly(request.projectId,request.operationId);
      if(!state||path.resolve(state.projectRoot)!==path.resolve(request.projectRoot))throw error('TARGET_MISMATCH','Материалы относятся к другому запуску логирования.');
      request={...request,materials:await require('../project-workflow/project-chat-materials').captureChatMaterials({documentRoot:path.dirname(this.operationPath(request.projectId,request.operationId)),taskId:'advisor',attachments:request.attachments}),attachments:undefined};
    }
    if(this.queueAdapter){const state=await this.operation(request.projectId,request.operationId),scheduled=await this._scheduleAdvisor({...request,messageId:request.messageId||crypto.randomUUID()},state);return scheduled.promise;}
    const key=`${request.projectId}:${request.operationId}:advisor`;if(this.running.has(key))throw error("LOGGING_ADVISOR_BUSY","Советчик отвечает на предыдущее сообщение.");
    const entry={controller:new AbortController(),stop:null,promise:null,state:null};this.running.set(key,entry);
    entry.promise=(async()=>{try{return await this._advisorMessage(request,entry);}finally{this.running.delete(key);}})();return entry.promise;
  }
  async _scheduleAdvisor(request,state){
    const key=`${request.projectId}:${request.operationId}:advisor`;if(this.running.has(key))throw error("LOGGING_ADVISOR_BUSY","Советчик уже отвечает.");
    const entry={controller:new AbortController(),stop:null,promise:null,state,nativeExecuting:false};this.running.set(key,entry);
    const invoke=async(cyclePermit,nativeInvocationId)=>{entry.nativeInvocationId=nativeInvocationId;entry.nativeExecuting=true;try{return await (this.lifecycleAdapter?.run?this.lifecycleAdapter.run({projectId:state.projectId,sourceRoot:state.projectRoot,ownerId:state.operationId,operationId:state.operationId,nativeInvocationId,kind:"advisor",cyclePermit,signal:entry.controller.signal},()=>this._advisorMessage(request,entry)):this._advisorMessage(request,entry));}finally{entry.nativeExecuting=false;}};
    const scheduled=this.queueAdapter.schedule(state,entry,invoke,{kind:"advisor",request});entry.promise=scheduled.finally(()=>{if(this.running.get(key)===entry)this.running.delete(key);});entry.promise.catch(()=>{});await scheduled.accepted;return {promise:entry.promise};
  }
  async _advisorMessage({projectId,operationId,text,messageId=crypto.randomUUID(),materials=[]},entry){
    const state=await this.operation(projectId,operationId),id=String(messageId),accepted=state.chat.find(item=>item.messageId===id);entry.state=state;
    if(accepted&&accepted.text!==String(text))throw error("LOGGING_MESSAGE_CONFLICT","Принятая отправка имеет другой текст.");
    if(accepted&&JSON.stringify(accepted.materials||[])!==JSON.stringify(materials))throw error('LOGGING_MESSAGE_CONFLICT','Принятая отправка имеет другой комплект материалов.');
    if(state.chat.some(item=>item.replyTo===id))return state;
    if(!accepted)state.chat.push({messageId:id,role:"user",text:String(text),at:now(),materials});
    const materialHistory=require('../project-workflow/project-chat-materials').retainedChatMaterials(materials,[{materials:state.advisorMaterials||[]}]);if(materialHistory.length)state.advisorMaterials=materialHistory;
    state.pendingAdvisor={messageId:id,text:String(text),materials,status:"running"};await this.saveOperation(state);
    try{const output=await this._model(state,"loggingAdvisor",{messageId:id,text:String(text),materials,materialHistory,plan:state.plan,summary:state.summary,chat:state.chat.slice(-12)},entry);state.chat.push({messageId:crypto.randomUUID(),replyTo:id,role:"assistant",text:output.message,at:now()});state.pendingAdvisor={...state.pendingAdvisor,status:"completed"};await this.saveOperation(state);return state;}
    catch(cause){state.pendingAdvisor={...state.pendingAdvisor,status:entry.controller.signal.aborted?"interrupted":"failed",error:{code:cause.code||"LOGGING_MODEL_FAILED",message:cause.message}};await this.saveOperation(state);throw cause;}
  }
  async shutdown(){for(const entry of this.running.values()){entry.controller.abort();try{await entry.stop?.();}catch(_){}}await Promise.allSettled([...this.running.values()].map(entry=>entry.promise));}
}
module.exports={ProjectLoggingService,MODEL_INSTRUCTIONS};
