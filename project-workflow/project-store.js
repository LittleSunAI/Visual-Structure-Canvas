"use strict";

const crypto = require("crypto");
const path = require("path");
const {
  serializeProjectRecord,
  deserializeProjectRecord,
  serializeProjectTaskRecord,
  deserializeProjectTaskRecord,
  serializeProjectRunState,
  deserializeProjectRunState,
  serializeRunEvent,
  deserializeRunEvent
} = require("./authoritative-records");
const {ProjectWorkflowStorageAdapter} = require("./project-storage-adapter");
const {createRunTurnReadIndex}=require('./project-turn-observation');

const JOURNAL_LINE_VERSION = "ProjectRunJournalLine.v1";

function storeError(message, code, cause = null) {
  const error = new Error(message, cause ? {cause} : undefined);
  error.code = code;
  return error;
}

function revisionConflict(kind, expected, actual) {
  return storeError(`${kind} revision conflict: expected ${expected}, actual ${actual}.`, "PROJECT_STORE_REVISION_CONFLICT");
}

function reconcile(message, cause = null) {
  return storeError(message, "RECONCILE_REQUIRED", cause);
}

function sameSerialized(left, right, serializer) {
  return Boolean(left) && serializer(left) === serializer(right);
}

function serializeEventLine(event) {
  const normalizedEvent = JSON.parse(serializeRunEvent(event));
  const eventJson = JSON.stringify(normalizedEvent);
  const checksum = `sha256:${crypto.createHash("sha256").update(eventJson, "utf8").digest("hex")}`;
  return JSON.stringify({schemaVersion: JOURNAL_LINE_VERSION, checksum, event: normalizedEvent});
}

function deserializeEventLine(line) {
  let envelope;
  try { envelope = JSON.parse(line); }
  catch (error) { throw reconcile("Project events journal contains a line that is not valid JSON.", error); }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw reconcile("Project events journal entry must be an object.");
  }
  const keys = Object.keys(envelope).sort();
  if (keys.length !== 3 || keys[0] !== "checksum" || keys[1] !== "event" || keys[2] !== "schemaVersion") {
    throw reconcile("Project events journal entry has an invalid physical envelope.");
  }
  if (envelope.schemaVersion !== JOURNAL_LINE_VERSION || !/^sha256:[a-f0-9]{64}$/u.test(envelope.checksum)) {
    throw reconcile("Project events journal entry has an unsupported envelope or checksum.");
  }
  let event;
  try { event = deserializeRunEvent(JSON.stringify(envelope.event)); }
  catch (error) { throw reconcile("Project events journal contains an invalid RunEvent.", error); }
  const normalizedEvent = JSON.parse(serializeRunEvent(event));
  const eventJson = JSON.stringify(normalizedEvent);
  const checksum = `sha256:${crypto.createHash("sha256").update(eventJson, "utf8").digest("hex")}`;
  if (checksum !== envelope.checksum) throw reconcile("Project events journal entry checksum does not match its RunEvent.");
  return event;
}

function replayKey(event) {
  const invokeKey = event.payload?.invokeKey;
  return invokeKey ? `${event.type}\u0000${event.workItemId || ""}\u0000${invokeKey}` : null;
}

function replaySignature(event) {
  const copy = JSON.parse(serializeRunEvent(event));
  delete copy.eventId;
  delete copy.at;
  return JSON.stringify(copy);
}

class ProjectWorkflowStore {
  constructor({dataRoot, adapter = null, maxSegmentLength, ownerEpoch, layout = null, documentRevisionExists = null, onTransitionCommitted = null} = {}) {
    if (typeof documentRevisionExists !== "function") {
      throw storeError("documentRevisionExists resolver is required.", "PROJECT_DOCUMENT_REVISION_RESOLVER_REQUIRED");
    }
    this.adapter = adapter || new ProjectWorkflowStorageAdapter({dataRoot, maxSegmentLength, ownerEpoch, layout});
    this.paths = this.adapter.paths;
    this.documentRevisionExists = documentRevisionExists;
    this.onTransitionCommitted=typeof onTransitionCommitted==="function"?onTransitionCommitted:null;
  }

  ensure() {
    return this.adapter.ensure();
  }

  async readProject(projectId) {
    const paths = this.paths.project(projectId);
    return this.#readRecord(paths.record, deserializeProjectRecord, value => value.projectId === paths.id, "project record identity");
  }

  async saveProject(record, {expectedLineageRevision = null, expectedSettingsRevision = null,beforeCommit} = {}) {
    if(beforeCommit!==undefined&&typeof beforeCommit!=='function')throw storeError('Native settings guard must be a trusted callback.','PROJECT_STORE_INVALID_ARGUMENT');
    const serialized = serializeProjectRecord(record);
    if(this.paths.layout&&record.parentProjectId)this.paths.layout.bindVariant(record.projectId,record.parentProjectId);
    const paths = this.paths.project(record.projectId);
    return this.adapter.withLock(paths.root, async () => {
      const current = await this.#readRecord(paths.record, deserializeProjectRecord, value => value.projectId === paths.id, "project record identity");
      this.#checkExpected("ProjectRecord", expectedLineageRevision, current?.lineageRevision || 0);
      this.#checkExpected("ProjectSettings", expectedSettingsRevision, current?.projectSettingsRevision || 0);
      if (current && record.projectUuid !== current.projectUuid) throw reconcile("ProjectRecord logical identity changed inside one physical namespace.");
      await beforeCommit?.();
      await this.adapter.writeSerializedJson(paths.record, serialized);
      return record;
    });
  }

  async updateProjectSettings(projectId, updater,{beforeCommit}={}) {
    if(beforeCommit!==undefined&&typeof beforeCommit!=='function')throw storeError('Native settings guard must be a trusted callback.','PROJECT_STORE_INVALID_ARGUMENT');
    if (typeof updater !== "function") throw storeError("Project settings updater is required.", "PROJECT_STORE_INVALID_ARGUMENT");
    const paths = this.paths.project(projectId);
    return this.adapter.withLock(paths.root, async () => {
      const current = await this.#readRecord(paths.record, deserializeProjectRecord, value => value.projectId === paths.id, "project record identity");
      if (!current) throw storeError(`Project ${paths.id} does not exist.`, "PROJECT_STORE_NOT_FOUND");
      const next = await updater(current);
      if (!next || next.projectId !== current.projectId || next.projectUuid !== current.projectUuid || next.lineageRevision !== current.lineageRevision) {
        throw storeError("Project settings update changed the project identity or lineage.", "PROJECT_STORE_INVALID_ARGUMENT");
      }
      if (next === current) return current;
      const serialized=serializeProjectRecord(next);await beforeCommit?.();
      await this.adapter.writeSerializedJson(paths.record,serialized);
      return next;
    });
  }

  async saveProjectMapState(projectId,{projectMapState,expectedLineageRevision=null,updatedAt}={}){
    const paths=this.paths.project(projectId);
    return this.adapter.withLock(paths.root,async()=>{
      const current=await this.#readRecord(paths.record,deserializeProjectRecord,value=>value.projectId===paths.id,"project record identity");
      if(!current)throw storeError(`Project ${paths.id} does not exist.`,"PROJECT_STORE_NOT_FOUND");
      this.#checkExpected("ProjectRecord",expectedLineageRevision,current.lineageRevision);
      const next={...current,lineageRevision:current.lineageRevision+1,projectMapState,updatedAt:updatedAt||current.updatedAt};
      const serialized=serializeProjectRecord(next);
      await this.adapter.writeSerializedJson(paths.record,serialized);
      return next;
    });
  }

  async bootstrapProject({project,task,documentRevisionExists=null}){
    const projectSerialized=serializeProjectRecord(project),taskSerialized=serializeProjectTaskRecord(task),projectPaths=this.paths.project(project.projectId),taskPaths=this.paths.task(project.projectId,task.taskId);
    if(task.projectId!==project.projectId)throw storeError("Bootstrap project/task identities do not match.","PROJECT_STORE_INVALID_ARGUMENT");
    if(documentRevisionExists!==null&&typeof documentRevisionExists!=="function")throw storeError("Bootstrap documentRevisionExists must be a function.","PROJECT_STORE_INVALID_ARGUMENT");
    await this.#assertDocumentReferenceExists(task.currentTaskDraftRef,"ProjectTaskRecord.currentTaskDraftRef",documentRevisionExists||this.documentRevisionExists);
    return this.adapter.withLock(projectPaths.root,async()=>{
      const [currentProject,currentTask]=await Promise.all([this.#readRecord(projectPaths.record,deserializeProjectRecord,value=>value.projectId===projectPaths.id,"project record identity"),this.#readRecord(taskPaths.taskRecord,deserializeProjectTaskRecord,value=>value.projectId===projectPaths.id&&value.taskId===taskPaths.taskId,"task record identity")]);
      if(currentProject&&currentTask)return {project:currentProject,task:currentTask,created:false};
      if(currentTask&&!currentProject){
        if(currentTask.currentTaskDraftRef!==task.currentTaskDraftRef)throw reconcile("Project bootstrap task conflicts with the requested initial generation.");
        await this.adapter.writeSerializedJson(projectPaths.record,projectSerialized);return {project,task:currentTask,created:true,recovered:true};
      }
      if(currentProject&&!currentTask)throw reconcile("Project bootstrap is partially committed with no initial task and requires explicit reconciliation.");
      await this.adapter.writeSerializedJson(taskPaths.taskRecord,taskSerialized);
      try{await this.adapter.writeSerializedJson(projectPaths.record,projectSerialized);}catch(error){await this.adapter.fs.rm(taskPaths.taskRecord,{force:true}).catch(()=>{});throw error;}
      return {project,task,created:true};
    });
  }

  // Called by the native scheduler only after an actual turn/start ACK. Creating
  // a task, selecting its chat or merely queuing a run never writes this link.
  recordWorkflowExecution({projectId,taskId,runId,workItemId,attemptNo,threadId,turnId}){
    const paths=this.paths.project(projectId);
    return this.adapter.withLock(paths.root,async()=>{
      const project=await this.#readRecord(paths.record,deserializeProjectRecord,value=>value.projectId===paths.id,'execution context project identity');
      if(!project)throw storeError('Execution context project is unavailable.','PROJECT_STORE_NOT_FOUND');
      const run=await this.readRunStateReadonly(projectId,runId),item=run?.workItems[workItemId];
      if(!run||run.taskId!==taskId||!item||item.attemptNo!==attemptNo||!['RUNNING','WAITING'].includes(item.state))throw storeError('Confirmed turn belongs to another native assignment.','PROJECT_EXECUTION_CONTEXT_MISMATCH');
      const proof={workItemId,attemptNo,threadId,turnId},prior=project.workflowExecutionContext;
      const context={revision:(prior?.revision||0)+1,projectId,taskId,runId,firstConfirmedTurn:proof};
      // Validate every supplied native ID even when this run is already the
      // retained context; a bad later callback is never an acknowledgement.
      serializeProjectRecord({...project,workflowExecutionContext:context});
      if(prior?.runId===runId&&prior.taskId===taskId)return {context:prior,replayed:true};
      await this.adapter.writeSerializedJson(paths.record,serializeProjectRecord({...project,workflowExecutionContext:context}));
      return {context,replayed:false};
    });
  }

  async readTask(projectId, taskId) {
    const paths = this.paths.task(projectId, taskId);
    const task = await this.#readRecord(paths.taskRecord, deserializeProjectTaskRecord, value => value.projectId === paths.id && value.taskId === paths.taskId, "task record identity");
    if (task?.latestTaskSnapshotRef) await this.#assertDocumentReferenceExists(task.latestTaskSnapshotRef, "ProjectTaskRecord.latestTaskSnapshotRef");
    return task;
  }

  async withActiveTask(projectId,taskId,expectedLifecycleRevision,operation){
    const paths=this.paths.task(projectId,taskId);
    return this.adapter.withLock(paths.taskRecord,async()=>{
      const task=await this.#readRecord(paths.taskRecord,deserializeProjectTaskRecord,value=>value.projectId===paths.id&&value.taskId===paths.taskId,"task record identity");
      if(!task||task.recordStatus!=="ACTIVE"||(task.lifecycleRevision||0)!==expectedLifecycleRevision)throw storeError("Project task is no longer active.","PROJECT_CENTER_TASK_IN_TRASH");
      return operation(task);
    });
  }

  async saveTask(record, {expectedTaskGeneration = null, expectedLifecycleRevision = null, expectedTransferRevision = null, beforeCommit} = {}) {
    if(beforeCommit!==undefined&&typeof beforeCommit!=="function")throw storeError("Native task guard must be a trusted callback.","PROJECT_STORE_INVALID_ARGUMENT");
    const serialized = serializeProjectTaskRecord(record);
    const paths = this.paths.task(record.projectId, record.taskId);
    return this.adapter.withLock(paths.taskRecord, async () => {
      const current = await this.#readRecord(paths.taskRecord, deserializeProjectTaskRecord, value => value.projectId === paths.id && value.taskId === paths.taskId, "task record identity");
      this.#checkExpected("ProjectTaskRecord", expectedTaskGeneration, current?.currentTaskGeneration || 0);
      if(expectedTransferRevision!==null&&current?.transferRevision!==expectedTransferRevision)throw revisionConflict("ProjectTaskRecord transfer",expectedTransferRevision,current?.transferRevision??null);
      const actualLifecycle=current?.lifecycleRevision||0;
      if(expectedLifecycleRevision!==null&&expectedLifecycleRevision!==actualLifecycle)throw revisionConflict("ProjectTaskRecord lifecycle",expectedLifecycleRevision,actualLifecycle);
      if(current&&(record.lifecycleRevision||0)!==actualLifecycle&&expectedLifecycleRevision===null)throw revisionConflict("ProjectTaskRecord lifecycle",record.lifecycleRevision||0,actualLifecycle);
      if(current&&record.lifecycleRevision!==undefined&&(record.lifecycleRevision<actualLifecycle||record.lifecycleRevision>actualLifecycle+1))throw storeError("ProjectTaskRecord lifecycle revision must advance once.","PROJECT_STORE_INVALID_ARGUMENT");
      if (record.latestTaskSnapshotRef) await this.#assertDocumentReferenceExists(record.latestTaskSnapshotRef, "ProjectTaskRecord.latestTaskSnapshotRef");
      await beforeCommit?.();
      await this.adapter.writeSerializedJson(paths.taskRecord, serialized);
      return record;
    });
  }

  async createTaskDraft(record,{beforeCommit}={}) {
    if(!record.preparation||record.runIds.length||record.selectedRunId||record.currentTaskGeneration!==1||record.transferRevision!==0)throw storeError("New task must be an independent preparation.","PROJECT_STORE_INVALID_ARGUMENT");
    serializeProjectTaskRecord(record);
    const paths=this.paths.task(record.projectId,record.taskId);
    return this.adapter.withLock(paths.taskRecord,async()=>{
      const current=await this.#readRecord(paths.taskRecord,deserializeProjectTaskRecord,value=>value.projectId===record.projectId&&value.taskId===record.taskId,"task draft identity");
      if(current){
        if(current.preparation?.creationCommandId!==record.preparation.creationCommandId||current.preparation?.creationHash!==record.preparation.creationHash)throw storeError("Creation identity was reused with different content.","PROJECT_CENTER_COMMAND_CONFLICT");
        await beforeCommit?.();return {task:current,replayed:true};
      }
      const project=await this.readProject(record.projectId);
      if(!project||project.projectSettingsRevision!==record.preparation.baseProjectSettingsRevision)throw revisionConflict("Project draft settings",record.preparation.baseProjectSettingsRevision,project?.projectSettingsRevision??null);
      // This is already the namespace writer. listTasks only reads; never call
      // saveTask here, which would wait on this very same namespace lock.
      const tasks=await this.listTasks(record.projectId,{includeTombstoned:true});
      const next={...record,waitingOrder:tasks.reduce((max,item)=>Math.max(max,item.waitingOrder),-1)+1};
      const serialized=serializeProjectTaskRecord(next);await beforeCommit?.();await this.adapter.writeSerializedJson(paths.taskRecord,serialized);
      return {task:next,replayed:false};
    });
  }

  async readRunState(projectId, runId) {
    const paths = this.paths.run(projectId, runId);
    return this.adapter.withLock(paths.runRoot, async () => {
      const state = await this.#readRecord(paths.state, deserializeProjectRunState, value => value.projectId === paths.id && value.runId === paths.runId, "run state identity");
      await this.#readEventsUnlocked(paths, state);
      await this.#assertRunDocumentReferencesExist(state);
      return state;
    });
  }

  async readRunEvents(projectId, runId) {
    const paths = this.paths.run(projectId, runId);
    return this.adapter.withLock(paths.runRoot, async () => {
      const state = await this.#readRecord(paths.state, deserializeProjectRunState, value => value.projectId === paths.id && value.runId === paths.runId, "run state identity");
      await this.#assertRunDocumentReferencesExist(state);
      return this.#readEventsUnlocked(paths, state);
    });
  }

  async readProjectReadonly(projectId, options = {}) {
    const paths = this.paths.project(projectId,{readonly:true});
    return this.#readRecordReadonly(paths.record, deserializeProjectRecord, value => value.projectId === paths.id, 'project record identity', {...options,projectId:paths.id});
  }

  async readTaskReadonly(projectId, taskId, options = {}) {
    const paths = this.paths.task(projectId, taskId,{readonly:true});
    return this.#readRecordReadonly(paths.taskRecord, deserializeProjectTaskRecord, value => value.projectId === paths.id && value.taskId === paths.taskId, 'task record identity', {...options,projectId:paths.id});
  }

  // Identity/revision observation only. A command receipt still needs its
  // validated journal event; this method is not recovery or execution proof.
  async readRunStateReadonly(projectId,runId,options={}){
    const paths=this.paths.run(projectId,runId,{readonly:true});
    return this.#readRecordReadonly(paths.state,deserializeProjectRunState,value=>value.projectId===paths.id&&value.runId===paths.runId,'run state identity',{...options,projectId:paths.id});
  }

  async readExecutionControlReceiptReadonly(projectId,runId,commandId,{signal,maxJournalBytes=8*1024*1024,maxLineBytes=512*1024}={}){
    if(typeof commandId!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/u.test(commandId))throw storeError("Invalid execution command identity.","PROJECT_STORE_INVALID_ARGUMENT");
    const paths=this.paths.run(projectId,runId,{readonly:true}),state=await this.readRunStateReadonly(projectId,runId,{signal});
    if(!state)throw reconcile("Execution receipt run is absent.");
    let receipt=null,count=0;const ids=new Set();
    for await(const line of this.adapter.readLinesReadonly(paths.events,{signal,maxBytes:maxJournalBytes,maxLineBytes,projectId:paths.id})){
      const event=deserializeEventLine(line);
      if(event.projectId!==paths.id||event.runId!==paths.runId||ids.has(event.eventId))throw reconcile("Execution receipt journal identity is invalid.");
      ids.add(event.eventId);this.#assertJournalEvent(event,state,count++);
      if(count>100000)throw storeError("Execution receipt journal exceeds its event budget.","PROJECT_STORE_READ_LIMIT");
      if(event.payload?.command==="SET_EXECUTION_CONTROL"&&event.payload.executionControl?.commandId===commandId){if(receipt)throw reconcile("Execution command receipt is duplicated.");receipt=event;}
    }
    this.#assertJournalLength(count,state,false);await this.assertRunSnapshotCurrentReadonly(state,{signal});return receipt;
  }

  async assertRunSnapshotCurrentReadonly(state,{signal}={}){
    const paths=this.paths.run(state.projectId,state.runId,{readonly:true});
    const latest=await this.#readRecordReadonly(paths.state,deserializeProjectRunState,value=>value.projectId===paths.id&&value.runId===paths.runId,'run state identity',{signal,projectId:paths.id});
    if(!sameSerialized(state,latest,serializeProjectRunState))throw storeError('Native run changed during section read.','PROJECT_STORE_READ_CHANGED');
  }

  // A coherent, validated cold/legacy snapshot for presentation. This is not
  // recovery authority and intentionally performs no ensure/lock/repair/write.
  async readRunSnapshotReadonly(projectId, runId, {signal, maxJournalBytes = 64 * 1024 * 1024, maxLineBytes = 1024 * 1024, eventTail = 32,eventPage=null,turnLimit=0,turnPage=null,documentRevisionExists=this.documentRevisionExists} = {}) {
    if (!Number.isSafeInteger(eventTail) || eventTail < 0 || eventTail > 100) throw storeError('Invalid event tail limit.', 'PROJECT_STORE_INVALID_ARGUMENT');
    if(eventPage!==null&&(!eventPage||!Number.isSafeInteger(eventPage.offset)||eventPage.offset<0||!Number.isSafeInteger(eventPage.limit)||eventPage.limit<1||eventPage.limit>100))throw storeError('Invalid native journal page.', 'PROJECT_STORE_INVALID_ARGUMENT');
    const paths = this.paths.run(projectId, runId,{readonly:true});
    const readState = () => this.#readRecordReadonly(paths.state, deserializeProjectRunState, value => value.projectId === paths.id && value.runId === paths.runId, 'run state identity', {signal,projectId:paths.id});
    const state = await readState(), ids = new Set(), events = [],turnIndex=turnLimit?createRunTurnReadIndex({projectId:paths.id,limit:turnLimit,page:turnPage}):null; let count = 0;
    for await (const line of this.adapter.readLinesReadonly(paths.events, {signal, maxBytes:maxJournalBytes, maxLineBytes,projectId:paths.id})) {
      const event = deserializeEventLine(line);
      if (event.projectId !== paths.id || event.runId !== paths.runId || ids.has(event.eventId)) throw reconcile('Project events journal identity or eventId is invalid.');
      ids.add(event.eventId);
      this.#assertJournalEvent(event, state, count++);
      turnIndex?.accept(event);
      if(eventPage){if(count-1>=eventPage.offset&&events.length<eventPage.limit)events.push(event);}
      else if (eventTail) { events.push(event); if (events.length > eventTail) events.shift(); }
    }
    this.#assertJournalLength(count, state, false);
    if(eventPage&&(eventPage.offset>count||count>0&&eventPage.offset===count))throw storeError('Native journal page is outside the captured source.', 'PROJECT_STORE_READ_CHANGED');
    await this.#assertRunDocumentReferencesExist(state,documentRevisionExists);
    const latest = await readState();
    if (state === null ? latest !== null : !sameSerialized(state, latest, serializeProjectRunState)) throw storeError('Native run changed during passive read.', 'PROJECT_STORE_READ_CHANGED');
    return {state, events,...(eventPage?{eventPage:{offset:eventPage.offset,total:count,nextOffset:eventPage.offset+events.length<count?eventPage.offset+events.length:null}}:{}),...(turnIndex?{turns:turnIndex.result()}:{}), coverage:{completeNativeJournal:true, journalEventCount:count, returnedEvents:events.length,eventsArePage:Boolean(eventPage),eventsAreTail:!eventPage&&count > events.length}, sourceRevision:state?.stateRevision ?? null};
  }

  async listTasksReadonly(projectId,{afterId=null,limit=30,maxEntries=5000,signal,includeTombstoned=false}={}){
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>10000)throw storeError('Invalid native task page budget.','PROJECT_STORE_INVALID_ARGUMENT');
    if(afterId!==null)this.paths.task(projectId,afterId,{readonly:true});
    const paths=this.paths.project(projectId,{readonly:true}),directory=this.adapter.assertReadonlyTarget(paths.tasks,paths.id),names=[],issues=[];let handle,limited=false,before;
    const key=value=>process.platform==='win32'?value.toLowerCase():value;
    const canonicalDirectory=async()=>{const base=await this.adapter.fs.realpath(this.paths.dataRoot);return key(await this.adapter.fs.realpath(directory))===key(path.resolve(base,path.relative(this.paths.dataRoot,directory)));};
    try{signal?.throwIfAborted();if(!await canonicalDirectory())throw storeError('Linked native task namespace is unavailable.','PROJECT_STORE_ACCESS_DENIED');before=await this.adapter.fs.stat(directory);handle=await this.adapter.fs.opendir(directory);}catch(error){if(error.code==='ENOENT')return {records:[],nextCursor:null,coverage:{complete:true,storeAbsent:true}};throw error;}
    try{let entry,scanned=0;while((entry=await handle.read())){signal?.throwIfAborted();if(++scanned>maxEntries){limited=true;break;}if(entry.isSymbolicLink()){issues.push({code:'PROJECT_TASK_LINK'});continue;}if(entry.isFile()&&entry.name.endsWith('.json')){if(/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}\.json$/u.test(entry.name))names.push(entry.name);else issues.push({code:'PROJECT_TASK_NAME_INVALID'});}}}finally{await handle.close();}
    const physicalAfter=afterId===null?null:this.paths.task(projectId,afterId,{readonly:true}).taskStorageKey+'.json',available=names.sort().filter(name=>physicalAfter===null||name>physicalAfter),records=[];
    for(const name of available.slice(0,limit)){
      signal?.throwIfAborted();
      try{const record=await this.#readRecordReadonly(path.join(directory,name),deserializeProjectTaskRecord,value=>value.projectId===paths.id&&this.paths.task(paths.id,value.taskId,{readonly:true}).taskStorageKey+'.json'===name,'task record physical namespace',{signal,projectId:paths.id});
        if(!record)throw reconcile('Listed native task is absent.');if(includeTombstoned||!['TOMBSTONED','DELETING'].includes(record.recordStatus))records.push(record);
      }catch(error){if(signal?.aborted)throw error;issues.push({code:'PROJECT_TASK_UNAVAILABLE'});}
    }
    const after=await this.adapter.fs.stat(directory);
    if(!await canonicalDirectory()||before.dev!==after.dev||before.ino!==after.ino)throw storeError('Native task namespace changed during read.','PROJECT_STORE_READ_CHANGED');
    if(before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)issues.push({code:'PROJECT_TASK_DIRECTORY_CHANGED'});
    return {records,nextCursor:!limited&&available.length>limit?available[limit-1].slice(0,-5):null,coverage:{complete:!limited&&!issues.length,directoryLimited:limited,issues}};
  }

  async commitRunTransition(input, options = {}) {
    const beforeCommit=Object.hasOwn(input??{},'beforeCommit')?input.beforeCommit:options.beforeCommit;
    if(beforeCommit!==undefined&&typeof beforeCommit!=='function')throw storeError('Native transition guard must be a trusted callback.','PROJECT_STORE_INVALID_ARGUMENT');
    const state = input?.state || input;
    const event = input?.event || options.event;
    const expectedStateRevision = input?.state ? input.expectedStateRevision : options.expectedStateRevision;
    const expectedLifecycleRevision = input?.state ? input.expectedLifecycleRevision : options.expectedLifecycleRevision;
    const stateSerialized = serializeProjectRunState(state);
    const eventSerialized = serializeEventLine(event);
    const paths = this.paths.run(state.projectId, state.runId);
    if (event.projectId !== state.projectId || event.taskId !== state.taskId || event.runId !== state.runId || event.generation !== state.generation) {
      throw storeError("Run transition state and event identities must match.", "PROJECT_STORE_INVALID_ARGUMENT");
    }
    if (!Number.isInteger(expectedStateRevision) || expectedStateRevision < 0) {
      throw storeError("commitRunTransition requires expectedStateRevision.", "PROJECT_STORE_INVALID_ARGUMENT");
    }
    if (event.expectedStateRevision !== expectedStateRevision || state.stateRevision !== expectedStateRevision + 1) {
      throw storeError("Run transition must bind the event to the predecessor and advance stateRevision exactly once.", "PROJECT_STORE_INVALID_ARGUMENT");
    }
    const result=await this.adapter.withLock(paths.runRoot, async () => {
      if(event.type==="RUN_CREATED"||expectedLifecycleRevision!==undefined){
        const taskPath=this.paths.task(state.projectId,state.taskId).taskRecord;
        const task=await this.#readRecord(taskPath,deserializeProjectTaskRecord,value=>value.projectId===state.projectId&&value.taskId===state.taskId,"task record identity");
        if(!task||task.recordStatus!=="ACTIVE")throw storeError("Project task is no longer active.","PROJECT_CENTER_TASK_IN_TRASH");
        if(expectedLifecycleRevision!==undefined&&(task.lifecycleRevision||0)!==expectedLifecycleRevision)throw revisionConflict("ProjectTaskRecord lifecycle",expectedLifecycleRevision,task.lifecycleRevision||0);
      }
      const current = await this.#readRecord(paths.state, deserializeProjectRunState, value => value.projectId === paths.id && value.runId === paths.runId, "run state identity");
      this.#assertRunIdentity(state, current, paths);
      this.#assertMutationLeaseEpoch(state, current);
      await this.#assertRunDocumentReferencesExist(state);
      const alreadyCommitted = sameSerialized(current, state, serializeProjectRunState);
      const existing = await this.#readEventsUnlocked(paths, current, {allowMissingLatest:true});
      const duplicate = this.#findReplay(existing, event, eventSerialized);
      if (duplicate) {
        if ((alreadyCommitted || (current && current.stateRevision > state.stateRevision))
          && existing.length === current.stateRevision) {
          return {state: current, event: duplicate, committed: false};
        }
        throw reconcile(`RunEvent ${event.eventId} exists without its matching ProjectRunState.`);
      }
      if (!alreadyCommitted) {
        if (current && existing.length !== current.stateRevision) {
          throw reconcile("ProjectRunState has no durable marker for its latest revision; a later transition cannot hide that gap.");
        }
        this.#checkExpected("ProjectRunState", expectedStateRevision, current?.stateRevision || 0);
        await beforeCommit?.();
        await this.adapter.writeSerializedJson(paths.state, stateSerialized, {beforeCommit});
      } else if (existing.length !== state.stateRevision - 1) {
        throw reconcile("The durable marker missing from ProjectRunState is not the requested transition event.");
      }
      if (!duplicate) {
        try { await this.adapter.appendLine(paths.events, eventSerialized); }
        catch (error) { throw reconcile("Run state was replaced but its journal marker could not be appended.", error); }
      }
      return {state, event, committed: !alreadyCommitted || !duplicate};
    });
    if(result.committed&&this.onTransitionCommitted){
      try{Promise.resolve(this.onTransitionCommitted({state:result.state,event:result.event,committed:true})).catch(()=>{});}catch(_){}
    }
    return result;
  }

  async hasProjectBootstrapHistory(projectId, {excludeTaskId = null, excludeTransferRevision = null} = {}) {
    const paths=this.paths.project(projectId);
    return this.adapter.withLock(path.join(paths.root,"bootstrap-history"),async()=>{
      const taskEntries=await this.adapter.fs.readdir(paths.tasks,{withFileTypes:true}).catch(error=>error?.code==="ENOENT"?[]:Promise.reject(error));
      for(const entry of taskEntries){
        if(!entry.isFile()||!entry.name.endsWith(".json"))continue;
        const task=await this.#readRecord(path.join(paths.tasks,entry.name),deserializeProjectTaskRecord,value=>value.projectId===paths.id,"task record identity");
        if(!task||task.transferRevision<1)continue;
        if(task.taskId===excludeTaskId&&task.transferRevision===excludeTransferRevision)continue;
        return true;
      }
      const runEntries=await this.adapter.fs.readdir(paths.runs,{withFileTypes:true}).catch(error=>error?.code==="ENOENT"?[]:Promise.reject(error));
      for(const entry of runEntries){
        if(!entry.isDirectory())continue;
        const state=await this.#readRecord(path.join(paths.runs,entry.name,"state.json"),deserializeProjectRunState,value=>value.projectId===paths.id,"run state identity");
        if(!state||state.route!=="PROJECT")continue;
        if(state.taskId===excludeTaskId&&state.transferRevision===excludeTransferRevision)continue;
        return true;
      }
      return false;
    });
  }

  async listProjects() {
    if(this.paths.layout){
      const projects=[];
      for(const id of this.paths.layout.projectIds()){
        const record=await this.readProject(id);
        if(record)projects.push(record);
      }
      return projects.sort((left,right)=>left.projectId.localeCompare(right.projectId,"en"));
    }
    const entries = await this.adapter.fs.readdir(this.paths.projects, {withFileTypes:true})
      .catch(error => error?.code === "ENOENT" ? [] : Promise.reject(error));
    const projects = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const record = await this.#readRecord(
        path.join(this.paths.projects, entry.name, "project.json"),
        deserializeProjectRecord,
        value => this.paths.project(value.projectId).storageKey === entry.name,
        "project record physical namespace"
      );
      if (record) projects.push(record);
    }
    return projects.sort((left, right) => left.projectId.localeCompare(right.projectId, "en"));
  }

  async listTasks(projectId, {includeTombstoned = false} = {}) {
    const project = this.paths.project(projectId);
    const entries = await this.adapter.fs.readdir(project.tasks, {withFileTypes:true})
      .catch(error => error?.code === "ENOENT" ? [] : Promise.reject(error));
    const tasks = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const record = await this.#readRecord(
        path.join(project.tasks, entry.name),
        deserializeProjectTaskRecord,
        value => value.projectId === project.id && this.paths.task(project.id, value.taskId).taskStorageKey === entry.name.slice(0, -5),
        "task record physical namespace"
      );
      if (record && (includeTombstoned || !["TOMBSTONED","DELETING"].includes(record.recordStatus))) tasks.push(record);
    }
    return tasks.sort((left, right) => left.waitingOrder - right.waitingOrder
      || left.createdAt.localeCompare(right.createdAt)
      || left.taskId.localeCompare(right.taskId, "en"));
  }

  async listRuns(projectId, {taskId = null} = {}) {
    const project = this.paths.project(projectId);
    return this.adapter.withLock(project.root, async () => {
      const entries = await this.adapter.fs.readdir(project.runs, {withFileTypes:true})
        .catch(error => error?.code === "ENOENT" ? [] : Promise.reject(error));
      const runs = [];
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const stateFile = path.join(project.runs, entry.name, "state.json");
        const state = await this.#readRecord(
          stateFile,
          deserializeProjectRunState,
          value => value.projectId === project.id && this.paths.run(project.id, value.runId).runStorageKey === entry.name,
          "run state physical namespace"
        );
        if (!state || (taskId && state.taskId !== taskId)) continue;
        await this.#readEventsUnlocked(this.paths.run(project.id, state.runId), state);
        await this.#assertRunDocumentReferencesExist(state);
        runs.push(state);
      }
      return runs.sort((left, right) => left.createdAt.localeCompare(right.createdAt)
        || left.runId.localeCompare(right.runId, "en"));
    });
  }

  getProject(projectId) { return this.readProject(projectId); }
  getTask(projectId, taskId) { return this.readTask(projectId, taskId); }
  getRunState(projectId, runId) { return this.readRunState(projectId, runId); }
  getRunEvents(projectId, runId) { return this.readRunEvents(projectId, runId); }
  getExecutionControlReceipt(projectId,runId,commandId,options) { return this.readExecutionControlReceiptReadonly(projectId,runId,commandId,options); }

  #checkExpected(kind, expected, actual) {
    if (expected === null || expected === undefined) return;
    if (!Number.isInteger(expected) || expected < 0) throw storeError(`${kind} expected revision must be a non-negative integer.`, "PROJECT_STORE_INVALID_ARGUMENT");
    if (expected !== actual) throw revisionConflict(kind, expected, actual);
  }

  #assertRunIdentity(record, current, paths) {
    if (record.projectId !== paths.id || record.runId !== paths.runId) throw reconcile("ProjectRunState escaped its logical namespace.");
    if (current && (record.taskId !== current.taskId || record.projectId !== current.projectId || record.runId !== current.runId)) {
      throw reconcile("ProjectRunState logical identity changed inside one physical namespace.");
    }
    if (current && !require("./execution-parent").sameExecutionParent(record.executionParent, current.executionParent)) {
      throw reconcile("ProjectRunState cannot add, remove or change its native execution parent.");
    }
  }

  #assertMutationLeaseEpoch(record, current) {
    const previous = current?.mutationLease;
    const next = record.mutationLease;
    if (!previous || !next) return;
    const sameOwner = previous.workItemId === next.workItemId
      && JSON.stringify(previous.resourceKeys) === JSON.stringify(next.resourceKeys);
    if (sameOwner && next.ownerEpoch !== previous.ownerEpoch) {
      throw reconcile("A mutation lease cannot change ownerEpoch without changing its owner or resources.");
    }
    if (!sameOwner && next.ownerEpoch <= previous.ownerEpoch) {
      throw storeError("A stale mutation lease owner epoch cannot replace the current owner.", "PROJECT_STORE_WRITER_FENCED");
    }
  }

  async #assertRunDocumentReferencesExist(state,resolver=this.documentRevisionExists) {
    if (!state) return;
    for (const [field, reference] of Object.entries(state.documentRefs || {})) {
      await this.#assertDocumentReferenceExists(reference, `ProjectRunState.documentRefs.${field}`,resolver);
    }
  }

  async #assertDocumentReferenceExists(reference, label, resolver=this.documentRevisionExists) {
    let exists = false;
    try { exists = await resolver(reference); }
    catch (error) { throw reconcile(`Cannot verify ${label}.`, error); }
    if (!exists) {
      throw storeError(`${label} points to a missing immutable document revision.`, "PROJECT_DOCUMENT_REVISION_MISSING");
    }
  }

  #findReplay(existing, event, serialized) {
    const duplicateId = existing.find(item => item.eventId === event.eventId);
    if (duplicateId) {
      if (serializeEventLine(duplicateId) !== serialized) throw reconcile(`RunEvent ${event.eventId} was reused with different content.`);
      return duplicateId;
    }
    const key = replayKey(event);
    if (!key) return null;
    const duplicateInvoke = existing.find(item => replayKey(item) === key);
    if (!duplicateInvoke) return null;
    if (replaySignature(duplicateInvoke) !== replaySignature(event)) {
      throw reconcile(`RunEvent invokeKey ${event.payload.invokeKey} was reused with different content.`);
    }
    return duplicateInvoke;
  }

  async #readRecord(file, deserializer, identityMatches, label) {
    let value;
    try { value = await this.adapter.readJson(file, null); }
    catch (error) { throw reconcile(`Cannot read ${label}; stored JSON is damaged.`, error); }
    if (value === null) return null;
    let parsed;
    try { parsed = deserializer(JSON.stringify(value)); }
    catch (error) { throw reconcile(`Cannot read ${label}; stored record violates its schema.`, error); }
    if (!identityMatches(parsed)) throw reconcile(`Stored ${label} does not match its physical namespace.`);
    return parsed;
  }

  async #readRecordReadonly(file, deserializer, identityMatches, label, options) {
    const value = await this.adapter.readJsonReadonly(file, options);
    if (value === null) return null;
    let parsed;
    try { parsed = deserializer(JSON.stringify(value)); }
    catch (error) { throw reconcile(`Cannot read ${label}; stored record violates its schema.`, error); }
    if (!identityMatches(parsed)) throw reconcile(`Stored ${label} does not match its physical namespace.`);
    return parsed;
  }

  async #readEventsUnlocked(paths, state = null, {allowMissingLatest = false} = {}) {
    let lines;
    try { lines = await this.adapter.readLines(paths.events); }
    catch (error) { if (error?.code === "RECONCILE_REQUIRED") throw error; throw reconcile("Cannot read project events journal.", error); }
    const events = [];
    const ids = new Set();
    for (const line of lines) {
      let event;
      try { event = deserializeEventLine(line); }
      catch (error) { if (error?.code === "RECONCILE_REQUIRED") throw error; throw reconcile("Project events journal contains an invalid entry.", error); }
      if (event.projectId !== paths.id || event.runId !== paths.runId) throw reconcile("Project events journal crossed a logical run boundary.");
      if (ids.has(event.eventId)) throw reconcile(`Project events journal contains duplicate eventId ${event.eventId}.`);
      ids.add(event.eventId);
      events.push(event);
    }
    this.#assertJournalContinuity(events, state, allowMissingLatest);
    return events;
  }

  #assertJournalContinuity(events, state, allowMissingLatest) {
    this.#assertJournalLength(events.length, state, allowMissingLatest);
    for (let index = 0; index < events.length; index += 1) this.#assertJournalEvent(events[index], state, index);
  }

  #assertJournalLength(length, state, allowMissingLatest) {
    if (!state) {
      if (length) throw reconcile("Project events journal exists without ProjectRunState.");
      return;
    }
    if (length > state.stateRevision) throw reconcile("Project events journal is ahead of ProjectRunState.");
    const minimumLength = allowMissingLatest ? state.stateRevision - 1 : state.stateRevision;
    if (length < minimumLength) {
      throw reconcile("Project events journal is missing one or more durable state markers.");
    }
  }

  #assertJournalEvent(event, state, index) {
      if (!state) throw reconcile('Project events journal exists without ProjectRunState.');
      if (event.taskId !== state.taskId || event.generation > state.generation) {
        throw reconcile("Project events journal is unrelated to ProjectRunState.");
      }
      if (event.expectedStateRevision !== index) {
        throw reconcile("Project events journal has a revision gap or reordered marker.");
      }
  }
}

module.exports = {JOURNAL_LINE_VERSION, ProjectWorkflowStore};
