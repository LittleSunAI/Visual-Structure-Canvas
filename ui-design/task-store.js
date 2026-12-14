"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {CanvasRepository} = require("../canvas-addressed/canvas-repository");
const {AtomicJsonStore} = require("../multi-project/atomic-json-store");
const {invariant} = require("../multi-project/errors");
const {savedRevision,savedBriefText} = require("../multi-project/control-center-read-utils");
const {physicalPath}=require('../multi-project/model-source-permissions');

const ROLES = Object.freeze(["advisor", "analyst", "layout", "designer", "reviewer"]);
const FORMATS = new Set([".png", ".jpg", ".jpeg", ".webp", ".txt", ".md", ".csv", ".xlsx"]);
const DOCUMENTS = Object.freeze(["preferences", "interface", ...ROLES]);
const CONTROL_ACTIONS=new Set(['pause','resume','stop','pause-boundary','interrupt','continue']);
const copy = value => structuredClone(value);
function partGroupId(index,screenId,partId) {
  const legacy="screen-"+screenId+"-"+partId;
  return index.groups[legacy]?.visualParentGroupId === "screen-"+screenId ? legacy : `part-${screenId.length}-${screenId}-${partId}`;
}
const id = value => {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) throw new Error("Недопустимый ID UI-дизайна.");
  return value;
};
const defaults = () => ({
  origin: "existing", choiceOwner: "user", generation: true,
  criteria: ["layout", "appearance", "icons", "effects"],
  preferences: {density: "compact", width: "full", palette: "existing", surface: "existing", controlSize: "compact", controlShape: "existing", rounding: "existing", textSize: "compact", lineSpacing: "compact", effects: "restrained", animation: "restrained", icons: "png"},
  variation: {position: "free", size: "free", surface: "free", effects: "free"},
  review: {criteria: ["style", "layout", "behavior"], strictness: "close", comment: ""}, profiles: {}
});
function mergeSettings(settings,patch){
  const next=copy(settings);
  for(const key of Object.keys(settings))if(Object.hasOwn(patch,key))next[key]=["preferences","variation","review","profiles"].includes(key)?{...next[key],...copy(patch[key])}:copy(patch[key]);
  return next;
}

// One instance per project, owned by the main process. Every change goes through its tail.
class UiDesignTaskStore {
  constructor({root, projectId, clock = () => new Date().toISOString(),captureInstructions=null} = {}) {
    if (!path.isAbsolute(root || "")) throw new Error("UI-дизайну нужна абсолютная папка данных.");
    this.root = path.resolve(root); this.projectId = String(projectId || ""); this.clock = clock;
    this.tails = new Map(); this.repositories = new Map(); this.captureInstructions=captureInstructions;
  }
  taskRoot(taskId) { return path.join(this.root, "tasks", id(taskId)); }
  async within(taskId, relative) {
    const root = this.taskRoot(taskId), target = path.resolve(root, String(relative));
    if (target === root || !target.startsWith(root + path.sep)) throw new Error("Путь выходит из дизайнерской задачи.");
    // Reject links at every existing ancestor, including the task's root.
    let current = this.root;
    try {if ((await fs.lstat(current)).isSymbolicLink()) throw new Error("Ссылка вне данных задачи запрещена.");} catch (error) {if (error.code !== "ENOENT") throw error;}
    for (const part of path.relative(this.root, target).split(path.sep)) {
      current = path.join(current, part);
      try { if ((await fs.lstat(current)).isSymbolicLink()) throw new Error("Ссылка вне данных задачи запрещена."); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    return target;
  }
  serial(taskId, action) {
    id(taskId);
    const next = (this.tails.get(taskId) || Promise.resolve()).catch(() => {}).then(action);
    this.tails.set(taskId, next);
    return next.finally(() => { if (this.tails.get(taskId) === next) this.tails.delete(taskId); });
  }
  async atomic(filename, value, {assertCurrent}={}) {
    if (["task.json", "task.json.bak"].includes(path.basename(filename))) return new AtomicJsonStore({filePath: filename}).write(JSON.parse(value),{assertCurrent});
    await fs.mkdir(path.dirname(filename), {recursive: true});
    const temporary = filename + "." + crypto.randomUUID() + ".tmp";
    try {
      await fs.writeFile(temporary, value, {flag: "wx"});
      for (let attempt = 0; ; attempt++) {
        try {await fs.rename(temporary, filename); break;}
        catch (error) {if (!["EPERM", "EBUSY", "EACCES"].includes(error.code) || attempt === 13) throw error; await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)));}
      }
    }
    finally { await fs.unlink(temporary).catch(() => {}); }
  }
  async read(taskId, {maxBytes = null, signal} = {}) {
    const filename = await this.within(taskId, "task.json");
    const parse = async file => {
      const state = maxBytes === null ? JSON.parse(await fs.readFile(file, "utf8")) : await new AtomicJsonStore({filePath:file}).readBounded(null,{maxBytes,signal});
      if(state===null)throw Object.assign(Error("UI task not found."),{code:"ENOENT"});
      if (maxBytes !== null) await this.within(taskId,path.basename(file));
      if (state.format !== "vsc.ui-design.task" || state.taskId !== taskId || state.projectId !== this.projectId || !Array.isArray(state.materials) || !Array.isArray(state.jobs)) throw new Error("Повреждено состояние задачи UI-дизайна.");
      return state;
    };
    try { return await parse(filename); }
    catch (error) {
      if (error.code === "ENOENT") throw error;
      if (maxBytes !== null && (signal?.aborted || ['READ_LIMIT','CENTER_READ_LIMIT','READ_SOURCE_CHANGED'].includes(error.code))) throw error;
      try { const state = await parse(filename + ".bak"); return {...state, recoveryWarning: "Прочитана резервная запись задачи; основная запись повреждена."}; }
      catch { throw new Error("Не удалось прочитать задачу UI-дизайна. Данные сохранены для восстановления.", {cause: error}); }
    }
  }
  async readReadonly(taskId, {maxBytes = 4 * 1024 * 1024, signal} = {}) {
    return this.read(taskId,{maxBytes,signal});
  }
  async executionContextPath(){
    const filename=path.join(this.root,'execution-context.json');
    for(const file of [this.root,filename])try{invariant(!(await fs.lstat(file)).isSymbolicLink(),'UI_EXECUTION_CONTEXT_INVALID','Linked UI execution context is unavailable.');}catch(error){if(error.code!=='ENOENT')throw error;}
    return filename;
  }
  async readExecutionContextReadonly({signal}={}){
    const filename=await this.executionContextPath(),value=await new AtomicJsonStore({filePath:filename}).readBounded(null,{maxBytes:16*1024,signal});await this.executionContextPath();if(!value)return null;
    const ref=value.reference;
    invariant(value.schemaVersion===1&&value.projectId===this.projectId&&Number.isSafeInteger(value.revision)&&value.revision>0&&ref&&['job','handoff'].includes(ref.kind)&&typeof ref.invocationId==='string'&&ref.invocationId.length>0&&ref.invocationId.length<=200&&['sourceRoot','workingRoot','storeRoot'].every(key=>typeof ref[key]==='string'&&path.isAbsolute(ref[key]))&&ref.storeRoot===physicalPath(this.root),'UI_EXECUTION_CONTEXT_INVALID','Saved UI execution identity is invalid.');
    id(ref.taskId);if(ref.kind==='job')id(ref.jobId);else{id(ref.handoffId);id(ref.childTaskId);id(ref.runId);}return copy(value);
  }
  async recordExecutionContext(reference){
    return this.serial('__execution_context__',async()=>{
      const ref=copy(reference);id(ref.taskId);const state=await this.readReadonly(ref.taskId);
      invariant(!state.recoveryWarning&&ref.storeRoot===physicalPath(this.root)&&['sourceRoot','workingRoot'].every(key=>typeof ref[key]==='string'&&path.isAbsolute(ref[key])),'TARGET_MISMATCH','UI execution lost its native roots.');
      if(ref.kind==='job'){
        id(ref.jobId);const job=state.jobs.find(item=>item.id===ref.jobId);invariant(job?.queueInvocation?.nativeStartAcknowledged===true&&job.queueInvocation.commandId===ref.invocationId&&typeof job.threadId==='string'&&job.threadId&&typeof job.turnId==='string'&&job.turnId&&['sourceRoot','workingRoot','storeRoot'].every(key=>job.queueInvocation[key]===ref[key]),'UI_EXECUTION_NOT_STARTED','Only an acknowledged native UI turn can choose execution context.');
      }else{
        invariant(ref.kind==='handoff','UI_EXECUTION_CONTEXT_INVALID','Unknown UI execution kind.');id(ref.handoffId);const handoff=state.implementationHandoffs?.find(item=>item.handoffId===ref.handoffId);
        invariant(handoff&&handoff.status!=='historical'&&handoff.handoffId===ref.invocationId&&handoff.native?.runId===ref.runId&&handoff.childTaskId===ref.childTaskId&&['sourceRoot','workingRoot'].every(key=>handoff[key]===ref[key])&&physicalPath(path.join(handoff.canvasRoot,'ui-design'))===physicalPath(this.root),'UI_EXECUTION_NOT_STARTED','Only a bound native UI implementation can choose execution context.');id(ref.runId);id(ref.childTaskId);
      }
      const previous=await this.readExecutionContextReadonly();if(previous&&JSON.stringify(previous.reference)===JSON.stringify(ref))return previous;
      invariant(!previous||previous.revision<Number.MAX_SAFE_INTEGER,'UI_EXECUTION_CONTEXT_INVALID','UI execution revision exhausted.');
      const next={schemaVersion:1,projectId:this.projectId,revision:(previous?.revision||0)+1,reference:ref};await new AtomicJsonStore({filePath:await this.executionContextPath()}).write(next);return copy(next);
    });
  }
  controlFingerprint(taskId,request) {
    id(taskId);
    invariant(CONTROL_ACTIONS.has(request.action)&&typeof request.commandId==='string'&&request.commandId.length>0&&request.commandId.length<=200&&typeof request.expectedRevision==='string'&&/^sha256:[a-f0-9]{64}$/.test(request.expectedRevision)&&typeof request.binding==='string'&&/^[a-f0-9]{64}$/.test(request.binding),'INVALID_UI_CONTROL','Native UI control requires exact CAS and captured host binding.');
    return savedRevision([this.projectId,taskId,request.action,request.expectedRevision,request.binding]);
  }
  controlReceipt(state,request,fingerprint) {
    const receipts=state.controlReceipts||[];
    invariant(Array.isArray(receipts)&&receipts.length<=64&&Buffer.byteLength(JSON.stringify(receipts))<=65536&&receipts.every(receipt=>receipt&&typeof receipt.commandId==='string'&&receipt.commandId.length<=200&&/^sha256:[a-f0-9]{64}$/.test(receipt.fingerprint)&&CONTROL_ACTIONS.has(receipt.action)&&['jobIds','handoffIds'].every(key=>Array.isArray(receipt[key])&&receipt[key].every(value=>typeof value==='string'&&value.length>0&&value.length<=200)))&&new Set(receipts.map(receipt=>receipt.commandId)).size===receipts.length,'UI_CONTROL_RECEIPT_INVALID','Saved UI control receipts are invalid.');
    const receipt=receipts.find(receipt=>receipt.commandId===request.commandId);
    invariant(!receipt||receipt.fingerprint===fingerprint,'UI_CONTROL_IDEMPOTENCY_CONFLICT','UI control command cannot change its original payload or owner binding.');
    return receipt;
  }
  async controlReceiptReadonly(taskId,request) {
    const fingerprint=this.controlFingerprint(taskId,request),state=await this.readReadonly(taskId);
    invariant(!state.recoveryWarning,'UI_CONTROL_RECOVERY_REQUIRED','A backup snapshot cannot authorize UI control.');
    const receipt=this.controlReceipt(state,request,fingerprint);return receipt?{...copy(receipt),replayed:true}:null;
  }
  async commitControl(taskId,request) {
    const fingerprint=this.controlFingerprint(taskId,request);
    invariant(typeof request.beforeCommit==='function','INVALID_UI_CONTROL','UI control needs its native host guard.');
    return this.serial(taskId,async()=>{
      await request.beforeCommit();
      const previous=await this.readReadonly(taskId);
      invariant(!previous.recoveryWarning,'UI_CONTROL_RECOVERY_REQUIRED','A backup snapshot cannot authorize UI control.');
      const known=this.controlReceipt(previous,request,fingerprint);
      if(known)return {state:previous,controlReceipt:{...copy(known),replayed:true},current:previous.controlReceipts.at(-1).commandId===request.commandId};
      invariant(!request.replayOnly,'UI_CONTROL_RECEIPT_UNAVAILABLE','Original UI control receipt is no longer retained.');
      invariant(savedRevision(previous)===request.expectedRevision,'STALE_REVISION','Native UI task changed before control commit.');
      if(['resume','continue'].includes(request.action))require('./assistant-gates').assertUnheld(previous);
      invariant(!previous.implementation?.runId||previous.implementation.status==='historical'||previous.implementationHandoffs?.some(handoff=>handoff.handoffId===previous.implementation.handoffId&&handoff.status!=='historical'),'UI_PARENT_UNCONFIRMED','Legacy UI implementation needs its original native control route.');
      const state=copy(previous),scope=request.captureTargets?request.captureTargets(copy(previous)):{jobIds:state.jobs.map(job=>job.id),handoffIds:(state.implementationHandoffs||[]).filter(handoff=>handoff.status!=='historical').map(handoff=>handoff.handoffId)};
      const jobs=new Set(state.jobs.map(job=>job.id)),handoffs=new Set((state.implementationHandoffs||[]).filter(handoff=>handoff.status!=='historical').map(handoff=>handoff.handoffId));
      invariant(scope&&['jobIds','handoffIds'].every(key=>Array.isArray(scope[key])&&new Set(scope[key]).size===scope[key].length)&&scope.jobIds.every(jobId=>jobs.has(jobId))&&scope.handoffIds.every(handoffId=>handoffs.has(handoffId)),'TARGET_MISMATCH','UI control scope must contain existing native members.');
      const receipt={commandId:request.commandId,fingerprint,action:request.action,jobIds:scope.jobIds,handoffIds:scope.handoffIds};
      invariant(Buffer.byteLength(JSON.stringify([receipt]))<=65536,'UI_CONTROL_LIMIT','Addressed UI control exceeds its saved target budget.');
      state.controlReceipts=[...(state.controlReceipts||[]),receipt].slice(-64);
      while(Buffer.byteLength(JSON.stringify(state.controlReceipts))>65536)state.controlReceipts.shift();
      this.controlReceipt(state,request,fingerprint);
      // This is an accepted intent, never a claim that a turn/process stopped.
      if(request.action==='interrupt'||request.action==='continue'&&previous.hold&&previous.controlReceipts?.at(-1)?.action!=='pause-boundary')state.executionStopProofRequired=true;
      state.hold=!['resume','continue'].includes(request.action)||state.executionStopProofRequired===true;state.updatedAt=this.clock();
      if(request.action==='stop'){
        const selectedJobs=new Set(receipt.jobIds),selectedHandoffs=new Set(receipt.handoffIds);
        for(const job of state.jobs)if(selectedJobs.has(job.id)&&job.status!=='complete')job.cancelRequested=true;
        for(const handoff of state.implementationHandoffs||[])if(selectedHandoffs.has(handoff.handoffId))handoff.cancelRequested=true;
      }
      const filename=await this.within(taskId,'task.json');
      await this.atomic(filename+'.bak',JSON.stringify(previous,null,2));await this.atomic(filename,JSON.stringify(state,null,2));
      return {state:copy(state),controlReceipt:{...copy(receipt),replayed:false},current:true};
    });
  }

  async confirmExecutionResume(taskId,{commandId,beforeCommit}={}){
    invariant(typeof beforeCommit==='function','UI_NATIVE_STOP_UNCONFIRMED','Native UI continuation requires exact owner/child stop proof.');
    return this.serial(taskId,async()=>{
      const state=await this.readReadonly(taskId),receipt=state.controlReceipts?.at(-1);
      invariant(!state.recoveryWarning&&receipt?.commandId===commandId&&['continue','resume'].includes(receipt.action),'UI_CONTROL_SUPERSEDED','A later native UI intent owns continuation.');
      this.controlReceipt(state,{commandId},receipt.fingerprint);await beforeCommit(copy(state),copy(receipt));
      if(!state.hold&&!state.executionStopProofRequired)return state;
      const next={...state,hold:false,executionStopProofRequired:false,updatedAt:this.clock()},filename=await this.within(taskId,'task.json');await this.atomic(filename+'.bak',JSON.stringify(state,null,2));await this.atomic(filename,JSON.stringify(next,null,2));return copy(next);
    });
  }

  async listReadonly({afterId = null, limit = 30, maxEntries = 5000, signal} = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 10000) throw new TypeError('Invalid UI task page budget.');
    if (afterId !== null) id(afterId);
    const directory = path.join(this.root,'tasks'), names = [], issues = [];
    let handle, limited = false;
    try {
      for (const target of [this.root,directory]) if ((await fs.lstat(target)).isSymbolicLink()) throw new Error('Linked UI task store cannot be read.');
      handle = await fs.opendir(directory);
    } catch (error) { if (error.code === 'ENOENT') return {records:[],nextCursor:null,coverage:{complete:true,storeAbsent:true}}; throw error; }
    try {
      let entry, scanned = 0;
      while ((entry = await handle.read())) {
        signal?.throwIfAborted();
        if (++scanned > maxEntries) {limited = true;break;}
        if (entry.isSymbolicLink()) {issues.push({code:'UI_TASK_LINK'});continue;}
        if (entry.isDirectory() && /^[a-zA-Z0-9_-]{1,100}$/.test(entry.name)) names.push(entry.name);
      }
    } finally {await handle.close();}
    const available = names.sort().filter(name=>afterId === null || name > afterId), records = [];
    for (const taskId of available.slice(0,limit)) {
      signal?.throwIfAborted();
      try {
        const state = await this.readReadonly(taskId,{signal});
        if (state.recoveryWarning) issues.push({taskId,code:'UI_TASK_BACKUP_SNAPSHOT'});
        const revision=savedRevision(state),currentJobs=state.jobs.filter(job=>!job.cancelRequested&&['queued','dispatching','running','stopping','reconciling'].includes(job.status));
        const overviewBrief={binding:{projectId:this.projectId,ownerType:'ui-design',nativeKind:'ui-task',ownerId:state.taskId,revision},
          assignment:savedBriefText(state.chats?.advisor?.messages?.find(message=>message.role==='user')?.text),
          work:currentJobs.slice(0,2).map(job=>{const subjectCurrent=require('./job-scope').isCurrent(state,job.scope);return {jobId:job.id,role:job.role,status:job.status,text:subjectCurrent?savedBriefText(job.text,240):null,subjectCurrent};}),
          additionalWork:Math.max(0,currentJobs.length-2),savedOnly:true,partial:!!state.recoveryWarning};
        records.push({projectId:this.projectId,taskId:state.taskId,title:state.title,phase:state.phase,hold:state.hold,...(require("./assistant-gates").holds(state)?{assistantWait:true}:{}),revision,overviewBrief,updatedAt:state.updatedAt,createdAt:state.createdAt,warning:state.recoveryWarning||null,
          executionOwnerIds:state.jobs.filter(job=>typeof job.id==='string').slice(-100).map(job=>'ui-design:'+job.id)});
      } catch (error) {
        if(signal?.aborted)throw error;
        const bounded=['READ_LIMIT','CENTER_READ_LIMIT'].includes(error.code);
        issues.push({taskId,code:bounded?'UI_TASK_SUMMARY_LIMIT':'UI_TASK_UNAVAILABLE'});
        // A bounded summary is not permission to read more history. Retain only
        // the addressed native directory identity so explicit Detail can use its
        // own budget/schema check. No title, pause, activity or action is guessed.
        if(bounded)records.push({projectId:this.projectId,taskId,summaryUnavailable:true,warning:'UI_TASK_SUMMARY_LIMIT'});
      }
    }
    return {records,nextCursor:!limited&&available.length>limit?available[limit-1]:null,coverage:{complete:!limited&&!issues.length,directoryLimited:limited,issues}};
  }
  async mutate(taskId, action, {assertCurrent}={}) {
    return this.serial(taskId, async () => {
      const previous = await this.read(taskId), state = copy(previous);
      const result = await action(state);
      // Polling a held/empty role FIFO must not manufacture a task revision or
      // rotate its backup when the native action changed no data.
      if(JSON.stringify(state)===JSON.stringify(previous))return {state:copy(previous),result:copy(result??null)};
      delete state.recoveryWarning; state.updatedAt = this.clock();
      const filename = await this.within(taskId, "task.json");
      await this.atomic(filename + ".bak", JSON.stringify(previous, null, 2),{assertCurrent});
      await this.atomic(filename, JSON.stringify(state, null, 2),{assertCurrent});
      return {state: copy(state), result: copy(result ?? null)};
    });
  }
  async create({title = "Новый дизайн", settings = {}} = {},{commandId=null,assertCurrent}={}) {
    const fingerprint=crypto.createHash("sha256").update(JSON.stringify({title,settings})).digest("hex"),taskId = "design-" + (commandId?crypto.createHash("sha256").update(String(commandId)).digest("hex").slice(0,40):crypto.randomUUID().replace(/-/g, "").slice(0, 16));
    return this.serial(taskId,async()=>{
    if(commandId){let existing;try{existing=await this.readReadonly(taskId);}catch(error){if(error.code!=="ENOENT")throw error;}
      if(existing){if(existing.recoveryWarning||existing.assistantCreation?.commandId!==commandId||existing.assistantCreation?.fingerprint!==fingerprint)throw Object.assign(Error("Native UI creation identity changed."),{code:"UI_DESIGN_CREATION_CONFLICT"});return existing;}}
    assertCurrent?.();
    const initial = mergeSettings(defaults(),settings);
    const instructionSet=this.captureInstructions?await this.captureInstructions():null;
    require('./instruction-parts').resolve(instructionSet);
    const state = {format: "vsc.ui-design.task", taskId, projectId: this.projectId, title: String(title), createdAt: this.clock(), updatedAt: this.clock(),
      settings: initial, ...(instructionSet?{instructionSet,instructionSetHash:instructionSet.hash}:{}), phase: "discussion", hold: false, screens: [], materials: [], documents: Object.fromEntries(DOCUMENTS.map(key => [key, ""])),
      jobs: [], questions: [], chats: Object.fromEntries(ROLES.map(role => [role, {threadId: null, messages: [], draft: {text: "", materialIds: []}}])),
      currentAssembly: {theme: "base", selections: {}}, themes: [], demonstrations: [], receipts: [],...(commandId?{assistantCreation:{commandId,fingerprint}}:{})};
    await fs.mkdir(path.dirname(this.taskRoot(taskId)), {recursive: true});
    await fs.mkdir(this.taskRoot(taskId), {recursive: Boolean(commandId)});
    await this.atomic(await this.within(taskId, "task.json"), JSON.stringify(state, null, 2),{assertCurrent});
    await this.canvas(taskId);
    return copy(state);
    });
  }
  async list() {
    let entries; try { entries = await fs.readdir(path.join(this.root, "tasks"), {withFileTypes: true}); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
    return Promise.all(entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink()).map(async entry => {
      try { const state = await this.read(entry.name); return {taskId: state.taskId, title: state.title, phase: state.phase, hold: state.hold, updatedAt: state.updatedAt, warning: state.recoveryWarning}; }
      catch (error) { return {taskId: entry.name, title: entry.name, error: error.message}; }
    }));
  }
  async canvas(taskId) {
    if (!this.repositories.has(taskId)) {
      const opening = (async () => {
        const repository = new CanvasRepository({storeRoot: path.join(this.taskRoot(taskId), "workspace")});
        try { await fs.stat(repository.indexPath); await repository.loadIndex(); }
        catch (error) {
          if (error.code !== "ENOENT") throw error;
          await repository.initializeFromSnapshot({canvas: {width: 6000, height: 4000, zoom: 1, panX: 0, panY: 0}, nodes: [], layouts: [], connections: []}, {projectId: "ui-" + taskId, projectUuid: taskId});
        }
        return repository;
      })();
      this.repositories.set(taskId, opening);
      opening.catch(() => { if (this.repositories.get(taskId) === opening) this.repositories.delete(taskId); });
    }
    return this.repositories.get(taskId);
  }
  async command(repository) { return {baseRevision: (await repository.loadIndex()).project.revision, commandId: crypto.randomUUID(), authorization: {mode: "workspaceWrite"}}; }
  async putDocument(taskId, role, documentId, text, {jobId=null} = {}) {
    if (!ROLES.includes(role) || !DOCUMENTS.includes(documentId) || ![role, "interface", "preferences"].includes(documentId)) throw new Error("Этот документ не принадлежит роли.");
    return this.mutate(taskId, async state => {
      const value = String(text);
      const job=jobId&&state.jobs.find(j=>j.id===jobId);
      if(job?.scope){
        require("./job-scope").assertScopeWrite(state,job);
        const sha256=crypto.createHash("sha256").update(value).digest("hex"),relative=`documents/jobs/${id(jobId)}/${documentId}-${sha256}.md`,filename=await this.within(taskId,relative);
        await fs.mkdir(path.dirname(filename),{recursive:true});
        try{await fs.writeFile(filename,value,{flag:"wx"});}catch(error){if(error.code!=="EEXIST")throw error;if(await fs.readFile(filename,"utf8")!==value)throw new Error("Сохранённый адресный документ повреждён.");}
        (job.documents||={})[documentId]={relativePath:relative,basis:job.scope.basis,sha256};
        job.scope.basis=require("./job-scope").pageBasis(state,job.scope.screenId);
        job.documents[documentId].basis=job.scope.basis;
        if(documentId!==role)return documentId;
      }
      await this.atomic(await this.within(taskId, `documents/${documentId}.md`), value);
      state.documents[documentId] = value;
      return documentId;
    });
  }
  async proposePlan(taskId, units, options = {}) {
    return this.mutate(taskId, state => require("./page-plan").proposePlan(state, units, options));
  }
  async acceptPlan(taskId, options = {}) {
    return this.mutate(taskId, state => require("./page-plan").acceptPlan(state, options));
  }
  async setScreens(taskId, screens, {jobId=null} = {}) {
    return this.mutate(taskId, async state => {
      if (!Array.isArray(screens)) throw new Error("Нужен список экранов.");
      let next = copy(screens);const seen = new Set(),job=jobId&&state.jobs.find(j=>j.id===jobId);
      if(state.plan?.acceptedBy&&job&&!job.scope&&job.role!=="advisor")throw new Error("Компоновка принятого плана требует адресного поручения страницы.");
      if(job?.scope){
        require("./job-scope").assertScopeWrite(state,job);
        if(job.role!=="layout")throw new Error("Компоновку назначенного экрана изменяет компоновщик.");
        if(next.length!==1||next[0].id!==job.scope.screenId)throw new Error("Поручение относится к одному назначенному экрану.");
        const previous=state.screens.find(s=>s.id===job.scope.screenId);
        if(job.scope.partIds.length){
          if((next[0].parts||[]).some(p=>!job.scope.partIds.includes(p.id)))throw new Error("Часть вне порученной области.");
          next[0]={...previous,parts:previous.parts.map(p=>next[0].parts?.find(n=>n.id===p.id)||p)};
        }
        next=state.screens.some(s=>s.id===job.scope.screenId)?state.screens.map(s=>s.id===job.scope.screenId?next[0]:s):[...state.screens,next[0]];
      }
      for (const screen of next) {
        id(screen.id); if (seen.has(screen.id)) throw new Error("Экран повторяется."); seen.add(screen.id);
        const parts = new Set();
        for (const part of screen.parts || []) { id(part.id); if (parts.has(part.id)) throw new Error("Часть повторяется."); parts.add(part.id); }
        if(screen.relatedTo){if(!Array.isArray(screen.relatedTo))throw new Error("Связи окна должны быть списком.");for(const link of screen.relatedTo){id(link.screenId);if(link.partId)id(link.partId);}}
      }
      await this.syncScreenGroups(taskId,next);
      state.screens = next;
      require("./scene-selection").pruneRemovedSceneAreas(state);
      if(job?.scope)job.scope.basis=require("./job-scope").pageBasis(state,job.scope.screenId);
      return next;
    });
  }
  async syncScreenGroups(taskId, screens) {
      const repository = await this.canvas(taskId);
      for (const [index, screen] of screens.entries()) {
        const groupId = "screen-" + screen.id;
        const canvasIndex = await repository.loadIndex();
        if (!canvasIndex.groups[groupId]) await repository.createGroup(await this.command(repository), {id: groupId, content: {title: screen.title || screen.id, description: "Экран UI-дизайна"}, position: {x: index * 1100, y: 50}, size: {width: 1000, height: 760}});
        else if (canvasIndex.groups[groupId].title !== (screen.title || screen.id)) await repository.updateGroup(await this.command(repository), groupId, {contentPatch: {title: screen.title || screen.id}});
        for (const [partIndex, part] of (screen.parts || []).entries()) {
          const canvasIndex=await repository.loadIndex(), partId=partGroupId(canvasIndex,screen.id,part.id), existingPart=canvasIndex.groups[partId];
          if (!existingPart) await repository.createGroup(await this.command(repository), {id: partId, content: {title: part.title || part.id, description: "Часть экрана"}, parentGroupIds: [groupId], visualParentGroupId: groupId, position: {x: index * 1100 + 20 + (partIndex % 2) * 480, y: 100 + Math.floor(partIndex / 2) * 330}, size: {width: 460, height: 310}});
          else if (existingPart.title !== (part.title || part.id)) await repository.updateGroup(await this.command(repository), partId, {contentPatch: {title: part.title || part.id}});
        }
      }
  }
  async importMaterial(taskId, {sourcePath, resultId = crypto.randomUUID(), title, screenId = null, partId = null, kind = "reference", sourceMaterialId = null, themeId = null,jobId=null,assertCurrent} = {}) {
    id(resultId);
    return this.mutate(taskId, async state => {
      const existing = state.materials.find(item => item.resultId === resultId);
      if (existing) return existing;
      const job=jobId&&state.jobs.find(j=>j.id===jobId);
      if(job?.scope){require("./job-scope").assertScopeWrite(state,job);screenId ||= job.scope.screenId;if(screenId!==job.scope.screenId||partId&&job.scope.partIds.length&&!job.scope.partIds.includes(partId))throw new Error("Материал вне порученного экрана/частей.");}
      // A crash may occur after the genuine Canvas commit but before task.json.
      // Recover the already registered file instead of creating a second capsule.
      const committedRepository = await this.canvas(taskId), committedIndex = await committedRepository.loadIndex();
      for (const capsuleId of Object.keys(committedIndex.capsules)) {
        const committed = (await committedRepository.readCapsule(capsuleId)).body.content.uiDesignMaterial;
        if (committed?.resultId === resultId) {
          if (committed.id !== capsuleId || !(await fs.stat(await this.within(taskId, committed.relativePath))).isFile()) throw new Error("Сохранённый результат не содержит доступного файла.");
          state.materials.push(copy(committed)); return committed;
        }
      }
      if (!path.isAbsolute(sourcePath || "")) throw new Error("Нужен существующий файл материала.");
      const extension = path.extname(sourcePath).toLowerCase();
      if (!FORMATS.has(extension)) throw new Error("Поддерживаются PNG, JPG, WebP, TXT, MD, CSV, XLSX.");
      if (!(await fs.stat(sourcePath)).isFile()) throw new Error("Материал должен быть файлом.");
      if (screenId && !state.screens.some(screen => screen.id === screenId && (!partId || screen.parts?.some(part => part.id === partId)))) throw new Error("Область материала не найдена.");
      if (sourceMaterialId && !state.materials.some(item => item.id === sourceMaterialId)) throw new Error("Исходный вариант не найден.");
      if (themeId && themeId !== "base" && !(state.themes || []).some(theme => theme.id === themeId)) throw new Error("Вариация оформления не найдена.");
      const materialId = "material-" + crypto.randomUUID(), relativePath = `assets/${materialId}${extension}`;
      const target = await this.within(taskId, relativePath);
      await fs.mkdir(path.dirname(target), {recursive: true}); await fs.copyFile(sourcePath, target, require("fs").constants.COPYFILE_EXCL);
      const material = {id: materialId, resultId, title: String(title || path.basename(sourcePath)), relativePath, extension, screenId, partId, kind, sourceMaterialId, themeId, createdAt: this.clock(), size: (await fs.stat(target)).size, comment: ""};
      const repository = await this.canvas(taskId), groupId = screenId ? partId ? partGroupId(await repository.loadIndex(),screenId,partId) : "screen-"+screenId : null;
      if (!screenId && !(await repository.loadIndex()).groups.references) await repository.createGroup(await this.command(repository), {id: "references", content: {title: "Входящие материалы", description: "Референсы и описания"}, position: {x: -1050, y: 50}, size: {width: 980, height: 700}});
      const parent = groupId || "references";
      await repository.createCapsule(await this.command(repository), {id: materialId, content: {title: material.title, type: "micro", category: "UI-дизайн", uiDesignMaterial: material}, groupIds: [parent], visualParentGroupId: parent, position: {x: 30, y: 80}});
      state.materials.push(material);
      return material;
    },{assertCurrent});
  }
  async select(taskId, materialId, {jobId=null} = {}) {
    return this.mutate(taskId, state => {
      const material = state.materials.find(item => item.id === materialId);
      if(material?.kind==="scene")throw new Error("Сцена выбирается отдельно от основного вида.");
      const job=jobId&&state.jobs.find(j=>j.id===jobId);
      if(job?.scope){require("./job-scope").assertScopeWrite(state,job);if(material?.screenId!==job.scope.screenId||job.scope.partIds.length&&!job.scope.partIds.includes(material?.partId))throw new Error("Выбор вне порученной области.");}
      if (!material?.screenId || !state.screens.some(screen=>screen.id===material.screenId&&(!material.partId||screen.parts?.some(part=>part.id===material.partId)))) throw new Error("Назначьте материал текущему экрану перед применением.");
      if (material.themeId && material.themeId !== state.currentAssembly.theme) this.activateTheme(state, material.themeId);
      state.currentAssembly.selections[`${material.screenId}/${material.partId || "whole"}`] = materialId;
      if(job?.scope)job.scope.basis=require("./job-scope").pageBasis(state,job.scope.screenId);
      return material;
    });
  }
  async assign(taskId, materialId, screenId, partId = null, {jobId=null} = {}) {
    return this.mutate(taskId, async state => {
      const screen = state.screens.find(item => item.id === screenId), material = state.materials.find(item => item.id === materialId);
      const job=jobId&&state.jobs.find(j=>j.id===jobId);if(job?.scope){require("./job-scope").assertScopeWrite(state,job);if(screenId!==job.scope.screenId||material?.screenId&&material.screenId!==job.scope.screenId||job.scope.partIds.length&&!job.scope.partIds.includes(partId))throw new Error("Назначение вне порученной области.");}
      if (!screen || !material || (partId && !screen.parts?.some(item => item.id === partId))) throw new Error("Материал или область не найдены.");
      const repository = await this.canvas(taskId), parent = partId ? partGroupId(await repository.loadIndex(),screenId,partId) : "screen-"+screenId;
      await repository.setCapsuleMembership(await this.command(repository), materialId, {groupIds: [parent], visualParentGroupId: parent});
      const previousSceneKey=material.kind==="scene"&&material.screenId?`${material.screenId}/${material.partId||"whole"}`:null;
      material.screenId = screenId; material.partId = partId;
      if(previousSceneKey)require("./scene-selection").moveSceneSelection(state,material,previousSceneKey);
      await repository.updateCapsule(await this.command(repository), materialId, {contentPatch: {uiDesignMaterial: copy(material)}});
      if(job?.scope)job.scope.basis=require("./job-scope").pageBasis(state,job.scope.screenId);
      return material;
    });
  }
  async selectScene(taskId,sceneId,options={}) {return require("./scene-selection").selectScene(this,taskId,sceneId,options);}
  async approve(taskId, title = "Демонстрация", {screenId=null,jobId=null} = {}) {
    return this.mutate(taskId, state => {
      const job=jobId&&state.jobs.find(j=>j.id===jobId);if(job?.scope){require("./job-scope").assertScopeWrite(state,job);if(screenId!==job.scope.screenId)throw new Error("Принятие вне порученного экрана.");}
      const demonstration = {id: "demo-" + crypto.randomUUID(), title: String(title), createdAt: this.clock(), assembly: copy(state.currentAssembly), screens: copy(state.screens), preferences: copy(state.settings.preferences), themes: copy(state.themes || []), workingPreviews: copy(state.workingPreviews || []), materialAssignments:state.materials.map(item=>({id:item.id,screenId:item.screenId,partId:item.partId}))};
      if(screenId){
        if(!state.plan?.acceptedBy||!state.plan.units.some(u=>u.screenId===screenId))throw new Error("Экран не принадлежит принятому плану.");
        const review=[...state.jobs].reverse().find(j=>j.role==="reviewer"&&j.scope?.screenId===screenId&&require("./job-scope").isCurrent(state,j.scope));
        if(review?.status!=="complete"||review.result?.verdict!=="pass")throw new Error("Текущий экран ещё не имеет применимого pass проверки.");
        demonstration.acceptedPage={screenId,basis:require("./job-scope").pageBasis(state,screenId),reviewJobId:review.id};
      }
      state.demonstrations.push(demonstration); return demonstration;
    });
  }
  async useAsBase(taskId, demonstrationId) {
    return this.mutate(taskId, async state => {
      const saved = state.demonstrations.find(item => item.id === demonstrationId);
      if (!saved) throw new Error("Демонстрация не найдена.");
      await this.syncScreenGroups(taskId,saved.screens);
      const assignments=saved.materialAssignments || Object.entries(saved.assembly.selections).map(([key,materialId])=>{const [screenId,partId]=key.split("/");return {id:materialId,screenId,partId:partId==="whole" ? null : partId};});
      const repository=await this.canvas(taskId);
      for(const assignment of assignments){
        const material=state.materials.find(item=>item.id===assignment.id);if(!material)continue;
        const parent=assignment.screenId ? assignment.partId ? partGroupId(await repository.loadIndex(),assignment.screenId,assignment.partId) : "screen-"+assignment.screenId : "references";
        await repository.setCapsuleMembership(await this.command(repository),material.id,{groupIds:[parent],visualParentGroupId:parent});
        material.screenId=assignment.screenId;material.partId=assignment.partId;
        await repository.updateCapsule(await this.command(repository),material.id,{contentPatch:{uiDesignMaterial:copy(material)}});
      }
      state.currentAssembly = copy(saved.assembly); state.screens = copy(saved.screens);
      if (saved.preferences) state.settings.preferences = copy(saved.preferences);
      if (saved.themes) state.themes = [...copy(saved.themes),...(state.themes||[]).filter(theme=>!saved.themes.some(item=>item.id===theme.id))];
      return state.currentAssembly;
    });
  }
  async createTheme(taskId, title, description = "") {
    if (!String(title || "").trim()) throw new Error("Укажите название вариации оформления.");
    return this.mutate(taskId, state => {
      state.themes ||= [];
      if (!state.themes.some(item => item.id === "base")) state.themes.push({id:"base", title:"Основная", description:"", assembly:copy(state.currentAssembly), preferences:copy(state.settings.preferences)});
      const theme={id:"theme-"+crypto.randomUUID(),title:String(title),description:String(description),baseThemeId:state.currentAssembly.theme,assembly:copy(state.currentAssembly),preferences:copy(state.settings.preferences),createdAt:this.clock()};
      theme.assembly.theme=theme.id;state.themes.push(theme);return theme;
    });
  }
  activateTheme(state, themeId) {
    const theme=(state.themes || []).find(item=>item.id===themeId);
    if (!theme) throw new Error("Вариация оформления не найдена.");
    const previous=state.themes.find(item=>item.id===state.currentAssembly.theme);
    if(previous) {previous.assembly=copy(state.currentAssembly);previous.preferences=copy(state.settings.preferences);}
    state.currentAssembly=copy(theme.assembly);state.settings.preferences=copy(theme.preferences);
  }
  async useTheme(taskId, themeId) {return this.mutate(taskId,state=>{this.activateTheme(state,themeId);return state.currentAssembly;});}
  async materialPath(taskId, materialId) {
    const state = await this.read(taskId), material = state.materials.find(item => item.id === materialId);
    if (!material) throw new Error("Материал не найден.");
    return this.within(taskId, material.relativePath);
  }
  async readMaterial(taskId, materialId) {
    const filename = await this.materialPath(taskId, materialId), extension = path.extname(filename);
    if ([".txt", ".md", ".csv"].includes(extension)) return {kind: "text", text: await fs.readFile(filename, "utf8")};
    if (extension === ".xlsx") return {kind: "table", path: filename, text: await require("./xlsx-text").readXlsxText(filename), available: true};
    return {kind: "image", path: filename};
  }
  async readMaterialReadonly(taskId,materialId,{signal,maxBytes=1024*1024,snapshot=null}={}){
    return this.#readAssetReadonly(taskId,materialId,{signal,maxBytes,snapshot});
  }
  async readWorkingPreviewReadonly(taskId,previewId,{signal,maxBytes=1024*1024,snapshot=null}={}){
    return this.#readAssetReadonly(taskId,previewId,{signal,maxBytes,snapshot,workingPreview:true});
  }
  async #readAssetReadonly(taskId,materialId,{signal,maxBytes,snapshot,workingPreview=false}){
    const {invariant}=require('../multi-project/errors'),{savedRevision}=require('../multi-project/control-center-read-utils'),{readBoundedBuffer}=require('../multi-project/bounded-file-read');
    id(materialId);const state=snapshot??await this.readReadonly(taskId,{signal});
    invariant(state.taskId===taskId&&state.projectId===this.projectId&&Array.isArray(state.materials),'TARGET_MISMATCH','Captured native UI material snapshot belongs to another task.');
    const matches=(workingPreview?state.workingPreviews||[]:state.materials).filter(item=>item.id===materialId);invariant(matches.length===1,'TARGET_MISMATCH','Native UI material identity is absent or ambiguous.');const material=matches[0];
    invariant(material&&typeof material.relativePath==='string'&&material.relativePath.startsWith('assets/'),'TARGET_MISMATCH','Native UI material is not recorded in this task.');
    if(workingPreview)invariant(material.relativePath===`assets/${materialId}.html`,'TARGET_MISMATCH','Native working preview has a different asset identity.');
    const filename=await this.within(taskId,material.relativePath),extension=path.extname(filename).toLowerCase(),relativeAsset=path.relative(path.join(this.taskRoot(taskId),'assets'),filename);
    invariant(relativeAsset&&!relativeAsset.startsWith('..')&&!path.isAbsolute(relativeAsset),'TARGET_MISMATCH','Native UI material escaped its asset namespace.');invariant(workingPreview?extension==='.html':FORMATS.has(extension),'CENTER_DETAIL_UNAVAILABLE','Native UI material format is unavailable.');
    const handle=await fs.open(filename,require('node:fs').constants.O_RDONLY|(require('node:fs').constants.O_NOFOLLOW||0));let bytes;
    try{const before=await handle.stat();invariant(before.isFile(),'CENTER_DETAIL_UNAVAILABLE','Native UI material is not a file.');bytes=await readBoundedBuffer(handle,{signal,maxBytes});const after=await handle.stat(),named=await fs.lstat(filename);
      invariant(!named.isSymbolicLink()&&['dev','ino','size','mtimeMs','ctimeMs'].every(key=>before[key]===after[key]&&after[key]===named[key])&&bytes.length===before.size,'CENTER_READ_CHANGED','Native UI material changed during read.');
    }finally{await handle.close();}
    await this.within(taskId,material.relativePath);invariant(savedRevision(state)===savedRevision(await this.readReadonly(taskId,{signal})),'CENTER_READ_CHANGED','Native UI material binding changed during read.');
    const sha256=crypto.createHash('sha256').update(bytes).digest('hex'),metadata={material,sha256,bytes:bytes.length,version:'current-owned-copy',acceptedVersionKnown:false,sourceRevision:savedRevision([state,sha256]),coverage:{complete:!state.recoveryWarning,source:'native-ui-material',...(state.recoveryWarning?{code:'UI_TASK_BACKUP_SNAPSHOT'}:{})}};
    if(workingPreview){invariant(!material.sha256||material.sha256===sha256,'UI_WORKING_PREVIEW_CHANGED','Native working preview differs from its saved import hash.');return {...metadata,kind:'working-preview',previewKind:material.kind??'sample',text:new TextDecoder('utf-8',{fatal:true}).decode(bytes),importHashMatches:material.sha256?true:null,rendering:'native-isolated-view-required',coverage:{...metadata.coverage,source:'native-ui-working-preview',...(!material.sha256?{complete:false,code:'UI_PREVIEW_IMPORT_HASH_NOT_RECORDED'}:{})}};}
    if(['.txt','.md','.csv'].includes(extension))return {...metadata,kind:'text',text:new TextDecoder('utf-8',{fatal:true}).decode(bytes)};
    if(extension==='.xlsx')return {...metadata,kind:'table',previewAvailable:false,coverage:{...metadata.coverage,complete:false,code:'UI_TABLE_PREVIEW_NOT_CONNECTED'}};
    const mime=extension==='.png'?'image/png':extension==='.webp'?'image/webp':'image/jpeg';
    return {...metadata,kind:'image',mime,dataUrl:`data:${mime};base64,${bytes.toString('base64')}`};
  }
}

module.exports = {UiDesignTaskStore, ROLES, DOCUMENTS, FORMATS, defaults, mergeSettings};
