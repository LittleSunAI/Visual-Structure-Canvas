"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");
const {EventEmitter}=require("node:events");
const {ProjectAutotestsStore}=require("./store");
const {scanCatalog}=require("./catalog-service");
const {NodeTestAdapter}=require("./node-test-adapter");
const {ScenarioAdapter}=require("./scenario-adapter");
const {decode}=require("./model-reply");
const {MODEL_INSTRUCTION,ROLE_INSTRUCTIONS,captureAutotestInstructions,autotestRoleInstruction}=require("./instruction-parts");
const {InstructionCatalog}=require("../localization/instruction-catalog");
const fileActions=require("./file-actions");
const {runSummary,conversationPage}=require("./read-model");

const now=()=>new Date().toISOString();
const STATUS_LABEL=status=>status==="PAUSED"?"Пауза":"Прервано";
const error=(code,message)=>Object.assign(new Error(message),{code});
const QUEUE_CONTROL=Symbol("trusted-autotest-queue-control");
const QUEUE_WAIT_CODES=new Set(["GLOBAL_PAUSE","PROJECT_PAUSE","TASK_PAUSE","PAUSE_PENDING","STARTUP_NOT_READY","PROVIDER_ACCESS_BLOCKED","ADMISSION_CLOSED"]);
const {inside}=require("./path-boundary");
const shaFile=async file=>crypto.createHash("sha256").update(await fs.readFile(file)).digest("hex");
const terminal=new Set(["COMPLETED","CANCELED","ERROR","INTERRUPTED"]);
const emptyTestSummary=()=>({total:0,passed:0,failed:0,skipped:0,todo:0,canceled:0,error:0});
// A public preload call takes the selection itself. Reject an accidentally
// nested command envelope before it can become a different default run.
const captureSelection=value=>{
  if(value===undefined)return {};
  const invalid=()=>error("AUTOTEST_SELECTION_INVALID","Неверный выбор автотестов. Обновите набор и повторите выбор.");
  if(!value||typeof value!=="object"||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw invalid();
  const flags=["quick","failed","excludeSlow","excludeUi","excludeReal"],keys=new Set(["paths","kind",...flags]);
  if(Object.keys(value).some(key=>!keys.has(key)))throw invalid();
  for(const flag of flags)if(value[flag]!==undefined&&typeof value[flag]!=="boolean")throw invalid();
  if(value.kind!==undefined&&!["unit","integration","ui","smoke","real"].includes(value.kind))throw invalid();
  if(value.paths!==undefined&&(!Array.isArray(value.paths)||value.paths.some(item=>typeof item!=="string"||!item.trim()||item.includes("\u0000"))))throw invalid();
  return structuredClone(value);
};
const assertionOutcome=event=>event?.data?.skip?"SKIPPED":event?.data?.todo?"TODO":event?.type==="test:pass"?"PASSED":"FAILED";
const assertionsFromEvents=(events,fallback={})=>{
  const assertions=(events||[]).filter(event=>(event?.type==="test:pass"||event?.type==="test:fail")&&event.data?.details?.type!=="suite").map(event=>({
    name:String(event.data?.name||fallback.relativePath||"Проверка"),
    outcome:assertionOutcome(event),
    file:event.data?.file||null,
    line:Number(event.data?.line||0)||null,
    column:Number(event.data?.column||0)||null,
    durationMs:Number(event.data?.details?.duration_ms||0),
    error:event.data?.details?.error||null
  }));
  if(assertions.length)return assertions;
  return [{name:fallback.relativePath||"Сценарий",outcome:fallback.outcome||"ERROR",file:null,line:null,column:null,durationMs:Number(fallback.durationMs||0),error:fallback.error||null}];
};
const addAssertions=(summary,assertions)=>{for(const assertion of assertions){summary.total++;const key={PASSED:"passed",FAILED:"failed",SKIPPED:"skipped",TODO:"todo",CANCELED:"canceled",ERROR:"error"}[assertion.outcome]||"error";summary[key]++;}};

const MODEL_OUTPUT_SCHEMA={type:"object",additionalProperties:false,required:["message","changes","runPaths"],properties:{message:{type:"string"},changes:{type:"array",items:{type:"object",additionalProperties:false,required:["path","content"],properties:{path:{type:"string"},content:{type:"string"}}}},runPaths:{type:"array",items:{type:"string"}}}};
class ProjectAutotestsService extends EventEmitter{
  constructor({rootForProject,modelAdapter=null,lifecycleAdapter=null,getInstructionLocale=()=>"ru",processTree=require('../codex/windows-terminal-tree')}={}){super();this.store=new ProjectAutotestsStore({rootForProject});this.modelAdapter=modelAdapter;this.lifecycleAdapter=lifecycleAdapter;this.getInstructionLocale=getInstructionLocale;this.instructionCatalog=new InstructionCatalog();this.processTree=processTree;this.adapters={"node:test":new NodeTestAdapter(),"node:scenario":new ScenarioAdapter()};this.active=new Map();this.recovering=new Map();this.chats=new Map();this.queueAdapter=null;this.runAcceptances=new Map();}
  recoverProject(projectId){
    const id=String(projectId);if(this.recovering.has(id))return this.recovering.get(id);
    const pending=(async()=>{for(const run of await this.store.runs(id,Number.MAX_SAFE_INTEGER)){
      if(!["QUEUED","RUNNING"].includes(run.status)||this.active.has(run.runId))continue;
      if(this.queueAdapter&&run.queueManaged===true)continue;
      run.status=run.userStopped?"CANCELED":run.pauseRequested||run.accountSwitchPending?"PAUSED":"INTERRUPTED";
      run.currentPath=null;run.summary.partial=run.summary.finishedCount<run.summary.selectionCount;run.summary.exitCode=2;
      run.lastError={code:"AUTOTEST_INTERRUPTED",message:"Предыдущее выполнение прервалось. Можно продолжить незавершённые файлы."};
      await this.store.writeRun(id,run);
    }
    const conversation=await this.store.conversation(id);
    if(Object.values(conversation.pendingChats||{}).some(item=>item.status==="RUNNING"&&!this.chats.has(item.operationId)))await this.store.updateConversation(id,value=>{
      for(const item of Object.values(value.pendingChats||{})){
        if(item.status!=="RUNNING"||this.chats.has(item.operationId))continue;
        item.status="INTERRUPTED";
        const message=[...value.messages].reverse().find(message=>message.operationId===item.operationId);
        if(message)Object.assign(message,{status:"INTERRUPTED",error:{code:"AUTOTEST_INTERRUPTED",message:"Предыдущий ответ прервался. Можно продолжить эту же беседу."}});
      }
      return value;
    });
    })();this.recovering.set(id,pending);pending.catch(()=>{if(this.recovering.get(id)===pending)this.recovering.delete(id);});return pending;
  }
  setModelAdapter(value){this.modelAdapter=value;}
  setLifecycleAdapter(value){this.lifecycleAdapter=value;}
  setQueueAdapter(value){
    if(value!==null&&(!value||typeof value.accept!=="function"||typeof value.control!=="function"))throw error("AUTOTEST_QUEUE_ADAPTER_INVALID","Нужен native приём и управление заданием очереди.");
    this.queueAdapter=value;
  }
  enqueueRun(context,request={}, {assertCurrent,settingsSnapshot=null}={}){
    const projectId=String(context.projectId),commandId=String(request.commandId||crypto.randomUUID());
    const selection=captureSelection(request.selection),selectionKey=JSON.stringify(selection),prior=this.runAcceptances.get(projectId)||Promise.resolve();
    const operation=prior.catch(()=>{}).then(async()=>{
      await this.recoverProject(projectId);
      assertCurrent?.();
      const acceptedCodeRoot=await fs.realpath(context.codeRoot);
      let run=(await this.store.runs(projectId,Number.MAX_SAFE_INTEGER)).find(item=>item.queueCommandId===commandId);
      if(run){
        if(JSON.stringify(run.selection)!==selectionKey||run.acceptedCodeRoot!==acceptedCodeRoot)throw error("AUTOTEST_COMMAND_CONFLICT","Команда уже сохранена для другого выбора или корня проекта.");
      }else{
        if(context.signal?.aborted)throw error("AUTOTEST_CANCELED","Запуск отменён.");
        const runId=crypto.randomUUID();
        run={schemaVersion:1,projectId,contextEpoch:context.contextEpoch,runId,status:"QUEUED",selection,selectedPaths:[],createdAt:now(),startedAt:null,finishedAt:null,revision:0,currentPath:null,results:[],events:[],
          summary:{selectionCount:0,startedCount:0,finishedCount:0,passed:0,failed:0,error:0,skipped:0,todo:0,expectedFailure:0,blocked:0,canceled:0,partial:false,staleResult:false,exitCode:null},testSummary:emptyTestSummary(),pauseRequested:false,stopRequested:false,lastError:null,baseline:{catalogRevision:0,files:{}},
          queueManaged:true,queueCommandId:commandId,queueAttemptId:runId,selectionPending:true,acceptedCodeRoot,settingsSnapshot:await this.store.settings(projectId)};
        if(settingsSnapshot){const current=await this.store.settingsReadonly(projectId)||require("./store").defaultSettings();if(JSON.stringify(current)!==JSON.stringify(settingsSnapshot))throw error("AUTOTEST_SETTINGS_STALE","Настройки изменились после подготовки.");run.settingsSnapshot=structuredClone(settingsSnapshot);}
        await this.store.writeRun(projectId,run,{assertCurrent});
      }
      // Save native task first. If queue persistence fails, a repeat finds this
      // exact saved run and retries only its reference/ACK, never the test body.
      assertCurrent?.();await this.queueAdapter.accept(context,run);
      this.emit("changed",{projectId,contextEpoch:context.contextEpoch,type:"run",runId:run.runId,status:run.status});
      return run;
    }).finally(()=>{if(this.runAcceptances.get(projectId)===operation)this.runAcceptances.delete(projectId);});
    this.runAcceptances.set(projectId,operation);return operation;
  }
  async startSavedRun(context,runId,permit){
    const run=await this.runState(context.projectId,runId);
    if(run.queueManaged!==true||run.status!=="QUEUED"||run.acceptedCodeRoot!==await fs.realpath(context.codeRoot))throw error("AUTOTEST_QUEUE_TARGET_CHANGED","Сохранённый запуск или корень изменился.");
    if(run.pauseRequested||run.stopRequested||run.userStopped)throw error("AUTOTEST_CANCELED","Запуск приостановлен или отменён.");
    permit.validate();this.schedule({...context,codeRoot:run.acceptedCodeRoot},run,null,{permit});return run;
  }
  async requeueSavedRun(context,runId,{commandId}={}){
    const projectId=String(context.projectId),prior=this.runAcceptances.get(projectId)||Promise.resolve();
    const operation=prior.catch(()=>{}).then(async()=>{
      const run=await this.runState(projectId,runId);
      if(!this.queueAdapter||run.queueManaged!==true||this.ownedEntry(projectId,runId))throw error("AUTOTEST_RUN_ACTIVE","Попытка ещё не остановлена.");
      if(run.acceptedCodeRoot!==await fs.realpath(context.codeRoot))throw error("AUTOTEST_QUEUE_TARGET_CHANGED","Корень сохранённого запуска изменился.");
      if(run.status==="QUEUED"){
        // Native save may have succeeded before the new queue ACK was lost.
        await this.queueAdapter.accept(context,run);return run;
      }
      if(!["CANCELED","ERROR"].includes(run.status))throw error("AUTOTEST_RUN_NOT_PAUSED","Для этой попытки не требуется новая запись очереди.");
      // The queue boundary has already proved terminal effects and released the
      // previous cycle. Preserve its immutable native receipt for old references.
      if(typeof this.queueAdapter.assertReleased!=="function")throw error("NATIVE_STOP_UNCONFIRMED","Требуется подтверждение окончания предыдущей попытки.");
      await this.queueAdapter.assertReleased(context,run);
      await this.store.archiveAttempt(projectId,{...structuredClone(run),queueEffectStopped:true});
      run.queueAttemptCommandId=String(commandId||`autotests-resume:${runId}:${run.queueAttemptId}`);
      run.queueAttemptId=crypto.randomUUID();run.status="QUEUED";run.pauseRequested=false;run.stopRequested=false;run.userPaused=false;run.userStopped=false;run.accountSwitchPending=false;run.finishedAt=null;run.lastError=null;
      await this.store.writeRun(projectId,run);
      await this.queueAdapter.accept(context,run);return run;
    }).finally(()=>{if(this.runAcceptances.get(projectId)===operation)this.runAcceptances.delete(projectId);});
    this.runAcceptances.set(projectId,operation);return operation;
  }
  async prepareQueuedRun(context,run,entry,permit){
    permit.validate();
    const catalog=await this.refreshCatalog(context),initial=run.selectionPending===true;
    const remaining=initial?null:run.selectedPaths.filter(item=>!run.results.some(result=>result.relativePath===item&&["PASSED","FAILED","ERROR"].includes(result.outcome)));
    const selected=initial?this.resolveSelection(catalog,run.selection,run.settingsSnapshot):catalog.files.filter(file=>remaining.includes(file.relativePath));
    if(initial&&!selected.length)throw error("AUTOTEST_EMPTY_SELECTION","Текущий выбор не содержит тестовых файлов.");
    if(remaining&&remaining.some(item=>!selected.some(file=>file.relativePath===item)))throw error("AUTOTEST_SELECTION_MISSING","Незавершённые файлы отсутствуют.");
    const files=initial?Object.fromEntries(await Promise.all(selected.map(async file=>[file.relativePath,await shaFile(path.join(catalog.root,file.relativePath))]))):null;
    permit.validate();
    if(this.stoppedStatus(run,entry))throw error("AUTOTEST_CANCELED","Запуск приостановлен или отменён до исполнения.");
    if(initial){run.selectedPaths=selected.map(file=>file.relativePath);run.summary.selectionCount=selected.length;run.baseline={catalogRevision:catalog.revision,files};run.selectionPending=false;}
    await this.store.writeRun(context.projectId,run);return selected;
  }
  roots({codeRoot}){const root=path.resolve(codeRoot),autotestsRoot=path.join(root,"autotests");if(!inside(root,autotestsRoot))throw error("AUTOTEST_ROOT_INVALID","Каталог autotests вышел за корень кода.");return {codeRoot:root,autotestsRoot};}
  async refreshCatalog(context){const {codeRoot,autotestsRoot}=this.roots(context);await fs.mkdir(autotestsRoot,{recursive:true});await fileActions.boundary(codeRoot,autotestsRoot);const catalog=await scanCatalog(autotestsRoot),previous=await this.store.catalog(context.projectId),runs=await this.store.runs(context.projectId,200),latest=new Map();for(const run of runs)for(const result of run.results||[]){if(!latest.has(result.relativePath))latest.set(result.relativePath,{...result,runId:run.runId});}for(const file of catalog.files){const result=latest.get(file.relativePath);if(result)file.lastResult={...result,staleResult:Boolean(result.hash&&result.hash!==file.hash)};}catalog.revision=Number(previous?.revision||0)+1;await this.store.writeCatalog(context.projectId,catalog);this.emit("changed",{projectId:context.projectId,contextEpoch:context.contextEpoch,type:"catalog",revision:catalog.revision});return catalog;}
  async overview(context){await this.recoverProject(context.projectId);const roots=this.roots(context),settings=await this.store.settings(context.projectId),catalog=await this.store.catalog(context.projectId)||await this.refreshCatalog(context),runs=await this.store.runs(context.projectId,settings.historyLimit||50),conversation=await this.store.conversation(context.projectId);return {projectId:context.projectId,contextEpoch:context.contextEpoch,...roots,settings,catalog,runs:runs.map(runSummary),historyWarnings:runs.warnings||[],catalog:{...catalog,files:catalog.files.map(({lastResult,...file})=>({...file,lastResult:lastResult?{runId:lastResult.runId,outcome:lastResult.outcome,durationMs:lastResult.durationMs,exitCode:lastResult.exitCode,staleResult:lastResult.staleResult,testSummary:lastResult.testSummary}:null}))},operations:[...this.chats.values()].filter(entry=>entry.projectId===String(context.projectId)).map(({operationId,role,stage})=>({operationId,role,stage})).concat(Object.values(conversation.pendingChats||{}).filter(item=>!this.chats.has(item.operationId)&&["PAUSED","INTERRUPTED"].includes(item.status)).map(item=>({operationId:item.operationId,role:item.request.role,stage:STATUS_LABEL(item.status),resumable:true}))),conversation:conversationPage(conversation)};}
  async updateSettings(context,patch,{expectedRevision}={}){const number=(value,fallback,min,max)=>{const parsed=Number(value);return Number.isFinite(parsed)?Math.max(min,Math.min(max,parsed)):fallback;};const next=await this.store.updateSettings(context.projectId,current=>{if(expectedRevision!==undefined&&(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||expectedRevision!==current.revision))throw error("AUTOTEST_SETTINGS_STALE","Настройки изменились. Закройте форму и откройте её заново; ваши правки не сохранены.");const quickSeconds=number(patch.quickSeconds,current.quickSeconds,1,300),slowSeconds=Math.max(quickSeconds,number(patch.slowSeconds,current.slowSeconds,2,3600)),historyLimit=number(patch.historyLimit,current.historyLimit,10,500),roleProfiles={...current.roleProfiles};for(const [role,value] of Object.entries(patch.roleProfiles||{}))if(ROLE_INSTRUCTIONS[role])roleProfiles[role]={...roleProfiles[role],...value};return {...current,...patch,quickSeconds,slowSeconds,historyLimit,roleProfiles};});this.emit("changed",{projectId:context.projectId,contextEpoch:context.contextEpoch,type:"settings",revision:next.revision});return next;}
  async addAttachments(context,paths=[]){const saved=await this.store.updateConversation(context.projectId,async conversation=>{const items=[...(conversation.attachments||[])],known=new Set(items.map(item=>path.resolve(item.sourcePath).toLocaleLowerCase()));for(const value of paths.slice(0,20)){const sourcePath=path.resolve(String(value||"")),stat=await fs.stat(sourcePath).catch(()=>null);if(!stat?.isFile()||known.has(sourcePath.toLocaleLowerCase()))continue;known.add(sourcePath.toLocaleLowerCase());items.push({id:crypto.createHash("sha256").update(sourcePath).digest("hex").slice(0,24),name:path.basename(sourcePath),sourcePath,size:stat.size});}conversation.attachments=items.slice(-20);return conversation;});this.emit("changed",{projectId:context.projectId,contextEpoch:context.contextEpoch,type:"attachments"});return saved;}
  async removeAttachment(context,id){const saved=await this.store.updateConversation(context.projectId,conversation=>{conversation.attachments=(conversation.attachments||[]).filter(item=>item.id!==String(id));return conversation;});this.emit("changed",{projectId:context.projectId,contextEpoch:context.contextEpoch,type:"attachments"});return saved;}
  async run(context,request={}){const selection=captureSelection(request.selection);if(this.queueAdapter)return this.enqueueRun(context,{...request,selection});await this.recoverProject(context.projectId);const catalog=await this.refreshCatalog(context),settings=await this.store.settings(context.projectId),selected=this.resolveSelection(catalog,selection,settings);if(context.signal?.aborted)throw error("AUTOTEST_CANCELED","Запуск отменён.");if(!selected.length)throw error("AUTOTEST_EMPTY_SELECTION","Текущий выбор не содержит тестовых файлов.");const runId=crypto.randomUUID(),run={schemaVersion:1,projectId:String(context.projectId),contextEpoch:context.contextEpoch,runId,status:"QUEUED",selection,selectedPaths:selected.map(file=>file.relativePath),createdAt:now(),startedAt:null,finishedAt:null,revision:0,currentPath:null,results:[],events:[],summary:{selectionCount:selected.length,startedCount:0,finishedCount:0,passed:0,failed:0,error:0,skipped:0,todo:0,expectedFailure:0,blocked:0,canceled:0,partial:false,staleResult:false,exitCode:null},testSummary:emptyTestSummary(),pauseRequested:false,stopRequested:false,lastError:null,baseline:{catalogRevision:catalog.revision,files:Object.fromEntries(await Promise.all(selected.map(async file=>[file.relativePath,await shaFile(path.join(catalog.root,file.relativePath))])))}};await this.store.writeRun(context.projectId,run);if(context.signal?.aborted){run.userStopped=true;run.stopRequested=true;run.status="CANCELED";await this.store.writeRun(context.projectId,run);throw error("AUTOTEST_CANCELED","Запуск отменён.");}this.schedule(context,run,selected);return run;}
  resolveSelection(catalog,selection,settings={}){selection=captureSelection(selection);let files=[...catalog.files];const paths=new Set((selection.paths||[]).map(String)),quickMs=Number(settings.quickSeconds||2)*1000,slowMs=Number(settings.slowSeconds||30)*1000;if(paths.size){const unknown=[...paths].filter(item=>!files.some(file=>file.relativePath===item||file.fileId===item||file.tests.some(test=>test.testId===item)));if(unknown.length)throw error("AUTOTEST_SELECTION_MISSING",`Не найден тест: ${unknown.join(", ")}`);files=files.filter(file=>paths.has(file.relativePath)||paths.has(file.fileId)||file.tests.some(test=>paths.has(test.testId)));}if(selection.kind)files=files.filter(file=>file.kind===selection.kind);if(selection.failed)files=files.filter(file=>["FAILED","ERROR"].includes(file.lastResult?.outcome));if(selection.quick)files=files.filter(file=>!file.lastResult||Number(file.lastResult.durationMs||0)<=quickMs);if(selection.excludeSlow)files=files.filter(file=>!file.lastResult||Number(file.lastResult.durationMs||0)<slowMs);if(selection.excludeUi)files=files.filter(file=>file.kind!=="ui");if(selection.excludeReal!==false)files=files.filter(file=>file.kind!=="real");return files;}
  schedule(context,run,selected,{permit=null}={}){
    if(this.active.has(run.runId))return;
    const controller=new AbortController(),entry={controller,projectId:String(context.projectId),run};this.active.set(run.runId,entry);
    const action=async()=>{
      if(permit){permit.validate();entry.cyclePermit=permit;}
      if(selected===null)selected=await this.prepareQueuedRun(context,run,entry,permit);
      if(this.stoppedStatus(run,entry))throw error("AUTOTEST_CANCELED","Запуск приостановлен или отменён до исполнения.");
      if(permit)permit.validate();
      return this.execute(context,run,selected,entry);
    };
    entry.promise=Promise.resolve().then(()=>this.lifecycleAdapter?.run?this.lifecycleAdapter.run({projectId:context.projectId,ownerId:run.runId,runId:run.runId,kind:"project-autotests-run",signal:controller.signal,...(permit?{cyclePermit:permit}:{})},action):action()).catch(async cause=>{
      run.status=this.stoppedStatus(run,entry)||(permit&&QUEUE_WAIT_CODES.has(cause.code)?"PAUSED":"ERROR");
      run.lastError={code:cause.code||"AUTOTEST_RUN_ERROR",message:cause.message||String(cause),...(cause.nativeEffectUnknown?{nativeEffectUnknown:true}:{})};
      run.summary.partial=run.summary.finishedCount<run.summary.selectionCount;run.summary.exitCode=2;run.currentPath=null;run.finishedAt=now();
      await this.store.writeRun(context.projectId,run).catch(writeError=>{entry.persistenceError=writeError;});
      this.emit("changed",{projectId:context.projectId,contextEpoch:context.contextEpoch,type:"run",runId:run.runId,status:run.status,lastError:run.lastError});
    }).finally(()=>{if(this.active.get(run.runId)===entry)this.active.delete(run.runId);this.queueAdapter?.settled?.(context,run);});
  }
  stoppedStatus(run,entry){return run.userStopped||run.stopRequested&&!run.accountSwitchPending?"CANCELED":run.pauseRequested||run.accountSwitchPending?"PAUSED":entry.controller.signal.aborted?"INTERRUPTED":null;}
  async execute(context,run,selected,entry){
    const {codeRoot,autotestsRoot}=this.roots(context),runRoot=path.dirname(this.store.runPath(context.projectId,run.runId));
    const readControls=async()=>{const latest=await this.store.run(context.projectId,run.runId).catch(cause=>{if(entry.controller.signal.aborted)return null;throw cause;});run.pauseRequested=Boolean(run.pauseRequested||latest?.pauseRequested);run.stopRequested=Boolean(run.stopRequested||latest?.stopRequested);run.userStopped=Boolean(run.userStopped||latest?.userStopped);if(!run.userStopped)run.accountSwitchPending=Boolean(run.accountSwitchPending||latest?.accountSwitchPending);};
    run.testSummary||=emptyTestSummary();run.status="RUNNING";run.startedAt||=now();await this.store.writeRun(context.projectId,run);
    for(const file of selected){
      await readControls();
      if(run.stopRequested||entry.controller.signal.aborted)break;
      if(run.pauseRequested){run.status="PAUSED";run.currentPath=null;run.summary.partial=run.summary.finishedCount<run.summary.selectionCount;run.summary.exitCode=run.summary.partial?2:run.summary.failed||run.summary.error?1:0;await this.store.writeRun(context.projectId,run);return;}
      const absolute=path.join(autotestsRoot,file.relativePath),started=Date.now(),events=[],actualSummary=emptyTestSummary(),adapter=this.adapters[file.runner];
      if(!adapter)throw error("AUTOTEST_RUNNER_UNAVAILABLE",`Runner ${file.runner} не подключён.`);
      run.currentPath=file.relativePath;delete run.nativeProcessStop;run.summary.startedCount++;await this.store.writeRun(context.projectId,run);
      try{
        await fileActions.boundary(codeRoot,autotestsRoot,absolute);
        const result=await adapter.runFile({file:absolute,cwd:codeRoot,runRoot,signal:entry.controller.signal,assertSpawn:()=>{if(run.pauseRequested||run.stopRequested||entry.controller.signal.aborted)throw error('AUTOTEST_PAUSED','Следующий тест удержан native паузой.');},onStopScope:scope=>this.recordProcessStop(context,run,entry,file.relativePath,scope),onStopProof:()=>this.confirmProcessStop(context,run,entry),timeoutMs:{unit:60000,integration:300000,ui:600000,smoke:600000,real:1800000}[file.kind]||60000,onProcessState:value=>{entry.processObservation=value;if(value.status==='running'&&Number.isSafeInteger(value.pid)&&run.queueManaged&&!entry.contextRecorded){entry.contextRecorded=this.store.recordExecutionContext(context.projectId,run).then(()=>this.emit('changed',{projectId:context.projectId,runId:run.runId,type:'execution-context'})).catch(cause=>this.emit('changed',{projectId:context.projectId,runId:run.runId,error:cause.message}));}require('../multi-project/notify-observers').notifyObservers(this,'execution-activity',{projectId:context.projectId,runId:run.runId,status:value.status});},onEvent:event=>{
          if(events.length<10000)events.push(event);else run.eventsTruncated=true;
          if((event.type==="test:pass"||event.type==="test:fail")&&event.data?.details?.type!=="suite")addAssertions(actualSummary,assertionsFromEvents([event]));
          if(run.events.length<1000)run.events.push({...event,relativePath:file.relativePath});
          this.emit("progress",{projectId:context.projectId,contextEpoch:context.contextEpoch,runId:run.runId,currentPath:file.relativePath,event});
        }});
        await readControls();
        if(entry.controller.signal.aborted){run.summary.startedCount--;break;}
        const outcome=result.exitCode===0?"PASSED":result.exitCode===2?"ERROR":"FAILED",durationMs=Date.now()-started,assertions=assertionsFromEvents(events,{relativePath:file.relativePath,outcome,durationMs}),testSummary=actualSummary.total?actualSummary:emptyTestSummary();if(!actualSummary.total)addAssertions(testSummary,assertions);
        run.results.push({relativePath:file.relativePath,fileId:file.fileId,hash:run.baseline.files[file.relativePath],kind:file.kind,runner:file.runner,outcome,durationMs,exitCode:result.exitCode,stdout:result.stdout,stderr:result.stderr,outputTruncated:result.outputTruncated,eventsTruncated:result.eventsTruncated,assertions,testSummary});for(const key of Object.keys(testSummary))run.testSummary[key]+=testSummary[key];run.summary[{PASSED:"passed",FAILED:"failed",ERROR:"error"}[outcome]]++;
      }catch(cause){
        if(cause.nativeEffectUnknown)throw cause;
        await readControls();
        if(cause.code==='AUTOTEST_PAUSED'&&run.pauseRequested){run.summary.startedCount--;run.status='PAUSED';run.currentPath=null;run.summary.partial=run.summary.finishedCount<run.summary.selectionCount;run.summary.exitCode=2;await this.store.writeRun(context.projectId,run);return;}
        if(entry.controller.signal.aborted){run.summary.startedCount--;break;}
        const outcome="ERROR",durationMs=Date.now()-started,errorValue={code:cause.code||"AUTOTEST_FILE_ERROR",message:cause.message||String(cause)},assertions=assertionsFromEvents(events,{relativePath:file.relativePath,outcome,durationMs,error:errorValue}),testSummary=emptyTestSummary();addAssertions(testSummary,assertions);
        run.results.push({relativePath:file.relativePath,fileId:file.fileId,kind:file.kind,runner:file.runner,outcome,durationMs,error:errorValue,assertions,testSummary});addAssertions(run.testSummary,assertions);run.summary.error++;
      }
      run.summary.finishedCount++;await this.store.writeRun(context.projectId,run);
    }
    await readControls();const current=await this.refreshCatalog(context);for(const [relativePath,hash] of Object.entries(run.baseline.files)){const file=path.join(current.root,relativePath),next=await shaFile(file).catch(()=>null);if(next!==hash){run.summary.staleResult=true;break;}}run.summary.partial=run.summary.finishedCount<run.summary.selectionCount;run.summary.exitCode=run.summary.failed||run.summary.error?1:run.summary.partial?2:0;run.status=this.stoppedStatus(run,entry)||"COMPLETED";run.currentPath=null;run.finishedAt=run.status==="PAUSED"?null:now();await this.store.writeRun(context.projectId,run);await this.refreshCatalog(context);this.emit("changed",{projectId:context.projectId,contextEpoch:context.contextEpoch,type:"run",runId:run.runId,status:run.status});}
  async runState(projectId,runId,{details=true}={}){const value=await this.store.run(projectId,runId);if(!value||String(value.projectId)!==String(projectId))throw error("AUTOTEST_RUN_NOT_FOUND","Запуск автотестов не найден.");return details?value:runSummary(value);}
  processStopIdentity(run,scope){
    const {invariant}=require('../multi-project/errors');invariant(scope&&scope.attemptId===run.queueAttemptId&&scope.commandId===(run.queueAttemptCommandId||run.queueCommandId)&&scope.codeRoot===run.acceptedCodeRoot&&run.selectedPaths?.includes(scope.relativePath)&&Number.isSafeInteger(scope.rootPid)&&scope.rootPid>0&&Array.isArray(scope.processes)&&scope.processes.length>0&&scope.processes.length<=128&&scope.processes.every(p=>Number.isSafeInteger(p.pid)&&p.pid>0&&/^\d{10,20}$/.test(p.startTicks))&&scope.processes.some(p=>p.pid===scope.rootPid)&&Buffer.byteLength(JSON.stringify(scope))<=32768,'NATIVE_STOP_UNCONFIRMED','Native Autotests process stop scope is incomplete.');return require('../multi-project/control-center-read-utils').savedRevision(scope);
  }
  async recordProcessStop(context,run,entry,relativePath,captured){
    if(!run.queueManaged)return;
    const scope={attemptId:run.queueAttemptId,commandId:run.queueAttemptCommandId||run.queueCommandId,codeRoot:run.acceptedCodeRoot,relativePath,rootPid:captured.rootPid,processes:structuredClone(captured.processes),confirmed:false};this.processStopIdentity(run,scope);
    const current=await this.store.commitRun(context.projectId,run.runId,saved=>{if(this.ownedEntry(context.projectId,run.runId)!==entry||saved.queueAttemptId!==scope.attemptId||saved.currentPath!==relativePath)throw error('NATIVE_STOP_UNCONFIRMED','Original native process owner changed before stop.');return {...saved,nativeProcessStop:scope};});run.nativeProcessStop=current.nativeProcessStop;
  }
  async confirmProcessStop(context,run,entry){
    if(!run.queueManaged)return;const expected=this.processStopIdentity(run,run.nativeProcessStop),current=await this.store.commitRun(context.projectId,run.runId,saved=>{if(this.ownedEntry(context.projectId,run.runId)!==entry||this.processStopIdentity(saved,saved.nativeProcessStop)!==expected)throw error('NATIVE_STOP_UNCONFIRMED','Native process stop checkpoint changed.');return {...saved,nativeProcessStop:{...saved.nativeProcessStop,confirmed:true}};});run.nativeProcessStop=current.nativeProcessStop;
  }
  async reconcileProcessStop(ref,run){
    if(!run.lastError?.nativeEffectUnknown||this.ownedEntry(ref.projectId,run.runId))return run;
    const expected=this.processStopIdentity(run,run.nativeProcessStop),live=await this.processTree.livingWindowsTerminalProcesses(run.nativeProcessStop.processes);if(live.length)return run;
    const current=await this.store.commitRun(ref.projectId,run.runId,saved=>{if(this.ownedEntry(ref.projectId,run.runId)||saved.queueAttemptId!==ref.nativeRef.operationId||this.processStopIdentity(saved,saved.nativeProcessStop)!==expected)throw error('NATIVE_STOP_UNCONFIRMED','Native Autotests process recovery scope changed.');return {...saved,lastError:{...saved.lastError,nativeEffectUnknown:false,processStopRecovered:true},nativeProcessStop:{...saved.nativeProcessStop,confirmed:true}};});
    this.emit('changed',{projectId:ref.projectId,runId:run.runId,type:'native-process-recovered'});this.queueAdapter?.settled?.({projectId:ref.projectId,codeRoot:current.acceptedCodeRoot},current);return current;
  }
  async conversation(projectId,options={}){return conversationPage(await this.store.conversation(projectId),options);}
  ownedEntry(projectId,runId){const entry=this.active.get(String(runId));if(entry&&entry.projectId!==String(projectId))throw error("AUTOTEST_RUN_NOT_FOUND","Запуск принадлежит другому проекту.");return entry;}
  executionActivityReadonly(){
    return [...this.active.values()].filter(entry=>Number.isSafeInteger(entry.processObservation?.pid)&&entry.processObservation.pid>0&&['running','pausing'].includes(entry.processObservation.status)).map(entry=>({projectId:entry.projectId,ownerType:'project-autotests',ownerId:entry.run.runId,...(entry.run.queueManaged===true&&entry.run.queueAttemptId?{nativeRef:{runId:entry.run.runId,operationId:entry.run.queueAttemptId}}:{}),status:entry.controller.signal.aborted||entry.run.pauseRequested||entry.run.stopRequested?'pausing':entry.processObservation.status}));
  }
  async executionContextReadonly(context){
    const {invariant}=require('../multi-project/errors'),{savedRevision}=require('../multi-project/control-center-read-utils'),{physicalPath}=require('../multi-project/model-source-permissions'),retained=await this.store.executionContextReadonly(context.projectId);if(!retained)return {status:'unavailable',allowedActions:[]};const ref=retained.reference,run=await this.store.runReadonly(context.projectId,ref.runId);
    invariant(run?.queueManaged===true&&run.queueAttemptId===ref.attemptId&&(run.queueAttemptCommandId||run.queueCommandId)===ref.commandId&&physicalPath(run.acceptedCodeRoot)===physicalPath(ref.codeRoot)&&physicalPath(context.codeRoot)===physicalPath(ref.codeRoot),'TARGET_MISMATCH','Подтверждённый запуск Автотестов сменился.');invariant(savedRevision(retained)===savedRevision(await this.store.executionContextReadonly(context.projectId)),'CENTER_READ_CHANGED','Native Autotests context changed during read.');
    const allowed=this.queueAdapter?.controlExecution&&!['COMPLETED','CANCELED','ERROR'].includes(run.status)&&!run.userStopped&&!run.stopRequested&&!run.accountSwitchPending&&!run.lastError?.nativeEffectUnknown;
    return {status:'available',context:retained,runId:run.runId,attemptId:run.queueAttemptId,revision:savedRevision(run),title:run.title||(run.selectedPaths||[]).slice(0,2).join(' · ')||'Запуск Автотестов',runStatus:run.status,hold:run.pauseRequested===true,stopProofRequired:run.executionStopProofRequired===true,effectUnconfirmed:run.lastError?.nativeEffectUnknown===true,reason:run.lastError?.nativeEffectUnknown?'Остановка собственных процессов не подтверждена.':'',control:run.generalExecutionControl||null,allowedActions:allowed?['continue','pause','interrupt']:[]};
  }
  async controlExecution(context,request,{centerBinding=null,beforeCommit=null}={}){
    const {invariant}=require('../multi-project/errors'),control=require('./execution-control');control.fingerprint(request);invariant(this.queueAdapter?.controlExecution,'EXECUTION_CONTROL_UNAVAILABLE','Native Autotests execution control is unavailable.');
    const currentRun=await this.store.runReadonly(context.projectId,request.runId),previous=currentRun?.queueAttemptId===request.attemptId?currentRun:await this.store.attemptReadonly(context.projectId,request.runId,request.attemptId);invariant(previous&&previous.projectId===String(context.projectId)&&require('../multi-project/model-source-permissions').physicalPath(previous.acceptedCodeRoot)===require('../multi-project/model-source-permissions').physicalPath(context.codeRoot),'TARGET_MISMATCH','Native Autotests run/source is unavailable.');const known=control.receipt(previous,request),retained=await this.store.executionContextReadonly(context.projectId),same=retained?.revision===request.contextRevision&&retained.reference.runId===request.runId&&retained.reference.attemptId===request.attemptId&&require('../multi-project/model-source-permissions').physicalPath(retained.reference.codeRoot)===require('../multi-project/model-source-permissions').physicalPath(context.codeRoot);
    if(known&&centerBinding)invariant(require('../multi-project/control-center-read-utils').savedRevision(known.centerBinding)===require('../multi-project/control-center-read-utils').savedRevision(centerBinding),'EXECUTION_CONTROL_CONFLICT','Native Center binding differs from accepted intent.');
    if(known&&!same)return {accepted:true,receipt:known,replayed:true,superseded:true};invariant(same,'TARGET_MISMATCH','Подтверждённое выполнение Автотестов сменилось.');let committed;
    const run=known?previous:await this.store.commitRun(context.projectId,request.runId,async current=>{const concurrent=control.receipt(current,request);if(concurrent){if(centerBinding)invariant(require('../multi-project/control-center-read-utils').savedRevision(concurrent.centerBinding)===require('../multi-project/control-center-read-utils').savedRevision(centerBinding),'EXECUTION_CONTROL_CONFLICT','Concurrent Center binding differs from accepted intent.');committed={state:current,receipt:concurrent,replayed:true};return current;}await beforeCommit?.();const latest=await this.store.executionContextReadonly(context.projectId);invariant(latest?.revision===request.contextRevision&&latest.reference.runId===request.runId&&latest.reference.attemptId===request.attemptId,'TARGET_MISMATCH','Native execution context changed before commit.');committed=control.apply(current,request);if(centerBinding){committed.receipt.centerBinding=structuredClone(centerBinding);committed.state.generalExecutionReceipts=require('../multi-project/bounded-control-receipts').retainNativeControlReceipts(committed.state.generalExecutionReceipts);}return committed.state;},{skipUnchanged:true});committed||={state:run,receipt:known,replayed:true};
    const entry=this.ownedEntry(context.projectId,request.runId);if(entry){for(const key of ['generalExecutionControl','generalExecutionReceipts','executionStopProofRequired','pauseRequested','userPaused'])entry.run[key]=structuredClone(run[key]);}
    this.emit('changed',{projectId:context.projectId,runId:run.runId,type:'run',status:run.status});return this.queueAdapter.controlExecution(context,run,committed);
  }
  async controlAdmitted(context,command,permit){return this.control(context,command,QUEUE_CONTROL,permit);}
  async control(context,{runId,type,operationId,pauseScope="task",commandId,immediatePause=false,assertEffectCurrent},queueToken=null,permit=null){
    operationId ||= this.chats.has(String(runId))?String(runId):null;
    if(operationId){const chat=this.chats.get(String(operationId));if(chat&&chat.projectId!==String(context.projectId))throw error("AUTOTEST_CHAT_NOT_FOUND","Операция чата не найдена.");if(!chat){const pending=(await this.store.conversation(context.projectId)).pendingChats?.[operationId];if(type==="resume"&&pending&&["PAUSED","INTERRUPTED"].includes(pending.status))return this.advisorMessage(context,{...pending.request,resumeOperationId:operationId});if(!pending)throw error("AUTOTEST_CHAT_NOT_FOUND","Операция чата не найдена.");}chat?.controller.abort("user-stop");await this.store.updateConversation(context.projectId,value=>{if(value.pendingChats)delete value.pendingChats[operationId];return value;});return {operationId,status:"CANCELED"};}
    const entry=this.ownedEntry(context.projectId,runId);
    const queueRun=entry?.run||await this.runState(context.projectId,runId);
    if(this.queueAdapter&&queueRun.queueManaged===true&&queueToken!==QUEUE_CONTROL)return this.queueAdapter.control(context,queueRun,{runId,type,commandId});
    // A live stop must work even when the persisted state cannot be read/written.
    if(type==="stop-now"&&entry){entry.run.userStopped=true;entry.run.stopRequested=true;entry.run.accountSwitchPending=false;entry.controller.abort("user-stop");await this.store.writeRun(context.projectId,entry.run);await entry.promise;return entry.run;}
    const run=entry?.run||await this.runState(context.projectId,runId);
    if(type==="pause"){
      if(immediatePause&&["COMPLETED","CANCELED","ERROR"].includes(run.status))return run;
      run.pauseRequested=true;
      if(!immediatePause){
        if(queueToken!==QUEUE_CONTROL||pauseScope==="task")run.userPaused=true;
        run.accountSwitchPending=false;
      }else if(entry){
        // The active run owns its final write and captures process stop proof.
        entry.controller.abort("application-shutdown");
        await entry.promise;
        return entry.run;
      }
      await this.store.writeRun(context.projectId,run);
      if(queueToken===QUEUE_CONTROL&&entry)await entry.promise;
      return run;
    }
    if(type==="stop-now"){run.userStopped=true;run.stopRequested=true;run.accountSwitchPending=false;run.status="CANCELED";await this.store.writeRun(context.projectId,run);return run;}
    if(type==="resume"){
      if(run.executionStopProofRequired||run.lastError?.nativeEffectUnknown)throw error('NATIVE_STOP_UNCONFIRMED','Остановка Автотестов ещё не подтверждена.');
      if(entry)throw error("AUTOTEST_RUN_ACTIVE","Дождитесь подтверждения остановки текущего теста.");
      if(!["PAUSED","CANCELED","ERROR","INTERRUPTED"].includes(run.status))throw error("AUTOTEST_RUN_NOT_PAUSED","Запуск сейчас нельзя продолжить.");
      if(permit)permit.validate();
      const catalog=await this.refreshCatalog(context),remaining=run.selectedPaths.filter(item=>!run.results.some(result=>result.relativePath===item&&["PASSED","FAILED","ERROR"].includes(result.outcome))),files=catalog.files.filter(file=>remaining.includes(file.relativePath));
      const missing=remaining.filter(item=>!files.some(file=>file.relativePath===item));if(missing.length)throw error("AUTOTEST_SELECTION_MISSING",`Незавершённые файлы отсутствуют: ${missing.join(", ")}`);
      assertEffectCurrent?.();
      run.pauseRequested=false;run.stopRequested=false;run.userStopped=false;run.userPaused=false;run.accountSwitchPending=false;run.status="QUEUED";run.finishedAt=null;run.lastError=null;
      if(permit)permit.validate();
      await this.store.writeRun(context.projectId,run,{assertCurrent:()=>{assertEffectCurrent?.();if(permit)permit.validate();}});assertEffectCurrent?.();this.schedule(context,run,run.queueManaged&&run.selectionPending?null:files,{permit});return run;
    }
    throw error("AUTOTEST_COMMAND_INVALID","Неизвестная команда запуска автотестов.");
  }
  async checkpointForAccountSwitch(context,{runId}){
    const chat=this.chats.get(String(runId));if(chat){if(chat.projectId!==String(context.projectId))throw error("AUTOTEST_CHAT_NOT_FOUND","Операция принадлежит другому проекту.");if(chat.controller.signal.reason==="user-stop")return {resumable:false};chat.accountSwitchPending=true;chat.controller.abort("account-switch");await chat.promise.catch(()=>{});const pending=(await this.store.conversation(context.projectId)).pendingChats?.[runId];return {resumable:pending?.status==="PAUSED",projectId:String(context.projectId),runId:String(runId),operationId:String(runId)};}
    const entry=this.ownedEntry(context.projectId,runId),before=entry?.run||await this.runState(context.projectId,runId);
    if(before.userStopped||before.userPaused)return {resumable:false,projectId:String(context.projectId),runId:String(runId)};
    if(!entry)return {resumable:before.accountSwitchPending===true&&["PAUSED","INTERRUPTED","ERROR"].includes(before.status),projectId:String(context.projectId),runId:String(runId)};
    entry.run.accountSwitchPending=true;entry.controller.abort("account-switch");
    await this.store.writeRun(context.projectId,entry.run);await entry.promise;
    const current=await this.runState(context.projectId,runId);
    if(current.userStopped||current.userPaused)return {resumable:false,projectId:String(context.projectId),runId:String(runId)};
    current.status="PAUSED";current.currentPath=null;current.pauseRequested=true;current.stopRequested=false;current.finishedAt=null;current.lastError=null;current.accountSwitchPending=true;
    await this.store.writeRun(context.projectId,current);this.emit("changed",{projectId:context.projectId,contextEpoch:context.contextEpoch,type:"run",runId:current.runId,status:current.status});
    return {resumable:true,projectId:String(context.projectId),runId:String(runId)};
  }
  async resumeAfterAccountSwitch(context,{runId}){const pending=(await this.store.conversation(context.projectId)).pendingChats?.[runId];if(pending&&pending.status==="PAUSED"&&!this.chats.has(String(runId)))return this.advisorMessage(context,{...pending.request,resumeOperationId:runId});const run=await this.runState(context.projectId,runId);if(this.active.has(String(runId))||["RUNNING","QUEUED","COMPLETED"].includes(run.status))return run;if(run.userStopped||run.userPaused||run.accountSwitchPending!==true||!["PAUSED","INTERRUPTED","ERROR"].includes(run.status))return run;run.accountSwitchPending=false;await this.store.writeRun(context.projectId,run);return this.control(context,{runId,type:"resume"});}
  async advisorMessage(context,request){
    const selectedRole=ROLE_INSTRUCTIONS[request.role]?request.role:"author",projectId=String(context.projectId);
    if([...this.chats.values()].some(entry=>entry.projectId===projectId&&entry.role===selectedRole))throw error("AUTOTEST_CHAT_ACTIVE","Эта роль уже отвечает. Дождитесь ответа или остановите её.");
    if(request.resumeOperationId){const saved=await this.store.conversationReadonly(projectId),pending=saved?.pendingChats?.[request.resumeOperationId];if(!pending||pending.request?.role!==selectedRole||!["PAUSED","INTERRUPTED"].includes(pending.status))throw error("AUTOTEST_CHAT_RESUME_MISMATCH","Продолжение требует точной сохранённой приостановленной операции и роли.");if([...this.chats.values()].some(entry=>entry.projectId===projectId&&entry.role===selectedRole))throw error("AUTOTEST_CHAT_ACTIVE","Эта роль уже отвечает.");}
    const locale=request.resumeOperationId?null:this.getInstructionLocale();
    const operationId=request.resumeOperationId||crypto.randomUUID(),entry={controller:new AbortController(),projectId,role:selectedRole,operationId,stage:"Анализ",request:{text:request.text,role:selectedRole}};
    this.chats.set(operationId,entry);
    const scope={...context,operationId,ownerId:operationId,signal:entry.controller.signal};
    const stage=value=>{entry.stage=value;this.emit("changed",{projectId,contextEpoch:context.contextEpoch,type:"chat",operationId,role:selectedRole,stage:value});};
    const checkStopped=()=>{if(entry.controller.signal.aborted)throw error("AUTOTEST_CANCELED","Ответ остановлен. Поздние действия не применены.");};
    const runPhase=(kind,action)=>this.lifecycleAdapter?.run?this.lifecycleAdapter.run({...scope,kind},action):action();
    entry.promise=(async()=>{
      const prepared=await runPhase("project-autotests-chat",()=>this._advisorMessage(scope,{...request,role:selectedRole},locale));
      checkStopped();let changed=prepared.changed||[];
      if(prepared.actions.changes.length&&!prepared.saved){stage("Сохранение тестов");changed=await runPhase("project-autotests-write",()=>fileActions.applyChanges({...this.roots(context),changes:prepared.actions.changes,baseline:prepared.baseline,signal:entry.controller.signal}));}
      if(changed.length)await this.store.updateConversation(projectId,value=>{const pending=value.pendingChats?.[operationId];if(pending)Object.assign(pending,{saved:true,changed});return value;});checkStopped();const catalog=await this.refreshCatalog(context);
      const explicit=prepared.actions.runPaths.map(fileActions.relativePath),known=new Set(catalog.files.map(file=>file.relativePath));
      const missing=explicit.filter(item=>!known.has(item));
      if(missing.length)throw error("AUTOTEST_SELECTION_MISSING",`Не найден исполняемый тест: ${missing.join(", ")}`);
      const runPaths=[...new Set([...explicit,...changed.filter(item=>known.has(item))])];
      const conversation=await this.store.updateConversation(projectId,value=>{const assistant=value.messages.find(item=>item.operationId===operationId&&item.role==="assistant");if(assistant)Object.assign(assistant,{changed,runPaths,status:"COMPLETED"});return value;});
      checkStopped();let run=null;if(runPaths.length){stage("Запуск тестов");run=await this.run({...context,signal:entry.controller.signal},{selection:{paths:runPaths,excludeReal:false}});}
      await this.store.updateConversation(projectId,value=>{if(value.pendingChats)delete value.pendingChats[operationId];return value;});return {conversation,changed,runPaths,role:selectedRole,operationId,run};
    })().catch(async cause=>{
      await this.store.updateConversation(projectId,value=>{const message=[...value.messages].reverse().find(item=>item.operationId===operationId);const stopped=entry.controller.signal.aborted,status=cause.nativeEffectUnknown===true?"UNKNOWN":stopped?(entry.controller.signal.reason==="user-stop"?"CANCELED":entry.accountSwitchPending?"PAUSED":"INTERRUPTED"):"ERROR";if(value.pendingChats?.[operationId]){value.pendingChats[operationId].status=status;if(status==="CANCELED")delete value.pendingChats[operationId];}if(message)Object.assign(message,{status,error:{code:cause.code||"AUTOTEST_CHAT_ERROR",message:cause.message||String(cause),rollbackErrors:cause.rollbackErrors||[]}});return value;}).catch(writeError=>{cause.persistenceError=writeError.message;});throw cause;
    }).finally(()=>{this.chats.delete(operationId);stage("Готово");});
    return entry.promise;
  }
  async chatTurnBindingReadonly(projectId,operationId,threadId){
    if(typeof operationId!=="string"||!operationId||typeof threadId!=="string"||!threadId)throw error("TARGET_MISMATCH","Нужна точная операция и чат роли Автотестов.");
    const conversation=await this.store.conversationReadonly(projectId),users=(conversation?.messages||[]).filter(m=>m.operationId===operationId&&m.role==="user"),role=users[0]?.agentRole,binding=conversation?.roleThreads?.[role];
    if(users.length!==1||!ROLE_INSTRUCTIONS[role]||!binding||binding.threadId!==threadId||binding.projectId!==String(projectId)||typeof binding.codeRoot!=="string"||!path.isAbsolute(binding.codeRoot)||conversation.pendingChats?.[operationId]?.request?.role&&conversation.pendingChats[operationId].request.role!==role)throw error("TARGET_MISMATCH","Операция, роль и native-чат Автотестов не совпадают.");
    return {projectId:String(projectId),operationId,role,threadId,codeRoot:binding.codeRoot};
  }
  async _advisorMessage(context,{text,role,resumeOperationId},locale="ru"){
    const message=String(text||"").trim();if(!message)throw error("AUTOTEST_MESSAGE_EMPTY","Введите сообщение.");
    if(!this.modelAdapter?.run)throw error("AUTOTEST_MODEL_UNAVAILABLE","Советчик автотестов не подключён.");
    const roots=this.roots(context),catalog=await this.refreshCatalog(context),settings=await this.store.settings(context.projectId),canonicalRoot=await fs.realpath(roots.codeRoot);
    const previous=await this.store.conversation(context.projectId),pending=resumeOperationId?previous.pendingChats?.[resumeOperationId]:null;
    if(pending&&pending.codeRoot.toLowerCase()!==canonicalRoot.toLowerCase())throw error("AUTOTEST_THREAD_ROOT_CHANGED","Корень продолжения изменён.");
    if(pending?.actions)return {actions:pending.actions,baseline:new Map(pending.baseline||[]),saved:pending.saved,changed:pending.changed||[],...(pending.nativeCompletion?{nativeCompletion:pending.nativeCompletion}:{})};
    const profile=structuredClone(pending?.profile||settings.roleProfiles?.[role]||settings.roleProfiles?.author||{}),settingsRevision=pending?.profile?pending.settingsRevision??null:settings.revision??null,profileSource=pending?.profile?"retained-native-operation-assignment":pending?"legacy-current-settings-assignment":"native-start-settings";
    if(pending?.instructionAssignmentVersion===1&&!pending.instructionAssignment){
      throw error("AUTOTEST_INSTRUCTION_CHANGED","Закреплённая инструкция роли недоступна.");
    }
    const assignment=pending?pending.instructionAssignment||null:captureAutotestInstructions(role,locale,this.instructionCatalog);
    const instruction=autotestRoleInstruction(role,assignment);
    const assignmentRecord=assignment?{instructionAssignmentVersion:1,instructionAssignment:assignment}:{};
    const baseline=await fileActions.snapshot(roots.codeRoot,roots.autotestsRoot);
    const conversation=await this.store.updateConversation(context.projectId,value=>{if(!resumeOperationId)value.messages.push({role:"user",agentRole:role,text:message,at:now(),operationId:context.operationId,status:"RUNNING"});value.pendingChats={...value.pendingChats,[context.operationId]:{operationId:context.operationId,request:{text:message,role},codeRoot:canonicalRoot,profile,settingsRevision,profileSource,status:"RUNNING",...assignmentRecord}};return value;});
    const binding=conversation.roleThreads?.[role];
    if(binding&&(binding.projectId!==String(context.projectId)||String(binding.codeRoot).toLowerCase()!==canonicalRoot.toLowerCase()))throw error("AUTOTEST_THREAD_ROOT_CHANGED","Корень проекта изменён; прежний чат относится к другому каталогу. Его история сохранена.");

    const result=await this.modelAdapter.run({...context,role,profile,text:message,threadId:binding?.threadId||null,instruction,instructionAssignment:assignment,catalog,history:conversation.messages.slice(-20),attachments:conversation.attachments||[],onThreadSelected:async threadId=>{
      await this.store.updateConversation(context.projectId,value=>{value.roleThreads={...value.roleThreads,[role]:{threadId,projectId:String(context.projectId),codeRoot:canonicalRoot}};return value;});
    }});
    const rawText=String(result?.rawText??result?.response??(typeof result?.output==="string"?result.output:result?.output?JSON.stringify(result.output):""));
    const instructionSelection=assignment?{
      locale:assignment.locale,parts:Object.fromEntries(Object.entries(assignment.parts).map(([key,part])=>[
        key,{promptId:part.promptId,sourceHash:part.sourceHash,bodyHash:part.bodyHash,translationRevision:part.translationRevision,catalogVersion:part.catalogVersion}
      ]))
    }:null;
    const receipt={assignedProfile:profile,settingsRevision,profileSource,...(instructionSelection?{instructionSelection}:{}),threadId:result?.threadId||binding?.threadId||null,turnId:result?.turnId||null,modelId:result?.modelId||null,reasoningEffort:result?.reasoningEffort||null,instructionDelivery:result?.instructionDelivery||null,...(result?.nativeCompletion?{nativeCompletion:result.nativeCompletion}:{}),...(result?.executionConfirmation?{executionConfirmation:result.executionConfirmation}:{})};
    await this.store.updateConversation(context.projectId,value=>{
      if(receipt.threadId)value.roleThreads={...value.roleThreads,[role]:{threadId:receipt.threadId,projectId:String(context.projectId),codeRoot:canonicalRoot}};
      value.messages.push({role:"assistant",agentRole:role,text:rawText,rawText,at:now(),operationId:context.operationId,receipt,status:"RECEIVED",changed:[]});return value;
    });
    if(result?.executionConfirmation?.state==="unconfirmed")throw Object.assign(error("NATIVE_STOP_UNCONFIRMED","Ответ сохранён, но остановка native-процессов роли не подтверждена. Действия не применены."),{nativeEffectUnknown:true,nativeThreadId:receipt.threadId,nativeTurnId:receipt.turnId});
    if(result?.nativeCompletion&&result.nativeCompletion.nativeStatus!=="completed")throw Object.assign(error("OPERATION_STOPPED","Ход роли не завершён успешно. Ответ сохранён, действия не применены."),{nativeCompletion:result.nativeCompletion});
    if(context.signal.aborted)throw error("AUTOTEST_CANCELED","Ответ остановлен.");
    const actions=decode(result);const known=new Set(catalog.files.map(file=>file.relativePath));for(const change of actions.changes){const relative=fileActions.relativePath(change?.path);if(!relative.split("/").some(part=>["helpers","fixtures","mocks","artifacts","archive","node_modules","tooling",".git"].includes(part))&&/[.](?:test|spec)[.](?:c|m)?(?:js|ts)$|[.]scenario[.](?:c|m)?js$/iu.test(relative))known.add(relative);}for(const value of actions.runPaths){const relative=fileActions.relativePath(value);if(!known.has(relative))throw error("AUTOTEST_SELECTION_MISSING",`Не найден исполняемый тест: ${relative}`);}if(!rawText.trim())throw error("AUTOTEST_MODEL_EMPTY","Модель не вернула ответ. Никаких действий не выполнено.");
    await this.store.updateConversation(context.projectId,value=>{const pending=value.pendingChats?.[context.operationId];if(pending)Object.assign(pending,{...(result?.nativeCompletion?{nativeCompletion:result.nativeCompletion}:{}),actions,baseline:actions.changes.map(change=>{const relative=fileActions.relativePath(change.path);return [relative.toLowerCase(),baseline.get(relative.toLowerCase())??null];})});return value;});
    return {actions,baseline,...(result?.nativeCompletion?{nativeCompletion:result.nativeCompletion}:{}),...(result?.executionConfirmation?{executionConfirmation:result.executionConfirmation}:{})};
  }
  async interruptProject(projectId){const entries=[...this.active.values(),...this.chats.values()].filter(entry=>entry.projectId===String(projectId));for(const entry of entries)entry.controller.abort("project-close");await Promise.allSettled(entries.map(entry=>entry.promise));}
  async shutdown(){const entries=[...this.active.values(),...this.chats.values()];for(const entry of entries)entry.controller.abort("shutdown");await Promise.allSettled(entries.map(entry=>entry.promise));}
}

module.exports={ProjectAutotestsService,MODEL_OUTPUT_SCHEMA,MODEL_INSTRUCTION,inside,terminal,assertionsFromEvents,captureSelection};
