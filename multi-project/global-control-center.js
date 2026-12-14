"use strict";

const crypto = require("crypto");
const {EventEmitter}=require('node:events');
const {notifyObservers}=require('./notify-observers');
const {aggregate} = require("./status-projection");
const {invariant} = require("./errors");
const {createNativeReadBudget}=require('./bounded-file-read');
const MAX_RECORD_BYTES = 64 * 1024, MAX_READ_BYTES = 2 * 1024 * 1024, MAX_RECORDS = 10000;
const TASK_SECTIONS=new Set(['overview','work','chats','changes','checks','materials','errors','events','result','statistics','settings']);
// Presentation navigation only. The owner card has already passed the same
// captured native identity checks as Detail; this never grants execution rights.
function nativeOwnerNavigation(card,view='task'){
  invariant(['task','settings'].includes(view),'TARGET_MISMATCH','Unknown native presentation view.');
  invariant(view==='task'||['smart-memory','ordinary-chat','project-autotests','project-logging','project-cleanup','experimental-testing','ui-design','project-workflow','project-check','project-content','idea-architect','implementation-map','code-map'].includes(card.ownerType),'TARGET_MISMATCH','Native settings form routing is not supported for this owner.');
  const id=key=>{const value=card[key]??card.nativeRef?.[key];invariant(typeof value==='string'&&value.length>0,'TARGET_MISMATCH',`Native navigation needs ${key}.`);return value;};
  const taskId=()=>card.taskId?id('taskId'):id('ownerId');let area=card.ownerType,route;
  switch(area){
    case 'ordinary-chat':route={threadId:card.threadId?id('threadId'):id('ownerId'),...(view==='settings'?{view:'settings'}:{})};break;
    case 'smart-memory':route={taskId:taskId(),...(view==='settings'?{tab:'models'}:{})};break;
    case 'project-workflow':route={projectId:id('nativeProjectId'),taskId:taskId(),channel:'advisor',...(view==='settings'?{view:'settings'}:{})};break;
    case 'project-check':area='project-checks';route={sessionId:card.sessionId?id('sessionId'):id('ownerId'),...(view==='settings'?{view:'settings'}:{})};break;
    case 'project-autotests':route={runId:card.runId?id('runId'):id('ownerId'),...(view==='settings'?{view:'settings'}:{})};break;
    case 'experimental-testing':
      if(card.nativeKind==='testing-preparation'){
        invariant(card.taskId===undefined&&card.ownerId===id('operationId'),'TARGET_MISMATCH','Preparation is a project operation, not a task.');
        route=view==='settings'?{settingsScope:'new',view:'settings'}:{};
      }else route={taskId:taskId(),...(view==='settings'?{settingsScope:'selected',view:'settings'}:{})};break;
    case 'project-content':route={taskId:taskId(),...(view==='settings'?{view:'settings'}:{})};break;
    case 'ui-design':route={taskId:taskId(),...(view==='settings'?{view:'settings'}:{})};break;
    case 'project-cleanup':route={sessionId:card.sessionId?id('sessionId'):id('ownerId'),...(view==='settings'?{view:'settings'}:{})};break;
    case 'project-logging':route={operationId:card.operationId?id('operationId'):id('ownerId'),...(view==='settings'?{view:'settings'}:{})};break;
    case 'idea-architect':route={workspaceId:card.workspaceId?id('workspaceId'):card.nativeKind==='idea-workspace'?id('ownerId'):id('workspaceId'),...(view==='settings'?{view:'settings'}:{})};break;
    case 'code-map':route=view==='settings'?{view:'settings'}:{};break;
    case 'implementation-map':invariant(view!=='settings'||card.nativeKind==='authored-map-session','TARGET_MISMATCH','Legacy map has no authored settings form.');route={sessionId:card.sessionId?id('sessionId'):id('ownerId'),...(view==='settings'?{view:'settings'}:{})};break;
    default:invariant(false,'TARGET_MISMATCH','Native owner navigation is unavailable.');
  }
  const identity=Object.fromEntries(['projectId','nativeProjectId','ownerType','nativeKind','ownerId','taskId','runId','operationId','jobId','attemptId','sessionId','threadId','turnId','workspaceId','planId','planWorkspaceId'].filter(key=>card[key]!==undefined).map(key=>[key,card[key]]));
  return {projectId:id('projectId'),area,route,requestedIdentity:identity,view:'native-current-tool',historyRemainsInCenter:true};
}
const projectIdentity = project => JSON.stringify([project.projectId, project.projectUuid, project.sourceRoot, project.workingRoot, project.storeDir, project.canvasStoreRoot, project.namespace, project.contextEpoch, project.accessMode, project.status, project.accessRevision, project.policyRevision]);
const detached = value => JSON.parse(JSON.stringify(value));
const SCOPE_ACTIONS = new Set(['pause','resume','stop']);
const sha256 = value => typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/iu.test(value);
// An explicit scope request must never fall through to a task adapter.
const scopeTarget = value => value?.nativeKind === 'execution-scope' || value?.ownerType === 'execution-scope';
function readScopeTarget(value, command = false) {
  const keys = ['nativeKind','ownerType','ownerId','scope','projectId','expectedSessionRevision',...(command ? ['commandId','action','expectedRevision'] : ['view'])];
  invariant(value && typeof value === 'object' && [Object.prototype,null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).every(key => keys.includes(key)), 'TARGET_MISMATCH', 'Scope inputs may contain only identities and command revisions.');
  invariant(['nativeKind','ownerType','ownerId','scope'].every(key => Object.hasOwn(value,key)) && value.nativeKind === 'execution-scope' && value.ownerType === 'execution-scope' && ['global','project'].includes(value.scope), 'TARGET_MISMATCH', 'An exact execution scope identity is required.');
  const projectId = value.projectId ?? null;
  invariant(value.scope === 'global' ? projectId === null && value.ownerId === 'global' : typeof projectId === 'string' && projectId.length > 0 && projectId.length <= 4096 && projectId.trim() === projectId && !/[\r\n\0]/u.test(projectId) && value.ownerId === projectId, 'TARGET_MISMATCH', 'Scope owner and project identity do not match.');
  if (command || Object.hasOwn(value,'expectedSessionRevision')) invariant(Object.hasOwn(value,'expectedSessionRevision') && Number.isSafeInteger(value.expectedSessionRevision) && value.expectedSessionRevision > 0, 'STALE_REVISION', 'A current Control Center session revision is required.');
  const target = {nativeKind:'execution-scope',ownerType:'execution-scope',ownerId:value.ownerId,scope:value.scope,projectId};
  if(Object.hasOwn(value,'view')){invariant(['upper-control','stop-inventory'].includes(value.view),'TARGET_MISMATCH','Unknown native scope view.');target.view=value.view;}
  if (Object.hasOwn(value,'expectedSessionRevision')) target.expectedSessionRevision = value.expectedSessionRevision;
  if (command) {
    invariant(typeof value.commandId === 'string' && value.commandId.trim().length > 0 && value.commandId.length <= 200, 'COMMAND_INVALID', 'A native command identity is required.');
    invariant(SCOPE_ACTIONS.has(value.action), 'ACTION_NOT_ALLOWED', 'Scope action is not supported.');
    invariant(sha256(value.expectedRevision), 'STALE_REVISION', 'A SHA256 scope revision is required.');
    Object.assign(target,{commandId:value.commandId,action:value.action,expectedRevision:value.expectedRevision});
  }
  return target;
}
function readScopePreview(value, target, upper = false) {
  const serialized = JSON.stringify(value);
  invariant(typeof serialized === 'string', 'CENTER_PROVIDER_INVALID', 'Native scope preview is missing.');
  invariant(Buffer.byteLength(serialized) <= MAX_READ_BYTES, 'CENTER_READ_LIMIT', 'Native scope preview exceeds its display budget.');
  const preview = JSON.parse(serialized);
  invariant(preview && !Array.isArray(preview) && preview.scope === target.scope && preview.projectId === target.projectId, 'TARGET_MISMATCH', 'Native preview belongs to another scope.');
  invariant(sha256(preview.revision) && typeof preview.coverage?.complete === 'boolean', 'CENTER_PROVIDER_INVALID', 'Native scope revision or coverage is invalid.');
  invariant(preview.allowedActions === undefined || Array.isArray(preview.allowedActions) && preview.allowedActions.length <= 3 && new Set(preview.allowedActions).size === preview.allowedActions.length && preview.allowedActions.every(action => SCOPE_ACTIONS.has(action)), 'CENTER_PROVIDER_INVALID', 'Native scope capabilities are invalid.');
  if(upper){
    invariant(preview.actionAuthority?.kind==='upper-pause'&&typeof preview.actionAuthority.complete==='boolean'&&preview.actionAuthority.complete===preview.bindingCoverage?.complete&&preview.actionAuthority.source==='native-queue-upper-controls'&&Number.isSafeInteger(preview.queueRevision)&&preview.queueRevision>=0&&typeof preview.paused==='boolean'&&Array.isArray(preview.pendingStops)&&preview.pendingStops.length<=256&&preview.effectPolicy==='native-queue-and-admission-boundary'&&preview.nativeConfirmation==='pending'&&preview.allowedActions?.every(action=>['pause','resume'].includes(action)),'CENTER_PROVIDER_INVALID','Upper control authority must be typed independently of STOP coverage.');
    invariant(!preview.allowedActions.length||preview.actionAuthority.complete&&!preview.pendingStops.length&&preview.allowedActions.length===1&&preview.allowedActions[0]===(preview.paused?'resume':'pause'),'CENTER_PROVIDER_INVALID','Upper capability contradicts native manual state or pending stop.');
  }else if(preview.actionAuthority!==undefined){
    invariant(preview.actionAuthority.kind==='native-stop'&&preview.actionAuthority.complete===preview.coverage.complete,'CENTER_PROVIDER_INVALID','STOP authority cannot override native inventory coverage.');
  }
  return preview;
}
function capacityView(snapshot,allowed){
  const result={};
  for(const key of ['schemaVersion','admissionOpen','startupReady','hardCeiling','effectiveCapacity','used','available','rateLimitedUntil','providerBlocked'])if(snapshot[key]!==undefined)result[key]=snapshot[key];
  if(snapshot.counts)result.counts=Object.fromEntries(Object.entries(snapshot.counts).filter(([,value])=>Number.isSafeInteger(value)&&value>=0));
  if(snapshot.fencedProjects)result.fencedProjects=snapshot.fencedProjects.filter(projectId=>allowed.has(projectId));
  return result;
}

function readRecord(record, ownerType, allowed) {
  invariant(record && typeof record === 'object' && !Array.isArray(record) && typeof record.projectId === 'string' && allowed.has(record.projectId) && typeof record.ownerId === 'string' && record.ownerId.length > 0 && record.ownerId.length <= 1024 && (!record.ownerType || record.ownerType === ownerType), 'TARGET_MISMATCH', 'Provider returned an invalid owner binding.');
  invariant(record.nativeKind===undefined||typeof record.nativeKind==='string'&&record.nativeKind.length>0&&record.nativeKind.length<=100,'CENTER_PROVIDER_INVALID','Provider native kind is invalid.');
  invariant(record.nativeProjectId===undefined||typeof record.nativeProjectId==='string'&&record.nativeProjectId.length>0&&record.nativeProjectId.length<=200,'CENTER_PROVIDER_INVALID','Provider native project identity is invalid.');
  invariant(['status','rawStatus','phase','rawPhase','reasonCode'].every(key => record[key] === undefined || record[key] === null || typeof record[key] === 'string') && (record.allowedActions === undefined || Array.isArray(record.allowedActions) && record.allowedActions.length <= 32 && record.allowedActions.every(action => typeof action === 'string' && action.length <= 100)) && (record.counts === undefined || record.counts && typeof record.counts === 'object' && !Array.isArray(record.counts) && Object.values(record.counts).every(value => Number.isSafeInteger(value) && value >= 0)), 'CENTER_PROVIDER_INVALID', 'Provider returned malformed display fields.');
  const bytes = JSON.stringify({...record, ownerType});
  invariant(Buffer.byteLength(bytes) <= MAX_RECORD_BYTES, 'CENTER_READ_LIMIT', 'Provider record exceeds the display budget.');
  return {record: JSON.parse(bytes), bytes: Buffer.byteLength(bytes)};
}

class GlobalControlCenter extends EventEmitter {
  constructor({catalog, workspace, admission, adapters = {}, scopeAdapter = null, idFactory = crypto.randomUUID, accountGeneration = () => null, eventProjectId = id => id} = {}) {
    super();
    this.catalog = catalog; this.workspace = workspace; this.admission = admission; this.adapters = new Map(Object.entries(adapters));
    this.scopeAdapter = scopeAdapter;
    this.idFactory = idFactory; this.accountGeneration = accountGeneration; this.sessions = new Map(); this.adapterRevision = 0; this.readLifetimes = new Map();
    this.eventProjectId=eventProjectId;this.eventScopes=new Map();this.pendingChanges=new Map();this.changeFlush=null;
    this.queueBaseline=null;this.queuePauseBaseline=null;this.queueNotice=null;this.queueFlush=null;
  }

  observeQueue(snapshot){
    if(!this.sessions.size){this.queueBaseline=null;this.queuePauseBaseline=null;return;}
    this.queueNotice=snapshot;if(this.queueFlush)return;
    this.queueFlush=setImmediate(()=>{
      this.queueFlush=null;const saved=this.queueNotice;this.queueNotice=null;if(!this.sessions.size){this.queueBaseline=null;this.queuePauseBaseline=null;return;}
      const pauses={global:typeof saved.globalPaused==='boolean'?saved.globalPaused:null,projects:new Set(Array.isArray(saved.pausedProjects)?saved.pausedProjects.slice(0,10000):[])},previousPauses=this.queuePauseBaseline;
      if(!previousPauses&&(pauses.global!==null||Array.isArray(saved.pausedProjects))||Array.isArray(saved.pausedProjects)&&saved.pausedProjects.length>10000)this.notifyChange({kind:'capacity'});
      if(previousPauses&&previousPauses.global!==pauses.global)this.notifyChange({kind:'capacity'});
      if(previousPauses){let changes=0;for(const projectId of new Set([...previousPauses.projects,...pauses.projects]))if(previousPauses.projects.has(projectId)!==pauses.projects.has(projectId)){if(++changes<=128)this.notifyChange({kind:'queue',projectId});}if(changes>128)this.notifyChange({kind:'capacity'});}
      this.queuePauseBaseline=pauses;
      const next=new Map();let changed=0;
      for(const job of (saved.jobs||[]).slice(0,10000)){
        const signature=JSON.stringify([job.nativeRef,job.attempt,job.state,job.manualPaused,job.stopRequested,job.reason,job.resourceLease?.leaseId,job.resourceLease?.generation]);next.set(job.jobId,signature);
        if(this.queueBaseline?.get(job.jobId)===signature)continue;
        if(++changed<=128)this.notifyChange({kind:'queue',projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId,jobId:job.jobId,...Object.fromEntries(Object.entries(job.nativeRef||{}).filter(([key])=>['taskId','runId','operationId'].includes(key)))});
      }
      if(changed>128||saved.jobs?.length>10000||this.queueBaseline&&[...this.queueBaseline.keys()].some(id=>!next.has(id)))this.notifyChange({kind:'capacity'});
      this.queueBaseline=next;
    });
  }

  notifyChange(input){
    if(!this.sessions.size)return false;
    const event={};
    for(const key of ['role','threadId','turnId'])if(input?.[key]!==undefined&&(typeof input[key]!=='string'||input[key].length>250||input[key].trim()!==input[key]||/[\r\n\0]/u.test(input[key])))return false;
    for(const key of ['projectId','nativeProjectId','ownerType','ownerId','taskId','runId','jobId','attemptId','operationId','role','threadId','turnId','kind'])if(input?.[key]!==undefined){if(typeof input[key]!=='string'||!input[key]||input[key].length>1024)return false;event[key]=input[key];}
    if(!event.kind||!event.projectId&&event.kind!=='capacity')return false;
    if(event.projectId){let id;try{id=this.eventProjectId(event.projectId);}catch{return false;}if(typeof id!=='string'||!id)return false;if(id!==event.projectId)event.nativeProjectId=event.projectId;event.projectId=id;}
    for(const [id,scope]of this.eventScopes){
      const session=this.sessions.get(id);if(!session||session.revision!==scope.revision||event.projectId&&!scope.projects.has(event.projectId))continue;
      let pending=this.pendingChanges.get(id);if(!pending||pending.revision!==session.revision){pending={revision:session.revision,events:new Map(),bytes:0,invalidateAll:false};this.pendingChanges.set(id,pending);}
      if(pending.invalidateAll)continue;
      const key=JSON.stringify([event.projectId,event.nativeProjectId,event.ownerType,event.ownerId,event.taskId,event.runId,event.jobId,event.operationId,event.attemptId,event.role,event.threadId,event.turnId,event.kind]);
      const bytes=Buffer.byteLength(JSON.stringify(event)),previous=pending.events.get(key);pending.bytes+=bytes-(previous?Buffer.byteLength(JSON.stringify(previous)):0);
      if(pending.bytes>60000||!previous&&pending.events.size>=128){pending.events.clear();pending.invalidateAll=true;}else pending.events.set(key,event);
    }
    if(this.pendingChanges.size&&!this.changeFlush)this.changeFlush=setImmediate(()=>{
      this.changeFlush=null;const pending=this.pendingChanges;this.pendingChanges=new Map();
      for(const [id,value]of pending){const current=this.sessions.get(id);if(current?.revision!==value.revision)continue;notifyObservers(this,'changed',{centerSessionId:id,sessionRevision:value.revision,invalidateAll:value.invalidateAll,events:[...value.events.values()]});}
    });
    return this.pendingChanges.size>0;
  }

  register(ownerType, adapter) {
    this.adapters.set(String(ownerType), adapter); this.adapterRevision += 1;
    this.eventScopes.clear();this.pendingChanges.clear();
    for (const id of this.sessions.keys()) this.#renewReadLifetime(id);
  }

  openSession({scope = "all"} = {}) {
    const session = {centerSessionId: this.idFactory(), scope: scope === "all" ? "all" : String(scope), selectedOwner: null, revision: 1};
    this.sessions.set(session.centerSessionId, session);
    this.readLifetimes.set(session.centerSessionId, new AbortController());
    return {...session};
  }

  authorizeImmediateStop(centerSessionId,request){
    const session=this.#session(centerSessionId);
    invariant(request&&['global','project'].includes(request.scope)&&(request.scope==='global'?request.projectId===null:typeof request.projectId==='string'&&request.projectId),'TARGET_MISMATCH','An exact stop scope is required.');
    invariant(session.scope==='all'||request.scope==='project'&&request.projectId===session.scope,'TARGET_MISMATCH','Stop scope is outside this Center session.');
    return {scope:request.scope,projectId:request.projectId,commandId:request.commandId};
  }
  canResumeAfterShutdown(centerSessionId) { return this.#session(centerSessionId).scope === "all"; }

  closeSession(centerSessionId) {
    const id = String(centerSessionId); this.readLifetimes.get(id)?.abort(); this.readLifetimes.delete(id);
    this.eventScopes.delete(id);this.pendingChanges.delete(id);const deleted=this.sessions.delete(id);if(!this.sessions.size&&this.changeFlush){clearImmediate(this.changeFlush);this.changeFlush=null;}
    if(!this.sessions.size){if(this.queueFlush)clearImmediate(this.queueFlush);this.queueFlush=null;this.queueNotice=null;this.queueBaseline=null;this.queuePauseBaseline=null;}
    return deleted;
  }

  setScope(centerSessionId, scope) {
    const session = this.#session(centerSessionId);
    session.scope = scope === "all" ? "all" : String(scope);
    session.selectedOwner = null; session.revision += 1;
    this.eventScopes.delete(session.centerSessionId);this.pendingChanges.delete(session.centerSessionId);
    this.#renewReadLifetime(session.centerSessionId);
    return {...session};
  }

  async overview(centerSessionId) {
    const budget=createNativeReadBudget(24*1024*1024);
    return budget.run(()=>this.#overview(centerSessionId,budget));
  }

  async #overview(centerSessionId,budget) {
    const {session, projects, allowed, adapterRevision, signal} = await this.#capture(centerSessionId);
    let executionSnapshot;
    const readFrame={projects:detached(projects),signal,captureExecution:()=>executionSnapshot??=( {workspace:detached(this.workspace.snapshot()),capacity:detached(this.admission.snapshot())} )};
    const settled = await Promise.all([...this.adapters.entries()].map(async ([ownerType, adapter]) => {
      try {
        const page = await adapter.list({projectIds: [...allowed], signal,readFrame});
        const supplied=Array.isArray(page)?page:page?.records,coverage=Array.isArray(page)?null:page?.coverage;
        invariant(Array.isArray(supplied), 'CENTER_PROVIDER_INVALID', 'Provider list is not an array.');
        invariant(coverage===null||coverage&&typeof coverage.complete==='boolean','CENTER_PROVIDER_INVALID','Provider coverage is invalid.');
        if(coverage!==null)invariant(Buffer.byteLength(JSON.stringify(coverage))<=128*1024,'CENTER_READ_LIMIT','Provider coverage exceeds its budget.');
        const records = [], seen = new Set(); let bytes = 0, rejected = Math.max(0, supplied.length - MAX_RECORDS);
        for (const item of supplied.slice(0, MAX_RECORDS)) {
          try {
            const current = readRecord(item, ownerType, allowed), key = JSON.stringify([current.record.projectId, current.record.nativeProjectId||current.record.projectId, current.record.nativeKind||'', current.record.ownerId]);
            invariant(!seen.has(key) && bytes + current.bytes <= MAX_READ_BYTES, 'CENTER_READ_LIMIT', 'Provider display budget or owner identity is duplicated.');
            seen.add(key); bytes += current.bytes; records.push(current.record);
          } catch { rejected++; }
        }
        return {ownerType, records,...(coverage?{coverage}:{}), ...(rejected||coverage?.complete===false ? {degraded: true, error: 'CENTER_PROVIDER_PARTIAL', rejected} : {})};
      }
      catch { return {ownerType, records: [], degraded: true, error: 'CENTER_PROVIDER_UNAVAILABLE'}; }
    }));
    await this.#assertReadCurrent(session, projects, adapterRevision);
    const records = settled.flatMap(section => section.records.map(record => ({...record, ownerType: record.ownerType || section.ownerType})));
    const byProject = {}, {workspace,capacity:admissionSnapshot} = readFrame.captureExecution(),capacity=capacityView(admissionSnapshot,allowed);
    for (const project of projects.filter(item => allowed.has(item.projectId))) {
      byProject[project.projectId] = {project, open: Boolean(workspace.slots[project.projectId]), ...aggregate(records.filter(item => item.projectId === project.projectId))};
    }
    return {schemaVersion: 1, centerSessionId: session.centerSessionId, sessionRevision: session.revision, scope: session.scope, capacity, aggregate: aggregate(records), projects: byProject,readIo:budget.snapshot(),sourceCoverage:settled.filter(item=>item.coverage).map(({ownerType,coverage})=>({ownerType,...coverage})), degraded: settled.filter(item => item.degraded).map(({ownerType, error, rejected}) => ({ownerType, error, ...(rejected ? {rejected} : {})}))};
  }

  async detail(centerSessionId, target) {
    return createNativeReadBudget(24*1024*1024).run(()=>this.#detail(centerSessionId,target));
  }

  async nativeNavigation(centerSessionId,target,view='task'){return nativeOwnerNavigation(await this.detail(centerSessionId,target),view);}

  async #detail(centerSessionId, target) {
    if (scopeTarget(target)) return this.#scopeDetail(centerSessionId, readScopeTarget(target));
    target = detached(target);
    const {session, projects, allowed, adapterRevision, signal} = await this.#capture(centerSessionId);
    invariant(allowed.has(String(target?.projectId)), "TARGET_MISMATCH", "Project is outside the captured catalog scope.");
    const adapter = this.adapters.get(String(target?.ownerType));
    invariant(adapter?.detail, "TARGET_MISMATCH", "Owner adapter is unavailable.");
    const detail = readRecord(await adapter.detail({...target, signal,readFrame:{projects:detached(projects),signal}}), String(target.ownerType), allowed).record;
    invariant(detail.projectId === String(target.projectId) && detail.ownerId === String(target.ownerId), "TARGET_MISMATCH", "Adapter returned another owner.");
    if(target.nativeKind!==undefined)invariant(detail.nativeKind===target.nativeKind,'TARGET_MISMATCH','Adapter returned another native record kind.');
    for (const name of ['nativeProjectId','taskId','jobId','runId','attempt','attemptId','operationId','sessionId','threadId','turnId','handoffId','workItemId','workspaceId','planId','planWorkspaceId']) if (target[name] !== undefined) invariant((detail[name] !== undefined ? detail[name] : detail.nativeRef?.[name]) === target[name], 'TARGET_MISMATCH', 'Adapter returned another native attempt.');
    if (target.nativeRef) for (const [name, value] of Object.entries(target.nativeRef)) invariant(detail.nativeRef?.[name] === value, 'TARGET_MISMATCH', 'Adapter returned another native reference.');
    await this.#assertReadCurrent(session, projects, adapterRevision);
    return detail;
  }

  async page(centerSessionId,target){
    return createNativeReadBudget(24*1024*1024).run(()=>this.#page(centerSessionId,target));
  }

  async section(centerSessionId,target){
    return createNativeReadBudget(24*1024*1024).run(async()=>{
      target=detached(target);
      invariant(TASK_SECTIONS.has(target?.section)&&typeof target.ownerId==='string'&&target.ownerId.length>0&&typeof target.nativeKind==='string','TARGET_MISMATCH','Exact task identity and known section are required.');
      const {session,projects,allowed,adapterRevision,signal}=await this.#capture(centerSessionId);
      invariant(allowed.has(target.projectId),'TARGET_MISMATCH','Task section is outside the captured project scope.');
      const adapter=this.adapters.get(target.ownerType);invariant(adapter?.section,'CENTER_SECTION_UNAVAILABLE','Native task section is unavailable.');
      const value=await adapter.section({...target,signal});
      invariant(value&&typeof value.coverage?.complete==='boolean'&&value.data&&typeof value.data==='object','CENTER_PROVIDER_INVALID','Native section payload is invalid.');
      for(const key of ['projectId','ownerType','ownerId','nativeKind','section','nativeProjectId','taskId','runId','jobId','attempt','attemptId','operationId','sessionId','threadId','turnId','handoffId','workItemId','reference','documentRef','workspaceId','planId','planWorkspaceId','analysisId','changeId','versionId'])if(target[key]!==undefined)invariant(value[key]===target[key],'TARGET_MISMATCH','Native section belongs to another task or attempt.');
      if(target.nativeRef!==undefined){invariant(target.nativeRef&&typeof target.nativeRef==='object'&&!Array.isArray(target.nativeRef)&&Object.keys(target.nativeRef).length<=16,'TARGET_MISMATCH','Native section reference is invalid.');for(const [key,ref]of Object.entries(target.nativeRef))invariant(value.nativeRef?.[key]===ref,'TARGET_MISMATCH','Native section reference changed.');}
      invariant(Buffer.byteLength(JSON.stringify(value))<=MAX_READ_BYTES,'CENTER_READ_LIMIT','Native section exceeds its display budget.');
      if(target.sourceRevision!==undefined)invariant(JSON.stringify(target.sourceRevision)===JSON.stringify(value.sourceRevision),'STALE_REVISION','Native section revision changed.');
      await this.#assertReadCurrent(session,projects,adapterRevision);
      return {...detached(value),sessionRevision:session.revision};
    });
  }

  async #page(centerSessionId,target){
    target=detached(target);const {session,projects,allowed,adapterRevision,signal}=await this.#capture(centerSessionId);
    invariant(allowed.has(String(target?.projectId)),'TARGET_MISMATCH','Native page is outside the captured project scope.');
    const ownerType=String(target.ownerType),adapter=this.adapters.get(ownerType);invariant(adapter?.page,'TARGET_MISMATCH','Native source pages are unavailable.');
    const supplied=await adapter.page({...target,signal});invariant(supplied&&Array.isArray(supplied.records)&&supplied.records.length<=100&&typeof supplied.coverage?.complete==='boolean','CENTER_PROVIDER_INVALID','Native page is invalid.');
    let bytes=0;const records=supplied.records.map(record=>{const result=readRecord(record,ownerType,new Set([String(target.projectId)]));bytes+=result.bytes;invariant(bytes<=MAX_READ_BYTES,'CENTER_READ_LIMIT','Native page exceeds display budget.');return result.record;});
    invariant(Buffer.byteLength(JSON.stringify({...supplied,records:[]}))<=128*1024,'CENTER_READ_LIMIT','Native page metadata exceeds display budget.');
    await this.#assertReadCurrent(session,projects,adapterRevision);return {...supplied,records,sessionRevision:session.revision};
  }

  async command(centerSessionId, request, trusted = {}) {
    const trustedGuard=trusted?.assertCurrent;
    invariant(trustedGuard===undefined||typeof trustedGuard==='function','COMMAND_INVALID','Trusted control guard must be a function.');
    await trustedGuard?.();
    if (scopeTarget(request)) return this.#scopeCommand(centerSessionId, readScopeTarget(request, true), trustedGuard);
    const serialized=JSON.stringify(request??{});
    invariant(Buffer.byteLength(serialized)<=MAX_READ_BYTES,'CENTER_COMMAND_LIMIT','Control command exceeds its byte budget.');
    request = JSON.parse(serialized);
    invariant(typeof request.commandId === 'string' && request.commandId.trim().length > 0 && request.commandId.length <= 200, 'COMMAND_INVALID', 'A native command identity is required.');
    invariant(!['sourceRoot','workingRoot','storeDir','canvasStoreRoot','namespace','accessMode'].some(key=>Object.hasOwn(request,key)), 'TARGET_MISMATCH', 'Renderer paths cannot authorize a native command.');
    const generation = this.accountGeneration();
    const {session, projects, allowed, adapterRevision, signal} = await this.#capture(centerSessionId);
    invariant(request.expectedSessionRevision === session.revision, "STALE_REVISION", "Control Center session changed.");
    invariant(allowed.has(request.projectId), 'TARGET_MISMATCH', 'Command project is outside the captured scope.');
    const adapter = this.adapters.get(String(request.ownerType));
    invariant(adapter?.detail && adapter?.command, "TARGET_MISMATCH", "Owner adapter is unavailable.");
    const assertCurrent = async () => {
      await trustedGuard?.();
      await this.#assertReadCurrent(session, projects, adapterRevision);
      invariant(this.accountGeneration() === generation, 'STALE_REVISION', 'Account generation changed before native control.');
      await trustedGuard?.();
      return crypto.createHash('sha256').update(projectIdentity(projects.find(project=>project.projectId===request.projectId))).digest('hex');
    };
    const nativeRequest={...request,assertCurrent,project:detached(projects.find(project=>project.projectId===request.projectId)),replayOnly:false};
    // Native retained receipts are looked up before latest state/capabilities:
    // a committed command may itself have changed that state. The adapter must
    // validate its immutable payload/owner binding and enforce replay-only at
    // commit, so a prune between lookup and dispatch cannot create a new intent.
    if(adapter.findCommand){
      const receipt=await adapter.findCommand(nativeRequest);await assertCurrent();
      if(receipt!==null&&receipt!==undefined){
        invariant(receipt&&receipt.commandId===request.commandId,'CENTER_PROVIDER_INVALID','Native command receipt identity changed.');
        return this.#commandAck(session,adapterRevision,await adapter.command({...nativeRequest,replayOnly:true}));
      }
    }
    const current = readRecord(await adapter.detail({...request, signal, readFrame:{projects:detached(projects),signal}}), String(request.ownerType), allowed).record;
    invariant(current.projectId === String(request.projectId) && current.ownerId === String(request.ownerId), "TARGET_MISMATCH", "Owner binding changed.");
    for (const name of ['nativeKind','nativeProjectId','taskId','runId','jobId','attempt','attemptId','operationId','sessionId','threadId','turnId','handoffId','workItemId','workspaceId','planId','planWorkspaceId']) {
      if (current[name] !== undefined || request[name] !== undefined) invariant(request[name] === current[name], 'TARGET_MISMATCH', 'Exact native command target changed.');
    }
    if (current.nativeRef !== undefined || request.nativeRef !== undefined) {
      const a=current.nativeRef,b=request.nativeRef;
      invariant(a && b && typeof a==='object' && typeof b==='object' && !Array.isArray(a) && !Array.isArray(b) && Object.keys(a).length===Object.keys(b).length && Object.entries(a).every(([key,value])=>b[key]===value), 'TARGET_MISMATCH', 'Exact native command reference changed.');
    }
    if(current.controlRevision!==undefined)invariant(request.expectedNativeRevision===current.revision,'STALE_REVISION','Native owner revision changed.');
    const revision=current.controlRevision??current.revision;
    invariant(revision !== undefined && revision !== null && request.expectedRevision === revision, "STALE_REVISION", "Owner control state changed.");
    invariant(Array.isArray(current.allowedActions) && current.allowedActions.includes(String(request.action)), "ACTION_NOT_ALLOWED", "Action is not allowed for this owner state.");
    await assertCurrent();
    const resumeProjectId=current.ownerType==='project-workflow'?current.nativeProjectId??current.projectId:current.projectId;
    if (request.action === "resume" && !this.workspace.snapshot().slots[resumeProjectId]) return {accepted: false, code: "SLOT_REQUIRED", projectId: current.projectId,...(resumeProjectId!==current.projectId?{nativeProjectId:resumeProjectId}:{}), workspace: this.workspace.snapshot()};
    // The native adapter repeats this guard at its existing mutation boundary,
    // with its own CAS/receipt. This is authorization, not another control tail.
    return this.#commandAck(session,adapterRevision,await adapter.command(nativeRequest));
  }

  async #scopeContext(centerSessionId, target, command = false, trustedGuard = null) {
    const generation = this.accountGeneration();
    const frame = await this.#capture(centerSessionId, target);
    const {session, projects, adapterRevision, scopeAdapter} = frame;
    invariant(scopeAdapter && typeof scopeAdapter.preview === 'function' && (!command || typeof scopeAdapter.findCommand === 'function' && typeof scopeAdapter.command === 'function'), 'CENTER_SCOPE_UNAVAILABLE', 'Trusted native scope adapter is not connected.');
    if (target.expectedSessionRevision !== undefined) invariant(target.expectedSessionRevision === session.revision, 'STALE_REVISION', 'Control Center session changed.');
    const assertCurrent = async () => {
      await trustedGuard?.();
      await this.#assertReadCurrent(session, projects, adapterRevision, {scopeAdapter, allProjects:target.scope === 'global'});
      invariant(this.accountGeneration() === generation, 'STALE_REVISION', 'Account generation changed before native scope control.');
      await trustedGuard?.();
      return crypto.createHash('sha256').update(JSON.stringify(projects.map(projectIdentity).sort())).digest('hex');
    };
    await assertCurrent();
    return {...frame, assertCurrent};
  }

  async #scopePreview(frame, target) {
    const upper=target.view==='upper-control'||['pause','resume'].includes(target.action)&&typeof frame.scopeAdapter.upperControlReadonly==='function';
    invariant(!upper||typeof frame.scopeAdapter.upperControlReadonly==='function','CENTER_SCOPE_UNAVAILABLE','Native upper controls are unavailable.');
    const read=upper?frame.scopeAdapter.upperControlReadonly:frame.scopeAdapter.preview;
    const preview = readScopePreview(await read({projects:detached(frame.projects),scope:target.scope,projectId:target.projectId,signal:frame.signal}), target,upper);
    await frame.assertCurrent();
    return preview;
  }

  async #scopeDetail(centerSessionId, target) {
    const frame = await this.#scopeContext(centerSessionId, target);
    const preview = await this.#scopePreview(frame, target);
    return {...preview,nativeKind:target.nativeKind,ownerType:target.ownerType,ownerId:target.ownerId,sessionRevision:frame.session.revision};
  }

  async #scopeCommand(centerSessionId, request, trustedGuard = null) {
    const frame = await this.#scopeContext(centerSessionId, request, true, trustedGuard);
    const {session, projects, adapterRevision, scopeAdapter, signal, assertCurrent} = frame;
    const nativeRequest = {...request,projects:detached(projects),signal,assertCurrent,replayOnly:false};
    // Only the native owner retains receipts and validates immutable payload
    // binding. Replay-only must not create an intent if that receipt was pruned.
    const receipt = await scopeAdapter.findCommand(nativeRequest);
    await assertCurrent();
    if (receipt !== null && receipt !== undefined) {
      invariant(receipt && receipt.commandId === request.commandId, 'CENTER_PROVIDER_INVALID', 'Native scope receipt identity changed.');
      return this.#commandAck(session,adapterRevision,await scopeAdapter.command({...nativeRequest,replayOnly:true}),{scopeAdapter});
    }
    const preview = await this.#scopePreview(frame, request);
    invariant(preview.actionAuthority?.kind==='upper-pause'&&request.action!=='stop'?preview.actionAuthority.complete:preview.coverage.complete, 'CENTER_SCOPE_PARTIAL', 'Native scope action authority is incomplete.');
    invariant(preview.revision === request.expectedRevision, 'STALE_REVISION', 'Native scope control state changed.');
    invariant(preview.allowedActions?.includes(request.action), 'ACTION_NOT_ALLOWED', 'Action is not allowed for this scope state.');
    await assertCurrent();
    // No scope scheduler, serialization tail or project-slot admission lives
    // here. The native owner repeats assertCurrent at its writer/effect boundary.
    return this.#commandAck(session,adapterRevision,await scopeAdapter.command(nativeRequest),{scopeAdapter});
  }

  #commandAck(session,adapterRevision,result,scopeGuard=null){
    // A committed native receipt survives closing/navigating the inspector.
    // Never turn a successful mutation into a read-freshness error afterwards.
    const live = this.sessions.get(session.centerSessionId);
    if (live?.revision === session.revision && this.adapterRevision === adapterRevision && (!scopeGuard || this.scopeAdapter === scopeGuard.scopeAdapter)) {
      live.revision += 1; this.#renewReadLifetime(live.centerSessionId);
      const scope=this.eventScopes.get(live.centerSessionId),pending=this.pendingChanges.get(live.centerSessionId);if(scope)scope.revision=live.revision;if(pending)pending.revision=live.revision;
      return {accepted: true, sessionRevision: live.revision, result};
    }
    return {accepted: true, sessionRevision: null, result};
  }

  #session(id) { const session = this.sessions.get(String(id)); invariant(session, "CENTER_SESSION_NOT_FOUND", "Control Center session is not active."); return session; }

  async #capture(id, executionScope = null) {
    const session = {...this.#session(id)}, adapterRevision = this.adapterRevision, signal = this.readLifetimes.get(String(id)).signal;
    const scopeAdapter = this.scopeAdapter;
    const projects = detached(await (this.catalog.listReadonly?this.catalog.listReadonly({signal}):this.catalog.list()));
    const current = this.#session(id);
    invariant(current.revision === session.revision && this.adapterRevision === adapterRevision && (!executionScope || this.scopeAdapter === scopeAdapter), 'STALE_REVISION', 'Control Center read context changed.');
    const allowed = new Set(projects.filter(project => session.scope === 'all' || project.projectId === session.scope).map(project => project.projectId));
    if (executionScope) {
      invariant(executionScope.scope === 'global' || allowed.has(executionScope.projectId), 'TARGET_MISMATCH', 'Execution project is outside the captured session scope.');
      return {session,projects:executionScope.scope === 'global' ? projects : projects.filter(project => project.projectId === executionScope.projectId),adapterRevision,signal,scopeAdapter};
    }
    this.eventScopes.set(session.centerSessionId,{revision:session.revision,projects:allowed});
    return {session, projects: projects.filter(project => allowed.has(project.projectId)), allowed, adapterRevision, signal};
  }

  #renewReadLifetime(id) { this.readLifetimes.get(id)?.abort(); this.readLifetimes.set(id, new AbortController()); }

  async #assertReadCurrent(session, projects, adapterRevision, scopeGuard = null) {
    const current = this.#session(session.centerSessionId);
    invariant(current.revision === session.revision && this.adapterRevision === adapterRevision && (!scopeGuard || this.scopeAdapter === scopeGuard.scopeAdapter), 'STALE_REVISION', 'Control Center read context changed.');
    const catalog = await (this.catalog.listReadonly?this.catalog.listReadonly({signal:this.readLifetimes.get(session.centerSessionId)?.signal}):this.catalog.list()), identities = new Map(catalog.map(project => [project.projectId, projectIdentity(project)]));
    invariant(projects.every(project => identities.get(project.projectId) === projectIdentity(project)), 'TARGET_MISMATCH', 'Catalog identity changed during read.');
    if (scopeGuard?.allProjects) invariant(catalog.length === projects.length && identities.size === projects.length, 'TARGET_MISMATCH', 'Global execution catalog membership changed.');
    invariant(this.#session(session.centerSessionId).revision === session.revision && this.adapterRevision === adapterRevision && (!scopeGuard || this.scopeAdapter === scopeGuard.scopeAdapter), 'STALE_REVISION', 'Control Center read context changed.');
  }
}

module.exports = {GlobalControlCenter,nativeOwnerNavigation};
