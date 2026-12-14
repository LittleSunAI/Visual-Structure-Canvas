"use strict";

const fs = require("fs/promises");
const path = require("path");
const {randomUUID} = require("crypto");
const {IdeaArchitectStore} = require("./store");
const {IdeaArchitectPromptLibrary} = require("./prompt-library");
const {PhaseOperationRunner,patchPhaseOperation} = require("./phase-operation-runner");
const {PhaseTransitionService} = require("./phase-transition-service");
const {FoundationMaterialService, publicMaterial} = require("./foundation-material-service");
const {FoundationLaunchService} = require("./foundation-launch-service");
const {PlanService, profileStage} = require("./plan-service");
const {IDEA_STAGE, SUBJECT_TYPE, DISPLAY_STAGE_ORDER, STAGE_GRAPH, PLAN_PROFILE, PLAN_STATE, READINESS_OUTCOMES} = require("./constants");
const {stageScope, definition} = require("./stage-policy");
const {sha256,readJson} = require("./atomic-store");
const {safeId, normalizeRelative, inside} = require("./paths");
const {inspectWindowsProjectRoot, inspectWindowsSandboxState} = require("./windows-path-compatibility");

function createControlOutputSchema(outcomes) {
  return Object.freeze({
    type: "object",
    additionalProperties: false,
    properties: {
      outcome: {type:"string", enum:[...outcomes]},
      message: {type:"string"}
    },
    required: ["outcome", "message"]
  });
}
const CONTROL_OUTPUT_SCHEMA = createControlOutputSchema(READINESS_OUTCOMES);
const READINESS_OUTPUT_SCHEMA = createControlOutputSchema(READINESS_OUTCOMES);
const INTERNAL_OPERATION_CONTEXT = Symbol("ideaArchitectOperationContext");
const INTERNAL_RESUME_OPERATION_ID = Symbol("ideaArchitectResumeOperationId");
const ACTIVE_READINESS_STATUSES = new Set(["PREPARING", "RUNNING", "PAUSED", "COMMITTING"]);

async function pendingReadinessForStage(store, workspaceId, stage, technicalWorkspaceId = null) {
  const operations = await store.listOperations(workspaceId);
  return operations.find(operation => operation.operation_kind === `${stage}_READINESS`
    && ACTIVE_READINESS_STATUSES.has(operation.status)
    && (stage !== IDEA_STAGE.TECHNICAL || operation.technical_workspace_id === technicalWorkspaceId)) || null;
}

async function pendingReadinessReadonly(store,workspaceId,stage,technicalWorkspaceId=null){
  const before=await store.readStageSessionsReadonly(workspaceId),pointer=before?.stages?.[sessionKey(stage,technicalWorkspaceId)]?.readiness_operation_id;
  let operation=null;
  if(pointer)operation=await store.readOperationReadonly(workspaceId,pointer,{maxBytes:4*1024*1024});
  else{
    // Compatibility for an older paused check. A command may inspect a bounded
    // native page; ordinary observation never scans or repairs this history.
    const page=await store.listOperationsReadonly(workspaceId,{limit:100,maxEntries:100});
    if(!page.coverage.complete||page.nextCursor)throw Object.assign(Error('История проверок требует точного выбора операции.'),{code:'CENTER_READ_LIMIT'});
    for(const row of page.records.filter(row=>row.operation_kind===`${stage}_READINESS`&&ACTIVE_READINESS_STATUSES.has(row.status))){
      const candidate=await store.readOperationReadonly(workspaceId,row.operation_id,{maxBytes:4*1024*1024});
      if(stage!==IDEA_STAGE.TECHNICAL||candidate.technical_workspace_id===technicalWorkspaceId){if(operation)throw Object.assign(Error('Несколько проверок требуют точного выбора операции.'),{code:'TARGET_MISMATCH'});operation=candidate;}
    }
  }
  if(JSON.stringify(before)!==JSON.stringify(await store.readStageSessionsReadonly(workspaceId)))throw Object.assign(Error('Стадия изменилась при определении проверки.'),{code:'CENTER_READ_CHANGED'});
  if(!operation||!ACTIVE_READINESS_STATUSES.has(operation.status))return null;
  if(operation.operation_kind!==`${stage}_READINESS`||(operation.technical_workspace_id||null)!==technicalWorkspaceId)throw Object.assign(Error('Адрес проверки не соответствует стадии.'),{code:'TARGET_MISMATCH'});
  return operation;
}

async function publishedPackageIsIntact(packageRoot, expected) {
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(packageRoot, "MANIFEST.json"), "utf8"));
    if (manifest.package_id !== expected.package_id || manifest.canonical_hash !== expected.canonical_hash) return false;
    const documentsDirectory = String(manifest.documents_directory || expected.documents_directory || "documents");
    const documentsRoot = path.join(packageRoot, documentsDirectory);
    for (const document of manifest.documents || []) {
      const relative = normalizeRelative(document.relative_path);
      const file = path.resolve(documentsRoot, ...relative.split("/"));
      if (!inside(documentsRoot, file)) return false;
      const content = await fs.readFile(file);
      if (`sha256:${sha256(content)}` !== document.content_hash) return false;
    }
    return (manifest.documents || []).length === (expected.documents || []).length;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function publishImplementationPackage(packageValue, {workingRoot, publicationRoot = null, workspaceId, technicalWorkspaceId} = {}) {
  if (!workingRoot || !path.isAbsolute(String(workingRoot))) throw new Error("Idea Architect requires an absolute project working root.");
  const root = path.resolve(String(workingRoot));
  const workspace = safeId(workspaceId, "workspace id");
  const sourceStage = packageValue?.source_stage || IDEA_STAGE.TECHNICAL;
  const technical = technicalWorkspaceId ? safeId(technicalWorkspaceId, "technical workspace id") : null;
  const sourceStorageKey = safeId(packageValue?.source_storage_key || packageValue?.technical_storage_key || technical || String(sourceStage).toLowerCase().replace(/_/g, "-"), "implementation source storage key");
  const packageId = safeId(packageValue?.package_id, "implementation package id");
  const compactPublication = Number(packageValue?.storage_layout || 0) >= 2
    && packageValue?.workspace_storage_key && sourceStorageKey && packageValue?.storage_key;
  const publicationBase = publicationRoot
    ? path.join(path.resolve(publicationRoot),"published",compactPublication?safeId(packageValue.workspace_storage_key,"workspace storage key"):workspace,sourceStorageKey)
    : compactPublication
      ? path.join(root, "docs", ".vsc", "ia", safeId(packageValue.workspace_storage_key, "workspace storage key"), sourceStorageKey)
      : path.join(root, "docs", "visual-structure-canvas", "ideas", workspace, sourceStorageKey, "implementation");
  const packageRoot = path.join(publicationBase, compactPublication ? safeId(packageValue.storage_key, "implementation package storage key") : packageId);
  if (!inside(publicationRoot||root, packageRoot)) throw new Error("Idea Architect publication path escapes the project store.");

  if (await publishedPackageIsIntact(packageRoot, packageValue)) {
    return {...packageValue, package_root:packageRoot, manifest_path:path.join(packageRoot, "MANIFEST.json"), publication_reused:true};
  }
  try {
    await fs.access(packageRoot);
    throw new Error(`Idea Architect publication conflict: ${packageRoot}`);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  const temporaryRoot = `${packageRoot}.${process.pid}.${Date.now().toString(36)}.tmp`;
  const sourceDocumentsDirectory = String(packageValue.documents_directory || "documents");
  const publishedDocumentsDirectory = sourceDocumentsDirectory;
  const sourceDocuments = path.join(path.resolve(packageValue.package_root), sourceDocumentsDirectory);
  const publishedDocuments = path.join(temporaryRoot, publishedDocumentsDirectory);
  await fs.mkdir(publishedDocuments, {recursive:true});
  try {
    const documents = [];
    for (const item of packageValue.documents || []) {
      const relative = normalizeRelative(item.relative_path);
      const source = path.resolve(sourceDocuments, ...relative.split("/"));
      if (!inside(sourceDocuments, source)) throw new Error(`Unsafe implementation source document: ${relative}`);
      const content = await fs.readFile(source);
      const contentHash = `sha256:${sha256(content)}`;
      if (contentHash !== item.content_hash) throw new Error(`Implementation document changed after verification: ${relative}`);
      const target = path.resolve(publishedDocuments, ...relative.split("/"));
      if (!inside(publishedDocuments, target)) throw new Error(`Unsafe implementation publication document: ${relative}`);
      await fs.mkdir(path.dirname(target), {recursive:true});
      await fs.writeFile(target, content);
      documents.push({...item, relative_path:relative});
    }
    const manifest = {
      schema_version:1,
      publication_kind:"idea-architect-verified-implementation-package",
      storage_layout:compactPublication ? 2 : 1,
      storage_key:packageValue.storage_key || null,
      workspace_storage_key:packageValue.workspace_storage_key || null,
      technical_storage_key:packageValue.technical_storage_key || null,
      source_storage_key:sourceStorageKey,
      documents_directory:publishedDocumentsDirectory,
      package_id:packageId,
      idea_workspace_id:workspace,
      source_stage:sourceStage,
      source_revision:packageValue.source_revision ?? packageValue.technical_revision,
      plan_workspace_id:packageValue.plan_workspace_id || null,
      plan_profile:packageValue.plan_profile || null,
      technical_workspace_id:technical,
      technical_revision:packageValue.technical_revision ?? null,
      generation:packageValue.generation,
      check_id:packageValue.check_id || null,
      source_idea_hash:packageValue.source_idea_hash || null,
      canonical_document:packageValue.canonical_document,
      canonical_hash:packageValue.canonical_hash,
      technical_manifest_hash:packageValue.technical_manifest_hash || null,
      step_index:Array.isArray(packageValue.step_index) ? packageValue.step_index.map(item=>({...item})) : [],
      created_at:packageValue.created_at,
      published_at:new Date().toISOString(),
      documents
    };
    await fs.writeFile(path.join(temporaryRoot, "MANIFEST.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await fs.mkdir(publicationBase, {recursive:true});
    try { await fs.rename(temporaryRoot, packageRoot); }
    catch (error) {
      if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error?.code) || !(await publishedPackageIsIntact(packageRoot, packageValue))) throw error;
      await fs.rm(temporaryRoot, {recursive:true, force:true});
    }
    return {...manifest, package_root:packageRoot, manifest_path:path.join(packageRoot, "MANIFEST.json"), publication_reused:false};
  } catch (error) {
    await fs.rm(temporaryRoot, {recursive:true, force:true}).catch(() => {});
    throw error;
  }
}

function controlOutputSchema(kind, stage) {
  if (kind === "READINESS") return READINESS_OUTPUT_SCHEMA;
  return null;
}

function sessionKey(stage, technicalWorkspaceId = null) { return `${stage}:${technicalWorkspaceId || "idea"}`; }

function currentIdeaChecked(workspace) {
  const record=workspace.metadata.latest_successful_idea_result;
  const session=workspace.sessions.stages?.[sessionKey(IDEA_STAGE.IDEA)]||{};
  return Boolean(record)
    && workspace.metadata.idea_readiness==="IDEA_READY"
    && Number(record.idea_revision)===Number(workspace.metadata.idea_revision)
    && session.last_outcome==="READY_TO_TRANSITION"
    && Number(session.last_revision)===Number(workspace.metadata.idea_revision);
}

function catalogProgress(workspace) {
  const completed = new Set();
  if (workspace.foundation?.status === "COMPLETED") completed.add(IDEA_STAGE.FOUNDATION);
  const ideaSession = workspace.sessions.stages?.[sessionKey(IDEA_STAGE.IDEA)] || {};
  if (ideaSession.last_outcome === "READY_TO_TRANSITION" && Number(ideaSession.last_revision) === Number(workspace.metadata.idea_revision)) completed.add(IDEA_STAGE.IDEA);
  for (const technical of workspace.technicalWorkspaces || []) {
    const technicalId = technical.technical_workspace_id;
    const revision = Number(technical.workspace_revision || technical.revision || 0);
    const technicalSession = workspace.sessions.stages?.[sessionKey(IDEA_STAGE.TECHNICAL, technicalId)] || {};
    if (technicalSession.last_outcome === "READY_TO_TRANSITION" && Number(technicalSession.last_revision) === revision && technical.readiness === "TECHNICAL_READY" && !technical.stale) completed.add(IDEA_STAGE.TECHNICAL);
  }
  return [...completed];
}

function stageAvailability(workspace, technicalWorkspaceId = null) {
  const hasFoundation = Boolean(workspace.foundation);
  const foundationCompleted = workspace.foundation?.status === "COMPLETED";
  if (hasFoundation && !foundationCompleted) return {
    [IDEA_STAGE.FOUNDATION]: {available:true,completed:false},
    [IDEA_STAGE.IDEA]: {available:false,reason:"Сначала запустите разработку из основания идеи."},
    [IDEA_STAGE.TECHNICAL]: {available:false,reason:"Сначала завершите предыдущие стадии."}
  };
  const ideaRevision = Number(workspace.metadata.idea_revision || 0);
  const ideaReadiness = workspace.sessions.stages?.[sessionKey(IDEA_STAGE.IDEA)] || {};
  const ideaReady = ideaReadiness.last_outcome === "READY_TO_TRANSITION" && Number(ideaReadiness.last_revision) === ideaRevision;
  const selectedTechnicalId = technicalWorkspaceId || workspace.metadata.active_technical_workspace_id || null;
  const technical = selectedTechnicalId
    ? workspace.technicalWorkspaces.find(item => item.technical_workspace_id === selectedTechnicalId) || null
    : null;
  return {
    [IDEA_STAGE.FOUNDATION]: {available:hasFoundation,completed:foundationCompleted,reason:hasFoundation ? null : "Этот legacy workspace создан без Фазы 0."},
    [IDEA_STAGE.IDEA]: {available: true},
    [IDEA_STAGE.TECHNICAL]: {
      available: Boolean(technical) || ideaReady,
      requires_technical_workspace: !technical && ideaReady,
      reason: technical || ideaReady ? null : "Сначала успешно проверьте текущую ревизию идеи."
    }
  };
}

function parseControlResult(value) {
  const text = String(value || "").trim();
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && READINESS_OUTCOMES.includes(parsed.outcome)) return {outcome: parsed.outcome, message: String(parsed.message || "")};
  } catch (_) {}
  return null;
}

function publicPhaseReply(state) {
  const turn = state?.ideaArchitectTurn;
  return {
    phase:state?.phase || "ready",
    ...(state?.executionConfirmation ? {executionConfirmation:{...state.executionConfirmation}} : {}),
    ...(state?.error ? {error:{...state.error}} : {}),
    ...(turn ? {ideaArchitectTurn:{
      threadId:turn.threadId || null,
      turnId:turn.turnId || null,
      response:turn.response ?? null,
      activities:Array.isArray(turn.activities) ? turn.activities.map(item => ({...item})) : [],
      modelId:turn.modelId || null,
      reasoningEffort:turn.reasoningEffort || null,
      usage:turn.usage ? {...turn.usage} : null,
      instructionBootstrapApplied:Boolean(turn.instructionBootstrapApplied),
      staticInstructionChars:Number(turn.staticInstructionChars || 0),
      turnContextChars:Number(turn.turnContextChars || 0),
      materialAttachmentCount:Number(turn.materialAttachmentCount || 0)
    }} : {})
  };
}

function implementationSessionsForPackage(packageRecord, tasks = []) {
  const sessions = new Map();
  for (const value of packageRecord?.implementation_sessions || []) {
    const sessionId = String(value?.implementation_session_id || "").trim();
    if (sessionId) sessions.set(sessionId, {...value,implementation_session_id:sessionId});
  }
  for (const task of tasks) {
    const handoff = task?.implementationHandoff;
    const sessionId = String(handoff?.implementationSessionId || "").trim();
    if (!sessionId || handoff?.packageId !== packageRecord?.package_id) continue;
    const previous = sessions.get(sessionId) || null;
    sessions.set(sessionId, {
      implementation_session_id:sessionId,
      created_at:previous?.created_at || task.createdAt || task.updatedAt || null,
      updated_at:previous?.updated_at || task.updatedAt || task.createdAt || null,
      chat_thread_id:previous?.chat_thread_id || null,
      managed_task_id:task.taskId || task.id || previous?.managed_task_id || null,
      last_destination:previous?.last_destination || "managed_task"
    });
  }
  return [...sessions.values()].sort((left,right) => String(left.updated_at || left.created_at || "").localeCompare(String(right.updated_at || right.created_at || "")));
}

function enrichImplementationPackages(records = [], tasks = []) {
  return records.map(record => ({...record,implementation_sessions:implementationSessionsForPackage(record,tasks)}));
}

function descendantGroups(layouts, groupId, result = new Set()) {
  for (const layout of layouts || []) {
    if (layout?.parentGroupId !== groupId || result.has(layout.id)) continue;
    result.add(layout.id);
    descendantGroups(layouts, layout.id, result);
  }
  return result;
}

function captureSubject(canvas, subjectType, subjectId) {
  if (subjectType === SUBJECT_TYPE.CAPSULE) {
    const node = (canvas.nodes || []).find(item => String(item.id) === String(subjectId));
    if (!node) throw new Error("Выбранная капсула больше не существует на полотне.");
    return {revision: canvas.version || null, capsuleIds: [node.id], subject: {id: node.id, title: node.title || node.name || node.id, description: node.description || ""}, capsules: [node]};
  }
  const group = (canvas.layouts || []).find(item => String(item.id) === String(subjectId) && item.layoutKind === "group");
  if (!group) throw new Error("Выбранная группа больше не существует на полотне.");
  const groupIds = descendantGroups(canvas.layouts || [], group.id);
  groupIds.add(group.id);
  const memberIds = new Set();
  for (const layout of canvas.layouts || []) if (groupIds.has(layout.id)) for (const memberId of layout.memberIds || []) memberIds.add(String(memberId));
  const capsules = (canvas.nodes || []).filter(item => memberIds.has(String(item.id)));
  return {revision: canvas.version || null, capsuleIds: capsules.map(item => item.id), subject: {id: group.id, title: group.title || group.id, description: group.description || ""}, group, capsules};
}

class IdeaArchitectService {
  constructor({workflowStore, projectContextService, projectRootProvider = null, chatService, promptLibrary = new IdeaArchitectPromptLibrary(), enterOrdinaryChatMode = null, projectRuntimeFactory = null, projectRootsProvider = null, startProjectImplementation = null,getInstructionLocale=()=>"ru"} = {}) {
    Object.assign(this, {workflowStore, projectContextService, chatService, promptLibrary});
    this.getInstructionLocale=getInstructionLocale;
    this.projectRootProvider = typeof projectRootProvider === "function" ? projectRootProvider : null;
    this.projectRuntimeFactory = typeof projectRuntimeFactory === "function" ? projectRuntimeFactory : null;
    this.projectRootsProvider = typeof projectRootsProvider === "function" ? projectRootsProvider : () => [];
    this.enterOrdinaryChatMode = typeof enterOrdinaryChatMode === "function" ? enterOrdinaryChatMode : async () => {};
    this.startProjectImplementation = typeof startProjectImplementation === "function" ? startProjectImplementation : null;
    this.chatService?.setIdeaArchitectMessageHandler?.(payload => this.sendMessage(payload));
    this.chatService?.setIdeaArchitectGenerationChangeHandler?.(payload => this.recordAccountGenerationBoundary(payload));
    this.chatService?.setConversationOwnerProvider?.(projectRoot => this.knownConversationOwners(projectRoot));
    this.stores = new Map();
    this.localStageCallbacks = new Set();
    this.projectRuntimes = new Map();
    this.preparedProjectImplementations = new Map();
    this.chatService?.setIdeaArchitectChainOwnerProvider?.(scope=>this.planService?.writerForScope(scope)||null);
    this.operationRunner = new PhaseOperationRunner({chatService, promptLibrary});
    this.transitionService = new PhaseTransitionService({
      runner:this.operationRunner,
      projectRootProvider:()=>this.projectRoot(),
      storeProvider:() => this.store(),
      captureActivation:workspaceId=>{const visible=this.chatService?.ideaArchitectScope,projectPath=this.projectRoot();return visible?.workspaceId===workspaceId&&visible.scopeSessionId&&visible.projectPath&&path.resolve(visible.projectPath).toLowerCase()===path.resolve(projectPath).toLowerCase()?Object.freeze({projectPath,workspaceId,scopeSessionId:visible.scopeSessionId}):null;},
      activateStage:(workspaceId,stage,technicalWorkspaceId,binding)=>this.preparePhaseStage(workspaceId,stage,technicalWorkspaceId,binding),
      startWorkingStage:payload => this.sendMessage({...payload, kind:"WORK", hiddenUserMessage:true,...(payload.operationId?{[INTERNAL_RESUME_OPERATION_ID]:payload.operationId}:{})}),
      reconcileStartup:async({store,workspaceId,operation})=>{
        if(operation.operation_kind!=='TECHNICAL_STARTUP'||operation.stage!=='TECHNICAL'||!operation.technical_workspace_id)throw Object.assign(Error('Native technical startup owner is invalid.'),{code:'NATIVE_STOP_UNCONFIRMED',nativeEffectUnknown:true,nativeThreadId:operation.thread_id||null,nativeTurnId:operation.native_execution_checkpoint?.reference?.turnId||null});
        if(!operation.thread_id)return{status:"empty"};
        const projectRoot=this.projectRoot();
        if(this.store(projectRoot)!==store)throw Object.assign(Error('Captured technical startup store changed.'),{code:'NATIVE_STOP_UNCONFIRMED',nativeEffectUnknown:true,nativeThreadId:operation.thread_id,nativeTurnId:operation.native_execution_checkpoint?.reference?.turnId||null});
        const checkpoint=operation.native_execution_checkpoint?.reference;
        if(!checkpoint?.turnId||checkpoint.threadId!==operation.thread_id)throw Object.assign(Error('Saved technical startup ACK is unavailable.'),{code:'NATIVE_STOP_UNCONFIRMED',nativeEffectUnknown:true,nativeThreadId:operation.thread_id,nativeTurnId:checkpoint?.turnId||null});
        const binding=require('./phase-turn-proof').phaseTurnBinding({store,workspaceId,operation,conversation:true,projectPath:projectRoot});
        try{
          const proof=await this.chatService.inspectIdeaArchitectPhaseProcesses({projectRoot,nativePhaseOwner:binding.nativePhaseOwner,checkpoint:{threadId:checkpoint.threadId,turnId:checkpoint.turnId},validateReceipt:binding.validateNativePhaseBinding,stop:false});
          if(proof.effectActive===true&&!proof.unknown)return{status:'running',turnId:checkpoint.turnId};
          if(proof.effectStopped!==true||proof.effectActive!==false||proof.unknown!==false)throw Object.assign(Error('Technical startup processes are not stopped.'),{code:'NATIVE_STOP_UNCONFIRMED'});
          return{status:proof.nativeStatus,turnId:checkpoint.turnId};
        }catch(error){throw Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:checkpoint.threadId,nativeTurnId:checkpoint.turnId});}
      }
    });
    this.planService = new PlanService({storeProvider:() => this.store(),chatService,promptLibrary,getInstructionLocale});
    this.foundationMaterialService = new FoundationMaterialService({storeProvider:() => this.store()});
    this.foundationLaunchService = new FoundationLaunchService({
      storeProvider:() => this.store(),
      materialService:this.foundationMaterialService,
      chatService,
      promptLibrary,
      projectRootProvider:() => this.projectRoot(),
      captureCapsule:async workspace => captureSubject(await this.canvas(),SUBJECT_TYPE.CAPSULE,workspace.metadata.subject.id),
      implementationCapability:() => this.foundationImplementationCapability()
    });
  }

  async recordAccountGenerationBoundary({projectPath,threadId,scope}={}) {
    // Credentials belong to the connection, not to a conversation. No stage
    // session needs rewriting, and closed projects must not be enumerated.
    return {threadId:threadId||scope?.threadId||null,previousThreadIds:scope?.previousThreadIds||[]};
  }

  projectRoot() {
    const root = this.projectRootProvider ? this.projectRootProvider() : this.projectContextService?.getContext?.().currentProjectDirectory || null;
    if (!root) throw new Error("Сначала откройте проект.");
    return root;
  }

  store(projectRoot = this.projectRoot()) {
    const key = path.resolve(projectRoot).toLowerCase();
    if (!this.stores.has(key)) { const projectPaths = this.workflowStore.paths(projectRoot); this.stores.set(key, new IdeaArchitectStore({projectStore: projectPaths.store, projectId: projectPaths.projectId})); }
    return this.stores.get(key);
  }

  controlStoreReadonly(projectRoot) {
    // Controls use the canonical owner instance. A Center read must not create
    // a store, read an unbounded layout in its constructor, or adopt a cycle.
    const store=this.stores.get(path.resolve(projectRoot).toLowerCase());
    if(!store)throw Object.assign(Error('Native Idea owner is not loaded.'),{code:'EXECUTION_CONTROL_UNAVAILABLE'});
    return store;
  }

  async executionContextReadonly(){const store=this.store(),saved=await store.readExecutionContextReadonly();if(saved?.context.reference.operationKind!=='PLAN_CHAIN'&&this.transitionService.queueAdapter)return this.transitionService.queueAdapter.executionContextReadonly(store);return this.planService.queueAdapter?.executionContextReadonly(store)||{status:'unavailable',allowedActions:[]};}
  async controlExecution(request){const store=this.store(),operation=await store.readOperationReadonly(request.workspaceId,request.operationId),adapter=operation?.operation_kind==='PLAN_CHAIN'?this.planService.queueAdapter:this.transitionService.queueAdapter;if(!adapter)throw Object.assign(Error('Native Idea execution control is unavailable.'),{code:'EXECUTION_CONTROL_UNAVAILABLE'});return adapter.controlExecution(store,request);}

  async knownConversationOwners(projectRoot = this.projectRoot()) {
    const store=this.store(projectRoot),indexed=await store.listWorkspaces({includeArchived:true}),records=[];
    for(const item of indexed){
      const workspace=await store.getWorkspace(item.idea_workspace_id);
      const workspaceId=workspace.metadata.idea_workspace_id;
      for(const [sessionKeyValue,session] of Object.entries(workspace.sessions?.stages||{})){
        const threadId=String(session?.thread_id||"").trim();if(!threadId)continue;
        const [stage,technicalWorkspaceId]=String(sessionKeyValue).split(":");
        records.push({threadId,authoritative:true,owner:{kind:"idea-architect",ownerId:workspaceId,workspaceId,stage,technicalWorkspaceId:technicalWorkspaceId&&technicalWorkspaceId!=="idea"?technicalWorkspaceId:undefined}});
      }
      for(const plan of workspace.planWorkspaces||[]){
        for(const [role,key] of [["plan-author","author_thread_id"],["plan-reviewer","reviewer_thread_id"]]){
          const threadId=String(plan?.[key]||"").trim();if(!threadId)continue;
          records.push({threadId,authoritative:true,owner:{kind:"idea-architect",ownerId:workspaceId,workspaceId,stage:String(plan.profile||"PLAN"),technicalWorkspaceId:plan.technical_workspace_id||undefined,planId:plan.plan_id,role}});
        }
      }
    }
    return records;
  }

  projectRuntime(workspaceId, projectRoot = this.projectRoot(), projectId = null) {
    const workspace = safeId(workspaceId, "workspace id");
    if (!this.projectRuntimeFactory) {
      const error = new Error("Project runtime is unavailable.");
      error.code = "PROJECT_RUNTIME_UNAVAILABLE";
      throw error;
    }
    const store = this.store(projectRoot);
    const documentRoot = store.paths.workspace(workspace).root;
    const runtimeProjectId=projectId||store.projectId;
    const key = `${path.resolve(documentRoot).toLowerCase()}\n${runtimeProjectId}`;
    if (!this.projectRuntimes.has(key)) this.projectRuntimes.set(key, this.projectRuntimeFactory({documentRoot, workspaceId:workspace, projectId:runtimeProjectId}));
    return this.projectRuntimes.get(key);
  }

  writeProjectCurrentTask(workspaceId, request, context = null) { return this.projectRuntime(workspaceId).writeCurrentTask(request, context); }
  writeProjectDirectOrder(workspaceId, request, context = null) { return this.projectRuntime(workspaceId).writeDirectOrder(request, context); }
  writeProjectTechManifest(workspaceId, request, context = null) { return this.projectRuntime(workspaceId).writeTechManifest(request, context); }
  writeProjectPlanMap(workspaceId, request, context = null) { return this.projectRuntime(workspaceId).writePlanMap(request, context); }
  writeProjectPlanGroup(workspaceId, request, context = null) { return this.projectRuntime(workspaceId).writePlanGroup(request, context); }
  writeProjectPlanPackage(workspaceId, request, context = null) { return this.projectRuntime(workspaceId).writePlanPackage(request, context); }
  writeProjectVerificationPlan(workspaceId, request, context = null) { return this.projectRuntime(workspaceId).writeVerificationPlan(request, context); }
  dispatchProjectWork(workspaceId, request, invocation) { return this.projectRuntime(workspaceId).dispatchWork(request, invocation); }
  transferProjectToWork(workspaceId, request) { return this.projectRuntime(workspaceId).transferToWork(request); }

  async canvas(projectRoot = this.projectRoot()) {
    if (this.workflowStore.storage?.readCanvasProject) {
      return JSON.parse((await this.workflowStore.storage.readCanvasProject(projectRoot)).projectJson);
    }
    if (this.workflowStore.storage?.loadCanvasProject) {
      return JSON.parse((await this.workflowStore.storage.loadCanvasProject(projectRoot)).projectJson);
    }
    const file = this.workflowStore.paths(projectRoot).projectJson;
    return JSON.parse(await fs.readFile(file, "utf8"));
  }

  async canvasIdentities(projectRoot = this.projectRoot()) {
    return this.workflowStore.storage?.readCanvasIdentities
      ? this.workflowStore.storage.readCanvasIdentities(projectRoot)
      : this.canvas(projectRoot);
  }

  async createWorkspace(payload = {}) {
    const projectRoot = this.projectRoot();
    const subjectType = payload.subjectType === SUBJECT_TYPE.GROUP ? SUBJECT_TYPE.GROUP : SUBJECT_TYPE.CAPSULE;
    const flowVersion = Number(payload.flowVersion || 1);
    if (flowVersion === 2 && subjectType !== SUBJECT_TYPE.CAPSULE) throw new Error("Новые идеи Фазы 0 создаются только из секции капсулы.");
    if (flowVersion === 2 && (payload.basedOn || payload.basedOnWorkspaceId)) throw new Error("Групповая основа не используется для новых идей Фазы 0.");
    const snapshot = captureSubject(await this.canvas(projectRoot), subjectType, payload.subjectId);
    let basedOn = payload.basedOn || null;
    let basedOnDocuments = null;
    if (payload.basedOnWorkspaceId) {
      const sourceWorkspace = await this.store(projectRoot).getWorkspace(payload.basedOnWorkspaceId);
      if ((sourceWorkspace.metadata.subject.type || String(sourceWorkspace.metadata.subject.kind).toUpperCase()) !== SUBJECT_TYPE.GROUP || !sourceWorkspace.sourceManifest.capsule_ids?.map(String).includes(String(payload.subjectId))) throw new Error("Выбранная групповая идея не относится к этой капсуле.");
      const sourcePaths = this.store(projectRoot).paths.workspace(payload.basedOnWorkspaceId);
      const full = await fs.readFile(path.join(sourcePaths.idea, "IDEA.md"), "utf8");
      const checked = sourceWorkspace.metadata.latest_successful_idea_result;
      basedOn = {subjectKind:"GROUP",subjectId:sourceWorkspace.metadata.subject.id,sourceKind:checked ? "group_checked_idea" : "group_working_idea",sourceWorkspaceId:payload.basedOnWorkspaceId,sourceIdeaCheckId:checked?.check_id || null,artifactHash:`sha256:${sha256(full)}`};
      basedOnDocuments = {full};
    }
    return this.store(projectRoot).createWorkspace({
      subjectType,
      subjectId: payload.subjectId,
      subjectTitle: payload.subjectTitle || snapshot.subject.title,
      title: payload.title,
      autonomyMode: payload.autonomyMode,
      accessMode: payload.accessMode,
      sourceSnapshot: snapshot,
      supportingRefs: payload.supportingRefs,
      basedOn,
      basedOnDocuments,
      flowVersion,
      stageInstructionSet:this.captureStageInstructions()
    });
  }
  captureStageInstructions(){return require('./stage-instruction-parts').capture(this.getInstructionLocale());}

  async listWorkspaces(payload = {}) { return this.store().listWorkspaces(payload); }
  async catalog(payload = {}) {
    const store = this.store();
    const index = await store.readScreenIndex();
    const query = String(payload.query || "").trim().toLocaleLowerCase("ru");
    const completion = ["in_progress", "complete", "archived"].includes(payload.completion) ? payload.completion : "all";
    const subjectType = [SUBJECT_TYPE.CAPSULE, SUBJECT_TYPE.GROUP].includes(payload.subjectType) ? payload.subjectType : null;
    // The first paint only needs the durable index. Full readiness and search
    // results are loaded separately; getWorkspace performs migrations and can
    // be expensive for every historical idea in a large project.
    if(payload.fast&&!query&&completion==="all"&&!subjectType){
      const items=(index.workspaces||[]).map(item=>({
        workspace_id:item.idea_workspace_id,title:item.title,subject:item.subject,
        current_stage:item.current_stage,idea_readiness:item.idea_readiness,
        status:item.status||"ACTIVE",category:item.status==="ARCHIVED"?"archived":"in_progress",
        idea_completed:false,technical_completed:false,completed_stages:[],stale:false,
        created_at:item.created_at||null,updated_at:item.updated_at||null,matched_documents:[],
        is_last_opened:item.idea_workspace_id===index.last_opened_workspace_id
      })).sort((left,right)=>Number(right.is_last_opened)-Number(left.is_last_opened)||String(right.updated_at||"").localeCompare(String(left.updated_at||"")));
      let canvas={nodes:[]};try{canvas=await this.canvasIdentities();}catch(_){}
      const nodeById=new Map((canvas.nodes||[]).map(node=>[String(node.id),node]));
      const capsuleMap=new Map();
      for(const item of items.filter(value=>(value.subject?.type||String(value.subject?.kind||"").toUpperCase())===SUBJECT_TYPE.CAPSULE)){
        const id=String(item.subject.id),live=nodeById.get(id);
        if(!capsuleMap.has(id))capsuleMap.set(id,{subject:{type:SUBJECT_TYPE.CAPSULE,id,title:live?.title||live?.name||item.subject.title||id},subject_availability:live?"AVAILABLE":"MISSING",items:[]});
        capsuleMap.get(id).items.push(item);
      }
      const selectedCapsuleId=payload.selectedSubjectType===SUBJECT_TYPE.CAPSULE?String(payload.selectedSubjectId||""):"";
      if(selectedCapsuleId&&!capsuleMap.has(selectedCapsuleId)&&nodeById.has(selectedCapsuleId)){
        const live=nodeById.get(selectedCapsuleId);capsuleMap.set(selectedCapsuleId,{subject:{type:SUBJECT_TYPE.CAPSULE,id:selectedCapsuleId,title:live.title||live.name||selectedCapsuleId},subject_availability:"AVAILABLE",items:[]});
      }
      const capsuleSections=[...capsuleMap.values()].map(section=>({...section,is_selected:section.subject.id===selectedCapsuleId,is_active:section.items.some(item=>item.is_last_opened),is_last_opened:section.items.some(item=>item.is_last_opened)})).sort((left,right)=>Number(right.is_selected)-Number(left.is_selected)||Number(right.is_last_opened)-Number(left.is_last_opened)||left.subject.title.localeCompare(right.subject.title,"ru"));
      return {lastOpenedWorkspaceId:index.last_opened_workspace_id||null,lastOpenedAt:index.last_opened_at||null,items,capsule_sections:capsuleSections,group_items:items.filter(value=>(value.subject?.type||String(value.subject?.kind||"").toUpperCase())===SUBJECT_TYPE.GROUP)};
    }
    const indexed = index.workspaces.filter(item=>!subjectType||(item.subject?.type||String(item.subject?.kind||"").toUpperCase())===subjectType);
    const loadedItems = await Promise.all(indexed.map(async item => {
      const workspace = await store.getWorkspace(item.idea_workspace_id,{screen:true});
      const archived = workspace.metadata.status === "ARCHIVED";
      const ideaCompleted = currentIdeaChecked(workspace);
      const category = archived ? "archived" : ideaCompleted ? "complete" : "in_progress";
      if (completion !== "all" && completion !== category) return null;
      let matchedDocuments = [];
      if (query) {
        const base = [workspace.metadata.title, workspace.metadata.subject?.title, workspace.metadata.subject?.id].join("\n").toLocaleLowerCase("ru");
        if (!base.includes(query)) {
          const documents = await store.listDocuments(item.idea_workspace_id, {technicalWorkspaceId: workspace.metadata.active_technical_workspace_id,includeRevisionContent:false,preloadedWorkspace:workspace});
          matchedDocuments = documents.filter(document => document.scope === "idea" && `${document.relativePath}\n${document.content || ""}`.toLocaleLowerCase("ru").includes(query)).map(document => document.relativePath).slice(0, 3);
          if (!matchedDocuments.length) return null;
        }
      }
      const activeTechnical = workspace.technicalWorkspaces.find(technical => technical.technical_workspace_id === workspace.metadata.active_technical_workspace_id) || workspace.technicalWorkspaces.at(-1) || null;
      const completedStages = catalogProgress(workspace);
      return {
        workspace_id: item.idea_workspace_id,
        title: workspace.metadata.title,
        subject: workspace.metadata.subject,
        current_stage: workspace.metadata.current_stage,
        idea_readiness: workspace.metadata.idea_readiness,
        autonomy_mode: workspace.metadata.autonomy_mode,
        access_mode: workspace.metadata.access_mode || "partial",
        status: workspace.metadata.status,
        category,
        idea_completed: ideaCompleted,
        technical_completed: completedStages.includes(IDEA_STAGE.TECHNICAL),
        completed_stages: completedStages,
        stale: Boolean(activeTechnical?.stale || activeTechnical?.readiness === "STALE"),
        technical_title: activeTechnical?.title || null,
        created_at: workspace.metadata.created_at,
        updated_at: workspace.metadata.updated_at,
        matched_documents: matchedDocuments,
        is_last_opened: item.idea_workspace_id === index.last_opened_workspace_id
      };
    }));
    const items = loadedItems.filter(Boolean);
    items.sort((left, right) => Number(right.is_last_opened) - Number(left.is_last_opened) || String(right.updated_at || "").localeCompare(String(left.updated_at || "")));
    let canvas = {nodes:[],layouts:[]};
    try { canvas = await this.canvas(); } catch (_) {}
    const nodeById = new Map((canvas.nodes || []).map(node => [String(node.id),node]));
    const capsuleMap = new Map();
    for (const item of items.filter(value => (value.subject?.type || String(value.subject?.kind || "").toUpperCase()) === SUBJECT_TYPE.CAPSULE)) {
      const id = String(item.subject.id);
      if (!capsuleMap.has(id)) {
        const live = nodeById.get(id);
        capsuleMap.set(id,{subject:{type:SUBJECT_TYPE.CAPSULE,id,title:live?.title || live?.name || item.subject.title || id},subject_availability:live ? "AVAILABLE" : "MISSING",items:[]});
      }
      capsuleMap.get(id).items.push(item);
    }
    const selectedCapsuleId = payload.selectedSubjectType === SUBJECT_TYPE.CAPSULE ? String(payload.selectedSubjectId || "") : "";
    if (selectedCapsuleId && !capsuleMap.has(selectedCapsuleId) && nodeById.has(selectedCapsuleId)) {
      const live = nodeById.get(selectedCapsuleId);
      capsuleMap.set(selectedCapsuleId,{subject:{type:SUBJECT_TYPE.CAPSULE,id:selectedCapsuleId,title:live.title || live.name || selectedCapsuleId},subject_availability:"AVAILABLE",items:[]});
    }
    const capsuleSections = [...capsuleMap.values()].map(section => ({
      ...section,
      is_selected:section.subject.id === selectedCapsuleId,
      is_active:section.items.some(item => item.workspace_id === index.last_opened_workspace_id),
      is_last_opened:section.items.some(item => item.workspace_id === index.last_opened_workspace_id)
    })).sort((left,right) => Number(right.is_selected)-Number(left.is_selected) || Number(right.is_last_opened)-Number(left.is_last_opened) || left.subject.title.localeCompare(right.subject.title,"ru"));
    const groupItems = items.filter(value => (value.subject?.type || String(value.subject?.kind || "").toUpperCase()) === SUBJECT_TYPE.GROUP);
    return {lastOpenedWorkspaceId: index.last_opened_workspace_id || null, lastOpenedAt: index.last_opened_at || null, items, capsule_sections:capsuleSections, group_items:groupItems};
  }
  async relatedGroupSources(subjectId) {
    const store = this.store();
    const {workspaces}=await store.readScreenIndex();
    const groups=workspaces.filter(item=>item.status!=='ARCHIVED'&&(item.subject?.type||String(item.subject?.kind||'').toUpperCase())===SUBJECT_TYPE.GROUP);
    const result = [];
    for (const item of groups) {
      const workspace = await store.getWorkspace(item.idea_workspace_id,{screen:true});
      if (workspace.sourceManifest.capsule_ids?.map(String).includes(String(subjectId))) result.push({...item, source_kind: workspace.metadata.latest_successful_idea_result ? "group_checked_idea" : "group_working_idea"});
    }
    return result;
  }

  async syncSubject(workspaceId) {
    if(this.chatService.ideaArchitectScope?.workspaceId===workspaceId)this.chatService.assertIdeaArchitectQueueIdle?.();
    const projectRoot = this.projectRoot();
    const store = this.store(projectRoot);
    const workspace = await store.getWorkspace(workspaceId);
    const snapshot = captureSubject(await this.canvas(projectRoot), workspace.metadata.subject.type || String(workspace.metadata.subject.kind).toUpperCase(), workspace.metadata.subject.id);
    await store.syncSubjectSnapshot(workspaceId, snapshot);
    return this.viewModel(workspaceId);
  }

  async viewModel(workspaceId, {technicalWorkspaceId = null, viewedStage = null, preloadedWorkspace = null, skipRecovery = false, screenOnly = false, projectRoot = null, signal} = {}) {
    projectRoot=projectRoot||this.projectRoot();
    const store = this.store(projectRoot);
    if (!skipRecovery){
      const recovery=Object.create(this.foundationLaunchService),materials=Object.create(this.foundationMaterialService);
      recovery.storeProvider=()=>store;recovery.projectRootProvider=()=>projectRoot;materials.storeProvider=()=>store;recovery.materialService=materials;
      await recovery.recoverWorkspace(workspaceId);
    }
    if(!preloadedWorkspace)await this.planService.forStore(store,projectRoot).repairPlanLinks(workspaceId);
    const workspace = preloadedWorkspace || await store.getWorkspace(workspaceId);
    signal?.throwIfAborted();
    const operations=await store.listOperations(workspaceId);
    signal?.throwIfAborted();
    const unfinishedStatuses=new Set(["PREPARING","RUNNING","PAUSED","COMMITTING"]);
    const orphanedTransition=workspace.metadata.current_stage===IDEA_STAGE.IDEA
      ? operations.find(item=>item.operation_kind==="TRANSITION_TECHNICAL"&&item.status==="COMMITTED"&&workspace.technicalWorkspaces.some(technical=>technical.technical_workspace_id===item.technical_workspace_id)&&workspace.sessions.stages?.[sessionKey(IDEA_STAGE.TECHNICAL,item.technical_workspace_id)]?.status!=="ACTIVE")
      : null;
    const selectedTechnicalId = technicalWorkspaceId || workspace.metadata.active_technical_workspace_id || orphanedTransition?.technical_workspace_id || null;
    const availability=stageAvailability(workspace,selectedTechnicalId);
    const requestedStage=viewedStage||workspace.viewState?.expanded_stage||workspace.metadata.current_stage;
    const selectedViewStage=availability[requestedStage]?.available&&!availability[requestedStage]?.requires_technical_workspace?requestedStage:workspace.metadata.current_stage;
    const enrichedWorkspace = {
      ...workspace,
      metadata:{...workspace.metadata,implementation_packages:enrichImplementationPackages(workspace.metadata.implementation_packages || [],[])},
      technicalWorkspaces:(workspace.technicalWorkspaces || []).map(technical => ({...technical,implementation_packages:enrichImplementationPackages(technical.implementation_packages || [],[])})),
      // The workbench only needs plan status, groups and the step index during
      // startup. Full plan documents remain available through planView on demand.
      planWorkspaces:(workspace.planWorkspaces||[]).map(plan=>plan.damaged||Number(plan.schema_version)===2?plan:{...plan,state:PLAN_STATE.STALE,legacy_format:true})
    };
    const [subjectState, documents, manifest, implementation] = await Promise.all([
      (screenOnly ? this.canvasIdentities(projectRoot) : this.canvas(projectRoot)).then(canvas => {
        if(screenOnly){
          const type=workspace.metadata.subject.type||String(workspace.metadata.subject.kind).toUpperCase();
          const items=type===SUBJECT_TYPE.CAPSULE?canvas.nodes:canvas.layouts;
          return {diverged:null,checked:false,stored_hash:workspace.metadata.subject_snapshot_hash,current_hash:null,subject_available:(items||[]).some(item=>String(item.id)===String(workspace.metadata.subject.id))};
        }
        const snapshot = captureSubject(canvas, workspace.metadata.subject.type || String(workspace.metadata.subject.kind).toUpperCase(), workspace.metadata.subject.id);
        const currentHash = `sha256:${sha256(JSON.stringify(snapshot || {}))}`;
        return {diverged:currentHash !== workspace.metadata.subject_snapshot_hash, stored_hash:workspace.metadata.subject_snapshot_hash, current_hash:currentHash};
      }).catch(() => ({diverged:true, stored_hash:workspace.metadata.subject_snapshot_hash, current_hash:null})),
      store.listDocuments(workspaceId, {technicalWorkspaceId:selectedTechnicalId, includeRevisionContent:false, preloadedWorkspace:workspace,signal}),
      this.promptLibrary.manifest(),
      workspace.foundation?.status === "EDITABLE" ? this.foundationImplementationCapability() : Promise.resolve({available:true,reason:null})
    ]);
    signal?.throwIfAborted();
    const safeMaterials = (workspace.materialsManifest.materials || []).map(item => item.role === "FOUNDATION"
      ? publicMaterial(item)
      : {...item,source:item.source ? {location:item.source.location,path:item.source.location === "project" ? item.source.path : null} : null});
    const foundationMaterials = safeMaterials.filter(item => item.role === "FOUNDATION");
    const pendingCheck=operations.find(item=>item.operation_kind===`${selectedViewStage}_READINESS`&&unfinishedStatuses.has(item.status)&&(selectedViewStage!==IDEA_STAGE.TECHNICAL||item.technical_workspace_id===selectedTechnicalId));
    const pendingDocuments=operations.find(item=>item.operation_kind==="TRANSITION_TECHNICAL"&&unfinishedStatuses.has(item.status));
    const pendingStartup=operations.find(item=>item.operation_kind==="TECHNICAL_STARTUP"&&item.technical_workspace_id===selectedTechnicalId&&unfinishedStatuses.has(item.status));
    const committedTransition=selectedTechnicalId?operations.find(item=>item.operation_kind==="TRANSITION_TECHNICAL"&&item.technical_workspace_id===selectedTechnicalId&&item.status==="COMMITTED"):null;
    const technicalSession=workspace.sessions.stages?.[sessionKey(IDEA_STAGE.TECHNICAL,selectedTechnicalId)]||{};
    const transitionOperation=selectedViewStage===IDEA_STAGE.IDEA&&pendingDocuments?pendingDocuments:null;
    const transitionProgress=transitionOperation
      ? {phase:"DOCUMENTS",status:transitionOperation.status,operationId:transitionOperation.operation_id,technicalWorkspaceId:transitionOperation.technical_workspace_id,currentStep:transitionOperation.current_step||null,message:transitionOperation.last_error?.message||null,canContinue:transitionOperation.status==="PAUSED"}
      : (committedTransition||orphanedTransition)&&(technicalSession.status==="STARTING"||technicalSession.status==="ACTIVE"&&!technicalSession.last_turn_id||pendingStartup||orphanedTransition)&&!(technicalSession.status==="ACTIVE"&&technicalSession.last_turn_id)
        ? {phase:"CHAT",status:pendingStartup?.status||"PAUSED",operationId:pendingStartup?.operation_id||null,technicalWorkspaceId:selectedTechnicalId,currentStep:"START_CHAT",message:pendingStartup?.last_error?.message||null,canContinue:!pendingStartup||["PAUSED","PREPARING"].includes(pendingStartup.status)}
        : null;
    const pendingOperation=pendingCheck||(selectedViewStage===IDEA_STAGE.IDEA?pendingDocuments:pendingStartup)||null;
    let foundationSnapshot = null;
    if (workspace.foundation?.completed_launch_id) {
      const snapshotFile = path.join(store.paths.workspace(workspaceId).foundationSnapshots,workspace.foundation.completed_launch_id,"FOUNDATION_SNAPSHOT.json");
      foundationSnapshot = await fs.readFile(snapshotFile,"utf8").then(JSON.parse).catch(()=>null);
      if (foundationSnapshot) foundationSnapshot = {...foundationSnapshot,materials:(foundationSnapshot.materials || []).map(item => ({id:item.id,name:item.name,kind:item.kind,size:item.size,status:item.status,hash:item.hash,error:item.error}))};
    }
    return {
      ...enrichedWorkspace,
      materialsManifest:{...workspace.materialsManifest,materials:safeMaterials},
      foundationMaterials,
      foundationCapabilities:{implementation},
      foundationSnapshot,
      selectedTechnicalWorkspaceId: selectedTechnicalId,
      documents,
      promptManifest: {version: manifest.version, files: manifest.files},
      subjectDivergence: subjectState,
      stageOrder: DISPLAY_STAGE_ORDER,
      stageGraph: STAGE_GRAPH,
      stageAvailability: availability,
      pendingPhaseOperation:pendingOperation?{operationId:pendingOperation.operation_id,kind:pendingOperation.operation_kind,status:pendingOperation.status,currentStep:pendingOperation.current_step||null,technicalWorkspaceId:pendingOperation.technical_workspace_id||null,canContinue:pendingOperation.status==="PAUSED",canRestart:pendingOperation.operation_kind==="TRANSITION_TECHNICAL",canCancel:pendingOperation.operation_kind!=="TECHNICAL_STARTUP",message:pendingOperation.last_error?.message||null}:null,
      transitionProgress,
      workflowStage:workspace.metadata.current_stage,
      viewedStage:selectedViewStage,
      currentSessionKey: sessionKey(selectedViewStage, stageScope(selectedViewStage)==="technical"?selectedTechnicalId:null)
    };
  }

  async documentRevision(workspaceId, payload = {}) {
    return this.store().readDocumentRevision(workspaceId, payload);
  }

  async foundationImplementationCapability() {
    const sandboxState = await inspectWindowsSandboxState();
    if (!sandboxState.healthy) {
      return {
        available:false,
        blocking:true,
        code:"WINDOWS_SANDBOX_STATE_CORRUPT",
        reason:"Состояние Windows sandbox Codex повреждено. Полностью закройте Codex и Canvas, переименуйте файл .codex\\.sandbox\\deny_read_acl_state.json и запустите приложение снова."
      };
    }
    let root = null;
    try { root = this.projectRoot(); } catch (_) { return {available:false,reason:"Подключённый проект не выбран."}; }
    try {
      const stat = await fs.stat(root);
      await fs.access(root,require("fs").constants.R_OK);
      if (!stat.isDirectory()) return {available:false,reason:"Корень подключённого проекта не является папкой."};
      const compatibility = await inspectWindowsProjectRoot(root);
      if (!compatibility.compatible) {
        const names = compatibility.issues.slice(0,3).map(item => `«${item.name}»`).join(", ");
        return {
          available:false,
          code:"WINDOWS_PATH_INCOMPATIBLE",
          reason:`В корне проекта найден Windows-несовместимый путь ${names}. Переместите или переименуйте его, затем повторите запуск.`
        };
      }
      return {available:true,reason:null};
    } catch (_) { return {available:false,reason:"Корень подключённого проекта недоступен для чтения."}; }
  }

  async updateFoundation(payload = {}) {
    await this.foundationLaunchService.recoverWorkspace(payload.workspaceId);
    const foundation = await this.store().updateFoundation(payload.workspaceId,payload);
    return payload.compact === true ? {foundation} : {foundation,viewModel:await this.viewModel(payload.workspaceId)};
  }
  async addFoundationMaterials(payload = {}) {
    await this.foundationLaunchService.recoverWorkspace(payload.workspaceId);
    const result = await this.foundationMaterialService.add(payload.workspaceId,payload.paths || [],payload.expectedFoundationRevision);
    return {...result,viewModel:await this.viewModel(payload.workspaceId)};
  }
  async removeFoundationMaterial(payload = {}) {
    await this.foundationLaunchService.recoverWorkspace(payload.workspaceId);
    const result = await this.foundationMaterialService.remove(payload.workspaceId,payload.materialId,payload.expectedFoundationRevision);
    return {...result,viewModel:await this.viewModel(payload.workspaceId)};
  }
  foundationThumbnail(payload = {}) { return this.foundationMaterialService.thumbnail(payload.workspaceId,payload.materialId); }
  async launchFoundation(payload = {}) {
    const result = await this.foundationLaunchService.launch(payload);
    return {...result,ideaArchitect:{...(result.ideaArchitect || {}),viewModel:await this.viewModel(payload.workspaceId)}};
  }
  async stopFoundationLaunch(payload = {}) {
    const result = await this.foundationLaunchService.stop(payload);
    return {...result,viewModel:await this.viewModel(payload.workspaceId)};
  }

  async createTechnicalWorkspace(workspaceId, payload = {}) {
    this.chatService.assertIdeaArchitectQueueIdle?.();
    const forbidden = ["depth", "depthMode", "depth_mode", "sourceType", "source_type", "sourceText", "source_text"];
    if (forbidden.some(key => Object.prototype.hasOwnProperty.call(payload, key))) throw new Error("Technical Workspace is created from the whole checked idea without depth or task settings.");
    return this.transitionService.continueJourney({workspaceId,technicalWorkspaceId:payload.technicalWorkspaceId||null,expectedRevision:payload.expectedIdeaRevision ?? null});
  }
  async nativePhaseQueueAdmissionReadonly(channel,payload={}){
    if(!this.transitionService.queueAdapter)return false;
    if(['idea-architect:create-technical','idea-architect:check-stage'].includes(channel))return true;
    if(channel==='idea-architect:send')return Boolean(await pendingReadinessReadonly(this.store(),payload.workspaceId,payload.stage,payload.technicalWorkspaceId||null));
    const store=this.store(),operation=await store.readOperationReadonly(payload.workspaceId,payload.operationId,{maxBytes:4*1024*1024});
    if(!operation)return false;
    if(channel==='idea-architect:cancel-phase-operation')return ['TRANSITION_TECHNICAL','TECHNICAL_STARTUP','IDEA_READINESS','TECHNICAL_READINESS','IDEA_WORK','TECHNICAL_WORK'].includes(operation.operation_kind);
    if(channel==='idea-architect:restart-phase-operation')return Boolean(operation.queue_invocation);
    return channel==='idea-architect:continue-phase-operation'&&['TRANSITION_TECHNICAL','TECHNICAL_STARTUP','IDEA_READINESS','TECHNICAL_READINESS','IDEA_WORK','TECHNICAL_WORK'].includes(operation.operation_kind);
  }
  async continuePhaseOperation(payload={}){
    this.chatService.assertIdeaArchitectQueueIdle?.();
    const operation=await this.store().getOperation(payload.workspaceId,payload.operationId);
    if(!operation)throw new Error("Сохранённая операция не найдена.");
    if(operation.operation_kind==='FOUNDATION_START')return require('./foundation-queued-work').resume(this,payload);
    if(["IDEA_WORK","TECHNICAL_WORK"].includes(operation.operation_kind)){
      if(!operation.assistant_request||operation.assistant_request.stage!==operation.stage)throw Object.assign(Error('Native work request is missing.'),{code:'NATIVE_STOP_UNCONFIRMED'});
      return this.sendMessage({workspaceId:payload.workspaceId,stage:operation.stage,technicalWorkspaceId:operation.technical_workspace_id||null,kind:"WORK",text:operation.assistant_request.text,clientRequestId:operation.operation_id,[INTERNAL_RESUME_OPERATION_ID]:operation.operation_id});
    }
    if(operation.operation_kind==="TRANSITION_TECHNICAL")return this.transitionService.continueTechnical({workspaceId:payload.workspaceId,operationId:payload.operationId});
    if(operation.operation_kind==="TECHNICAL_STARTUP"){if(this.transitionService.queueAdapter&&operation.phase_parent)return this.transitionService.continueTechnical({workspaceId:payload.workspaceId,operationId:operation.phase_parent.operationId});return this.transitionService.startTechnicalStage({workspaceId:payload.workspaceId,technicalWorkspaceId:operation.technical_workspace_id});}
    if(["IDEA_READINESS","TECHNICAL_READINESS"].includes(operation.operation_kind))return this.sendMessage({workspaceId:payload.workspaceId,stage:operation.stage,technicalWorkspaceId:operation.technical_workspace_id||null,kind:"READINESS",text:operation.assistant_request?.text||"Продолжить проверку",[INTERNAL_RESUME_OPERATION_ID]:operation.operation_id});
    throw new Error("Продолжение этого типа операции пока недоступно.");
  }
  async cancelPhaseOperation(payload={}){
    this.chatService.assertIdeaArchitectQueueIdle?.();
    const projectPath=this.projectRoot(),store=this.store(projectPath),operation=await store.getOperation(payload.workspaceId,payload.operationId);
    if(!operation)throw new Error("Сохранённая операция не найдена.");
    if(this.transitionService.queueAdapter&&!this.transitionService.queueAdapter.isNative()){const result=await this.transitionService.queueAdapter.controlCycle(this,{workspaceId:payload.workspaceId,operationId:payload.operationId},'cancel',{projectPath,store});if(result)return{viewModel:await this.viewModel(payload.workspaceId,{projectRoot:projectPath}),nativeConfirmation:result.nativeConfirmation};}
    if(operation.operation_kind==="TRANSITION_TECHNICAL"){await this.transitionService.cancelTechnical({workspaceId:payload.workspaceId,operationId:payload.operationId});return {viewModel:await this.viewModel(payload.workspaceId)};}
    if(["IDEA_READINESS","TECHNICAL_READINESS","IDEA_WORK","TECHNICAL_WORK"].includes(operation.operation_kind)){if(operation.status==='CANCELLED')return{viewModel:await this.viewModel(payload.workspaceId,{technicalWorkspaceId:operation.technical_workspace_id||null,projectRoot:projectPath})};if(operation.status==='COMMITTED')throw Object.assign(Error('Завершённая проверка не может быть отменена.'),{code:'PHASE_ALREADY_PUBLISHED'});await this.transitionService.cleanupTransition({store,workspaceId:payload.workspaceId,operation,projectPath,status:'CANCELLED',lastError:null});return {viewModel:await this.viewModel(payload.workspaceId,{technicalWorkspaceId:operation.technical_workspace_id||null,projectRoot:projectPath})};}
    throw new Error("Отмена этого типа операции пока недоступна.");
  }
  async restartPhaseOperation(payload={}){
    this.chatService.assertIdeaArchitectQueueIdle?.();
    const operation=await this.store().getOperation(payload.workspaceId,payload.operationId);
    if(!operation)throw new Error("Сохранённая операция не найдена.");
    if(operation.queue_invocation)throw Object.assign(Error('Для сохранённой цепочки используйте продолжение; перезапуск из этой команды недоступен.'),{code:'PHASE_QUEUE_RESTART_UNAVAILABLE'});
    if(operation.operation_kind==="TRANSITION_TECHNICAL")return this.transitionService.restartTechnical({workspaceId:payload.workspaceId,operationId:payload.operationId});
    throw new Error("Повторный запуск этого типа операции недоступен.");
  }
  async createPlan(workspaceId,payload={}){
    this.chatService.assertIdeaArchitectQueueIdle?.();
    const projectRoot=this.projectRoot(),plans=this.planService.forStore(this.store(projectRoot),projectRoot);
    const profile=payload.profile===PLAN_PROFILE.DETAILED?PLAN_PROFILE.DETAILED:PLAN_PROFILE.STANDARD;
    const result=await plans.createAndRun({workspaceId,technicalWorkspaceId:payload.technicalWorkspaceId,profile});
    return {plan:await plans.view(workspaceId,result.plan_id),viewModel:await this.viewModel(workspaceId,{technicalWorkspaceId:payload.technicalWorkspaceId,projectRoot,skipRecovery:true})};
  }
  async continuePlan(workspaceId,payload={}){
    this.chatService.assertIdeaArchitectQueueIdle?.();
    if(!payload.planWorkspaceId)throw new Error("Не выбрана ветка плана для продолжения.");
    const projectRoot=this.projectRoot(),plans=this.planService.forStore(this.store(projectRoot),projectRoot);
    const result=await plans.run({workspaceId,planWorkspaceId:payload.planWorkspaceId,resume:true});
    return {plan:await plans.view(workspaceId,result.plan_id),viewModel:await this.viewModel(workspaceId,{technicalWorkspaceId:payload.technicalWorkspaceId,projectRoot,skipRecovery:true})};
  }
  async planView(workspaceId,planWorkspaceId){const root=this.projectRoot();return this.planService.forStore(this.store(root),root).view(workspaceId,planWorkspaceId);}
  async planProgress({workspaceId}={}){
    const root=this.projectRoot(),store=this.store(root),plans=this.planService.forStore(store,root),workspace=await readJson(store.paths.workspace(workspaceId).metadata,null),reader=require("./plan-reader"),result=[];
    if(!workspace)throw new Error("Проработка идеи не найдена.");
    for(const planId of workspace.plan_workspace_ids||[]){
      try{
        const metadata=await reader.readMetadata(store.paths,workspaceId,planId);
        if(!metadata){result.push(reader.diagnostic(workspaceId,planId,{code:"PLAN_METADATA_MISSING",message:"Файл ветки плана отсутствует."}));continue;}
        const key=plans.jobKey(store,workspaceId,planId),job=plans.jobs.get(key);let operation=job?.record||null;
        if(!operation){const saved=new (require("./plan-chain-job").PlanChainJob)({store,workspaceId,planId,projectPath:root,chatService:this.chatService});try{operation=await store.getOperation(workspaceId,saved.operationId);}catch(error){if(!reader.localDataError(error))throw error;operation={status:"DAMAGED",last_error:{code:"PLAN_CHECKPOINT_DAMAGED",message:error.message}};}}
        if(operation&&operation.status!=="DAMAGED"&&(operation.operation_kind!=="PLAN_CHAIN"||operation.plan_workspace_id!==planId||operation.idea_workspace_id&&operation.idea_workspace_id!==workspaceId))operation={status:"DAMAGED",last_error:{code:"PLAN_CHECKPOINT_INVALID",message:"Владелец записи продолжения не совпадает с веткой."}};
        result.push({...metadata,...(Number(metadata.schema_version)!==2?{state:PLAN_STATE.STALE,legacy_format:true}:{}),execution:operation?{status:operation.status,control_intent:operation.control_intent||null,control_reason:operation.control_reason||null,waiting_capacity:operation.waiting_for==="capacity"||Boolean(operation.waiting_capacity),running:Boolean(job?.running),model_profile:operation.model_profile||null,checkpoint:operation.checkpoint?{kind:operation.checkpoint.kind,status:operation.checkpoint.status,threadId:operation.checkpoint.threadId,turnId:operation.checkpoint.turnId}:null,last_error:operation.last_error||null}:null});
      }catch(error){if(!reader.localDataError(error))throw error;result.push(reader.diagnostic(workspaceId,planId,error));}
    }
    return {plans:result};
  }
  async planConversation({workspaceId,planWorkspaceId,role}={}){
    if(!["author","reviewer"].includes(role))throw new Error("Неизвестная роль чата плана.");
    const root=this.projectRoot(),store=this.store(root),metadata=await require("./plan-reader").readMetadata(store.paths,workspaceId,planWorkspaceId),threadId=metadata?.[`${role}_thread_id`];
    if(!threadId)return {threadId:null,messages:[],available:false,reason:"Чат этой роли ещё не создан."};
    const local=await this.chatService.ideaArchitectLocalHistory(root,[threadId]);
    try{await this.chatService.ensureConnected();const read=await this.chatService.historyService.read(threadId);return {threadId,messages:this.chatService.mergeIdeaArchitectMessages(local,read.messages||[]),available:true};}
    catch(error){return {threadId,messages:local,available:local.length>0,reason:String(error.userMessage||error.message||error),local_only:true};}
  }
  async planControl({workspaceId,planWorkspaceId,intent}={}){
    const projectRoot=this.projectRoot();return this.planService.forStore(this.store(projectRoot),projectRoot).control({workspaceId,planWorkspaceId,intent});
  }
  async resumePlanProject(projectRoot,options={}){
    return this.planService.forStore(this.store(projectRoot),projectRoot).resumeSystemJobs(options);
  }
  async planExecutionRecords(projectRoot,projectId){
    const plans=this.planService.forStore(this.store(projectRoot),projectRoot);await plans.restoreJobsForProject();return plans.recordsForProject(projectRoot,projectId);
  }
  async controlPlanOwner(projectRoot,ownerId,intent){
    const records=await this.planExecutionRecords(projectRoot,null),target=records.find(item=>item.ownerId===ownerId);
    if(!target)throw Object.assign(new Error("PLAN owner недоступен."),{code:"TARGET_MISMATCH"});
    return this.planService.forStore(this.store(projectRoot),projectRoot).control({workspaceId:target.workspaceId,planWorkspaceId:target.planWorkspaceId,intent});
  }
  async pausePlanProject(projectRoot,options={}){
    await this.planExecutionRecords(projectRoot,null);return this.planService.pauseProject(projectRoot,options);
  }

  async openOrdinaryImplementationDraft(context, onThreadCreated) {
    await this.enterOrdinaryChatMode({projectRoot:this.projectRoot(), implementationContext:context});
    await this.chatService.closeIdeaArchitectThread();
    return this.chatService.createImplementationChatDraft(context, {onThreadCreated});
  }

  async prepareOrdinaryChatContext(workspaceId,{stage=IDEA_STAGE.TECHNICAL,technicalWorkspaceId=null,planWorkspaceId=null}={},binding=null){
    const projectRoot=binding?.projectRoot||this.projectRoot(),workingRoot=binding?.workingRoot||this.projectContextService.getContext().workingRoot||projectRoot,store=this.store(projectRoot),plans=this.planService.forStore(store,projectRoot),workspace=await store.getWorkspace(workspaceId);
    let packageValue,context;
    const implementationSessionId=randomUUID();
    if(planWorkspaceId){
      const plan=await plans.view(workspaceId,planWorkspaceId);
      if(!plan)throw new Error("PlanWorkspace не найден.");
      const internalPackage=await plans.createImplementationPackage(workspaceId,planWorkspaceId);
      packageValue=await publishImplementationPackage(internalPackage,{workingRoot,publicationRoot:store.paths.root,workspaceId,technicalWorkspaceId:plan.technical_workspace_id});
      context={
        packageId:packageValue.package_id,implementationSessionId,packageRoot:packageValue.package_root,ideaWorkspaceId:workspaceId,ideaProjectRoot:projectRoot,
        technicalWorkspaceId:plan.technical_workspace_id,planWorkspaceId,planProfile:plan.profile,preplanned:true,sourceStage:profileStage(plan.profile),
        sourceRevision:packageValue.source_revision,title:`Реализация в обычном чате · ${workspace.metadata.title} · ${plan.profile==="detailed"?"подробный":"обычный"} план`,workingRoot,
        technicalRevision:packageValue.technical_revision,generation:packageValue.generation,checkId:packageValue.check_id,canonicalDocument:packageValue.canonical_document,
        canonicalHash:packageValue.canonical_hash,technicalManifestHash:packageValue.technical_manifest_hash,stepIndex:packageValue.step_index,
        documents:(packageValue.documents||[]).map(item=>({relativePath:item.relative_path,title:item.title,purpose:item.purpose,size:item.size,contentHash:item.content_hash,canonical:item.canonical}))
      };
    }else{
      if(![IDEA_STAGE.IDEA,IDEA_STAGE.TECHNICAL].includes(stage))throw new Error("Неизвестная фаза-источник обычного чата.");
      const selectedTechnicalId=stage===IDEA_STAGE.TECHNICAL?(technicalWorkspaceId||workspace.metadata.active_technical_workspace_id):null;
      if(stage===IDEA_STAGE.TECHNICAL&&!selectedTechnicalId)throw new Error("Сначала выберите техническую проработку.");
      const internalPackage=await store.createImplementationPackage(workspaceId,{stage,technicalWorkspaceId:selectedTechnicalId});
      packageValue=await publishImplementationPackage(internalPackage,{workingRoot,publicationRoot:store.paths.root,workspaceId,technicalWorkspaceId:selectedTechnicalId});
      const stageLabel=stage===IDEA_STAGE.IDEA?"проверенная идея":"проверенный технический проект";
      context={
        packageId:packageValue.package_id,implementationSessionId,packageRoot:packageValue.package_root,ideaWorkspaceId:workspaceId,ideaProjectRoot:projectRoot,
        technicalWorkspaceId:selectedTechnicalId,sourceStage:stage,sourceRevision:packageValue.source_revision,
        title:`Реализация в обычном чате · ${workspace.metadata.title} · ${stageLabel}`,workingRoot,
        technicalRevision:packageValue.technical_revision??null,generation:packageValue.generation,checkId:packageValue.check_id,
        canonicalDocument:packageValue.canonical_document,canonicalHash:packageValue.canonical_hash,
        documents:(packageValue.documents||[]).map(item=>({relativePath:item.relative_path,title:item.title,purpose:item.purpose,size:item.size,contentHash:item.content_hash,canonical:item.canonical}))
      };
    }
    return {store,context,implementationPackage:{packageId:packageValue.package_id,implementationSessionId,sourceStage:context.sourceStage,sourceRevision:packageValue.source_revision,technicalRevision:packageValue.technical_revision??null,planWorkspaceId:context.planWorkspaceId||null,documentCount:packageValue.documents.length,reused:Boolean(packageValue.publication_reused)}};
  }

  async openOrdinaryChat(workspaceId,payload={}){
    this.chatService.assertIdeaArchitectQueueIdle?.();
    const projectRoot=this.projectRoot(),workingRoot=this.projectContextService.getContext().workingRoot||projectRoot;
    await this.chatService.waitForProjectContext?.();
    const prepared=await this.prepareOrdinaryChatContext(workspaceId,payload,{projectRoot,workingRoot});
    await this.assertImplementationContextCurrent(workspaceId,prepared.context,prepared.store);
    if(prepared.context.planWorkspaceId)await this.planService.forStore(prepared.store,projectRoot).registerImplementationSession(workspaceId,prepared.context.planWorkspaceId,prepared.context.packageId,prepared.context.implementationSessionId);
    else await prepared.store.registerImplementationSession(workspaceId,{stage:prepared.context.sourceStage,technicalWorkspaceId:prepared.context.technicalWorkspaceId},prepared.context.packageId,prepared.context.implementationSessionId);
    await this.chatService.closeIdeaArchitectThread();
    await this.assertImplementationContextCurrent(workspaceId,prepared.context,prepared.store);
    const chatState=await this.chatService.createImplementationChatDraft(prepared.context,{onThreadCreated:threadId=>this.linkImplementationChat(prepared.context,threadId)});
    return {chatState,implementationPackage:prepared.implementationPackage};
  }

  setProjectImplementationHandler(handler){
    if(typeof handler!=="function")throw new Error("Project implementation handler must be a function.");
    this.startProjectImplementation=handler;
  }

  async openProjectImplementation(context,{previewOnly=false}={}){
    if(typeof this.startProjectImplementation!=="function")throw new Error("Проектный контур внедрения пока недоступен.");
    const result=await this.startProjectImplementation({...context,previewOnly});
    if(previewOnly)return result;
    if(!result?.projectId||!result?.taskId)throw new Error("Проектный контур не вернул созданную задачу внедрения.");
    await this.linkImplementationTask(context,result.taskId);
    if(!context.ideaProjectRoot||path.resolve(this.projectContextService.getContext().currentProjectDirectory||"").toLowerCase()===path.resolve(context.ideaProjectRoot).toLowerCase())await this.chatService.closeIdeaArchitectThread();
    return result;
  }

  async assertImplementationContextCurrent(workspaceId,context,store=this.store(),{allowBackground=false}={}){
    const activeRoot=this.projectContextService.getContext().workingRoot||this.projectRoot();
    if(allowBackground&&context.ideaProjectRoot){if(path.resolve(store.paths.root).toLowerCase()!==path.resolve(this.store(context.ideaProjectRoot).paths.root).toLowerCase())throw new Error("Store передачи не принадлежит исходному проекту.");}
    else if(path.resolve(activeRoot).toLowerCase()!==path.resolve(context.workingRoot).toLowerCase())throw new Error("Проект изменился после подготовки передачи. Откройте передачу заново.");
    const currentPackage=context.planWorkspaceId
      ? await this.planService.forStore(store,context.ideaProjectRoot||this.projectRoot()).createImplementationPackage(workspaceId,context.planWorkspaceId)
      : await store.createImplementationPackage(workspaceId,{stage:context.sourceStage,technicalWorkspaceId:context.technicalWorkspaceId});
    const preparedDocuments=context.documents.map(item=>[item.relativePath,item.contentHash]);
    const currentDocuments=(currentPackage.documents||[]).map(item=>[item.relative_path,item.content_hash]);
    if(currentPackage.source_stage!==context.sourceStage
        || Number(currentPackage.source_revision)!==Number(context.sourceRevision)
        || currentPackage.technical_manifest_hash!==context.technicalManifestHash
        || JSON.stringify(preparedDocuments)!==JSON.stringify(currentDocuments)
        || !await publishedPackageIsIntact(context.packageRoot,{
          package_id:context.packageId,canonical_hash:context.canonicalHash,documents:context.documents
        })){
      throw new Error("Документы передачи изменились после подготовки. Откройте передачу заново.");
    }
  }

  async openImplementationChat(workspaceId, {stage = IDEA_STAGE.TECHNICAL, technicalWorkspaceId = null, planWorkspaceId = null, previewOnly=false, preparationId=null, settingsPatch=null, discardOnly=false} = {}) {
    this.chatService.assertIdeaArchitectQueueIdle?.();
    const projectRoot=this.projectRoot(),workingRoot=this.projectContextService.getContext().workingRoot||projectRoot,store=this.store(projectRoot);
    // Do not let a late startup/project restore overwrite the implementation
    // draft immediately after the Idea Architect handoff.
    await this.chatService.waitForProjectContext?.();
    const workspace = await store.getWorkspace(workspaceId);
    if(preparationId){
      const prepared=this.preparedProjectImplementations.get(String(preparationId));
      if(!prepared||prepared.workspaceId!==workspaceId)throw new Error("Подготовленная передача устарела. Откройте её заново.");
      if(discardOnly){this.preparedProjectImplementations.delete(String(preparationId));return {discarded:true};}
      const context={...prepared.context,settingsPatch:settingsPatch&&typeof settingsPatch==="object"?settingsPatch:null};
      await this.assertImplementationContextCurrent(workspaceId,context,store,{allowBackground:true});
      if(context.planWorkspaceId)await this.planService.forStore(store,context.ideaProjectRoot||projectRoot).registerImplementationSession(workspaceId,context.planWorkspaceId,context.packageId,context.implementationSessionId);
      else await store.registerImplementationSession(workspaceId,{stage:context.sourceStage,technicalWorkspaceId:context.technicalWorkspaceId},context.packageId,context.implementationSessionId);
      const projectWorkspace=await this.openProjectImplementation(context);this.preparedProjectImplementations.delete(String(preparationId));
      return {projectWorkspace,implementationPackage:prepared.implementationPackage};
    }
    if(planWorkspaceId)return this.openPlanImplementationChat(workspace,{planWorkspaceId,previewOnly,projectRoot,workingRoot,store});
    if (![IDEA_STAGE.IDEA, IDEA_STAGE.TECHNICAL].includes(stage)) throw new Error("Неизвестная фаза-источник внедрения.");
    const selectedTechnicalId = stage === IDEA_STAGE.TECHNICAL ? (technicalWorkspaceId || workspace.metadata.active_technical_workspace_id) : null;
    if (stage === IDEA_STAGE.TECHNICAL && !selectedTechnicalId) throw new Error("Сначала выберите техническую проработку.");
    const internalPackage = await store.createImplementationPackage(workspaceId, {stage,technicalWorkspaceId:selectedTechnicalId});
    const packageValue = await publishImplementationPackage(internalPackage, {
      workingRoot,
      publicationRoot:store.paths.root,
      workspaceId,
      technicalWorkspaceId:selectedTechnicalId
    });
    const implementationSessionId = randomUUID();
    const stageLabel = stage === IDEA_STAGE.IDEA ? "проверенная идея" : "проверенный технический проект";
    const context = {
      packageId:packageValue.package_id,
      implementationSessionId,
      packageRoot:packageValue.package_root,
      ideaWorkspaceId:workspaceId,ideaProjectRoot:projectRoot,
      technicalWorkspaceId:selectedTechnicalId,
      sourceStage:stage,
      sourceRevision:packageValue.source_revision,
      title:`Реализация · ${workspace.metadata.title} · ${stageLabel}`,
      workingRoot,
      technicalRevision:packageValue.technical_revision ?? null,
      generation:packageValue.generation,
      checkId:packageValue.check_id,
      canonicalDocument:packageValue.canonical_document,
      canonicalHash:packageValue.canonical_hash,
      documents:(packageValue.documents || []).map(item => ({
        relativePath:item.relative_path,
        title:item.title,
        purpose:item.purpose,
        size:item.size,
        contentHash:item.content_hash,
        canonical:item.canonical
      }))
    };
    const implementationPackage={packageId:packageValue.package_id,implementationSessionId:context.implementationSessionId,sourceStage:stage,sourceRevision:packageValue.source_revision,technicalRevision:packageValue.technical_revision ?? null,documentCount:packageValue.documents.length,reused:false};
    if(previewOnly){const preparationId=randomUUID(),preview=await this.openProjectImplementation(context,{previewOnly:true});this.preparedProjectImplementations.set(preparationId,{workspaceId,context,implementationPackage});return {requiresConfirmation:true,preparationId,preview,implementationPackage};}
    await this.assertImplementationContextCurrent(workspaceId,context,store,{allowBackground:true});
    await store.registerImplementationSession(workspaceId,{stage,technicalWorkspaceId:selectedTechnicalId},packageValue.package_id,implementationSessionId);
    const projectWorkspace=await this.openProjectImplementation(context);
    return {projectWorkspace, implementationPackage};
  }

  async openPlanImplementationChat(workspace,{planWorkspaceId,previewOnly=false,projectRoot=this.projectRoot(),workingRoot=this.projectContextService.getContext().workingRoot||projectRoot,store=this.store(projectRoot)}={}){
    const workspaceId=workspace.metadata.workspace_id;
    const plans=this.planService.forStore(store,projectRoot),plan=await plans.view(workspaceId,planWorkspaceId);
    if(!plan)throw new Error("PlanWorkspace не найден.");
    const internalPackage=await plans.createImplementationPackage(workspaceId,planWorkspaceId);
    const packageValue=await publishImplementationPackage(internalPackage,{workingRoot,publicationRoot:store.paths.root,workspaceId,technicalWorkspaceId:plan.technical_workspace_id});
    const implementationSessionId=randomUUID();
    const context={
      packageId:packageValue.package_id,implementationSessionId,packageRoot:packageValue.package_root,ideaWorkspaceId:workspaceId,ideaProjectRoot:projectRoot,technicalWorkspaceId:plan.technical_workspace_id,
      planWorkspaceId,planProfile:plan.profile,preplanned:true,sourceStage:profileStage(plan.profile),sourceRevision:packageValue.source_revision,
      title:`Реализация · ${workspace.metadata.title} · ${plan.profile==="detailed"?"подробный":"обычный"} план`,workingRoot,
      technicalRevision:packageValue.technical_revision,generation:packageValue.generation,checkId:packageValue.check_id,canonicalDocument:packageValue.canonical_document,canonicalHash:packageValue.canonical_hash,
      technicalManifestHash:packageValue.technical_manifest_hash,stepIndex:packageValue.step_index,
      documents:(packageValue.documents||[]).map(item=>({relativePath:item.relative_path,title:item.title,purpose:item.purpose,size:item.size,contentHash:item.content_hash,canonical:item.canonical}))
    };
    const implementationPackage={packageId:packageValue.package_id,implementationSessionId,sourceStage:context.sourceStage,planWorkspaceId,documentCount:packageValue.documents.length,reused:false};
    if(previewOnly){const preparationId=randomUUID(),preview=await this.openProjectImplementation(context,{previewOnly:true});this.preparedProjectImplementations.set(preparationId,{workspaceId,context,implementationPackage});return {requiresConfirmation:true,preparationId,preview,implementationPackage};}
    await this.assertImplementationContextCurrent(workspaceId,context,store,{allowBackground:true});
    await plans.registerImplementationSession(workspaceId,planWorkspaceId,packageValue.package_id,implementationSessionId);
    const projectWorkspace=await this.openProjectImplementation(context);
    return {projectWorkspace,implementationPackage};
  }
  async linkImplementationChat(context, threadId) {
    if (!context?.ideaWorkspaceId || !context?.packageId) return null;
    if(context.planWorkspaceId)return this.planService.forStore(this.store(context.ideaProjectRoot||this.projectRoot()),context.ideaProjectRoot||this.projectRoot()).linkImplementationChat(context.ideaWorkspaceId,context.planWorkspaceId,context.packageId,context.implementationSessionId,threadId);
    const stage = context.sourceStage || IDEA_STAGE.TECHNICAL;
    if (stage === IDEA_STAGE.TECHNICAL && !context.technicalWorkspaceId) return null;
    return this.store().linkImplementationSessionChat(context.ideaWorkspaceId,{stage,technicalWorkspaceId:context.technicalWorkspaceId || null},context.packageId,context.implementationSessionId,threadId);
  }
  async linkImplementationTask(context, taskId) {
    if (!context?.ideaWorkspaceId || !context?.packageId || !context?.implementationSessionId || !taskId) return null;
    if(context.planWorkspaceId)return this.planService.forStore(this.store(context.ideaProjectRoot||this.projectRoot()),context.ideaProjectRoot||this.projectRoot()).linkImplementationTask(context.ideaWorkspaceId,context.planWorkspaceId,context.packageId,context.implementationSessionId,taskId);
    const stage = context.sourceStage || IDEA_STAGE.TECHNICAL;
    if (stage === IDEA_STAGE.TECHNICAL && !context.technicalWorkspaceId) return null;
    return this.store().linkImplementationTask(context.ideaWorkspaceId,{stage,technicalWorkspaceId:context.technicalWorkspaceId || null},context.packageId,context.implementationSessionId,taskId);
  }
  async selectTechnicalWorkspace(workspaceId, technicalWorkspaceId) { this.chatService.assertIdeaArchitectQueueIdle?.();await this.store().selectTechnicalWorkspace(workspaceId, technicalWorkspaceId); return this.viewModel(workspaceId); }
  async updateViewState(workspaceId, patch) { return this.store().updateViewState(workspaceId, patch || {}); }
  async updateSettings(workspaceId, patch, technicalWorkspaceId = null, {expectedWorkspaceSettingsRevision,expectedTechnicalSettingsRevision}={}) {
    const value=patch||{},keys=Object.keys(value),allowed=new Set(['autonomy_mode','access_mode','confirm_full_access']);
    if(keys.some(key=>!allowed.has(key)))throw Error('Настройки Idea Architect позволяют изменять только autonomy_mode и access_mode.');
    for(const revision of [expectedWorkspaceSettingsRevision,expectedTechnicalSettingsRevision])if(revision!==undefined&&(!Number.isSafeInteger(revision)||revision<0))throw Object.assign(Error('Версия параметров идеи некорректна.'),{code:'IDEA_SETTINGS_REVISION_INVALID'});
    if(Object.hasOwn(value,'access_mode')&&!['partial','fullAccess'].includes(value.access_mode))throw Error('Неизвестный режим доступа Idea Architect.');
    if(value.access_mode==='fullAccess'&&value.confirm_full_access!==true)throw Error('Полный доступ требует явного подтверждения пользователя.');
    if(technicalWorkspaceId&&Object.hasOwn(value,'autonomy_mode')&&Object.hasOwn(value,'access_mode')&&(expectedWorkspaceSettingsRevision!==undefined||expectedTechnicalSettingsRevision!==undefined))throw Object.assign(Error('Параметры рабочей и технической области сохраняются отдельными командами.'),{code:'IDEA_SETTINGS_SCOPE_MIXED'});
    const projectRoot=this.projectRoot(),store=this.store(projectRoot),workspacePatch={};
    if(Object.hasOwn(value,'access_mode'))workspacePatch.access_mode=value.access_mode;
    if(Object.hasOwn(value,'autonomy_mode')&&!technicalWorkspaceId)workspacePatch.autonomy_mode=value.autonomy_mode;
    if(Object.keys(workspacePatch).length)await store.updateMetadata(workspaceId,workspacePatch,{expectedSettingsRevision:expectedWorkspaceSettingsRevision});
    if(Object.hasOwn(value,'autonomy_mode')&&technicalWorkspaceId)await store.updateTechnicalMetadata(workspaceId,technicalWorkspaceId,{autonomy_mode:value.autonomy_mode},{expectedSettingsRevision:expectedTechnicalSettingsRevision});
    const visible=this.chatService.ideaArchitectScope;
    if(Object.hasOwn(value,'access_mode')&&visible?.workspaceId===workspaceId&&visible.projectPath&&path.resolve(visible.projectPath).toLowerCase()===path.resolve(projectRoot).toLowerCase())this.chatService.updateIdeaArchitectScopeForTarget?.({projectPath:projectRoot,workspaceId,stage:visible.stage,technicalWorkspaceId:visible.technicalWorkspaceId||null,threadId:visible.threadId||null},{accessMode:value.access_mode});
    return this.viewModel(workspaceId,{technicalWorkspaceId,projectRoot});
  }
  deletionForStore(projectPath=this.projectRoot()){
    const store=this.store(projectPath);this.deletionServices||=new Map();let owner=this.deletionServices.get(store.paths.root);
    if(!owner){owner=new (require('./workspace-deletion').IdeaWorkspaceDeletion)({store,stopOwned:request=>this.stopWorkspaceForDeletion?this.stopWorkspaceForDeletion({...request,projectPath}):Promise.resolve({stopped:false,reason:'Остановка native владельцев не подключена.'}),onDeleted:async(projectId,workspaceId)=>{this.onWorkspaceDeleted?.(projectId,workspaceId);this.chatService.emit?.('idea-workspace-deleted',{projectId,workspaceId});}});this.deletionServices.set(store.paths.root,owner);}return owner;
  }
  previewWorkspaceDeletion(workspaceId){return this.deletionForStore().preview(workspaceId);}
  deleteWorkspace(payload){return this.deletionForStore().remove(payload);}
  async archiveWorkspace(workspaceId, archived = true) { if(this.chatService.ideaArchitectScope?.workspaceId===workspaceId)this.chatService.assertIdeaArchitectQueueIdle?.();await this.store().archiveWorkspace(workspaceId, archived); return this.listWorkspaces({includeArchived: true}); }

  async readWorkspaceScreen(workspaceId, stage = null, technicalWorkspaceId = null, {signal} = {}) {
    signal?.throwIfAborted();
    const projectRoot = this.projectRoot();
    const workspace = await this.store(projectRoot).getWorkspace(workspaceId,{screen:true,signal});
    signal?.throwIfAborted();
    return this.viewModel(workspaceId,{technicalWorkspaceId,viewedStage:stage,preloadedWorkspace:workspace,skipRecovery:true,screenOnly:true,projectRoot,signal});
  }

  async openWorkspace(workspaceId) {
    await this.foundationLaunchService.recoverWorkspace(workspaceId);
    // Opening a workspace is a navigation operation. It may repair durable
    // startup bookkeeping, but the renderer resumes the model turn through
    // the normal execution IPC so navigation never waits on an AI response.
    await this.transitionService.prepareTechnicalStartupRecovery(workspaceId);
    const workspace = await this.store().getWorkspace(workspaceId);
    const requested=workspace.viewState?.expanded_stage||workspace.metadata.current_stage;
    const access=stageAvailability(workspace,workspace.metadata.active_technical_workspace_id)[requested];
    const stage=access?.available&&!access.requires_technical_workspace?requested:workspace.metadata.current_stage;
    return this.openStage(workspaceId, stage, workspace.metadata.active_technical_workspace_id, workspace);
  }

  async openStage(workspaceId, stage, technicalWorkspaceId = null, preloadedWorkspace = null, {chatOnly = false, signal} = {}) {
    signal?.throwIfAborted();
    const store = this.store();
    if (!preloadedWorkspace && !chatOnly) await this.foundationLaunchService.recoverWorkspace(workspaceId);
    let workspace = preloadedWorkspace || await store.getWorkspace(workspaceId,{screen:chatOnly,signal});
    signal?.throwIfAborted();
    if (!DISPLAY_STAGE_ORDER.includes(stage)) throw new Error(`Неизвестная стадия Idea Architect: ${stage}`);
    const selectedTechnicalId = stageScope(stage) === "technical" ? (technicalWorkspaceId || workspace.metadata.active_technical_workspace_id) : null;
    const access = stageAvailability(workspace, selectedTechnicalId)[stage];
    if (!access?.available || access.requires_technical_workspace) throw new Error(access?.reason || "Сначала создайте Technical Workspace.");
    if (stage === IDEA_STAGE.FOUNDATION) {
      if (!workspace.foundation) throw new Error("Этот legacy workspace не имеет Фазы 0.");
      if (workspace.foundation.status === "COMPLETED") {
        const ideaKey = sessionKey(IDEA_STAGE.IDEA);
        const ideaSession = workspace.sessions.stages?.[ideaKey] || {};
        await this.chatService.openIdeaArchitectThread({
          threadId:ideaSession.thread_id || null,
          title:`${workspace.metadata.title} · ${IDEA_STAGE.IDEA}`,
          foundationCompleted:true,signal,
          scope:{workspaceId,stage:IDEA_STAGE.IDEA,technicalWorkspaceId:null,sessionKey:ideaKey,accessMode:workspace.metadata.access_mode || "partial"}
        });
      } else {
        await this.chatService.openIdeaArchitectFoundationScope({signal,title:`${workspace.metadata.title} · Основание`,scope:{workspaceId,accessMode:workspace.metadata.access_mode || "partial"}});
      }
      if(chatOnly)return {opened:true};
      await store.markWorkspaceOpened(workspaceId, workspace);
      return this.viewModel(workspaceId, {viewedStage:stage,preloadedWorkspace:workspace, skipRecovery:true});
    }
    if (workspace.foundation && workspace.foundation.status !== "COMPLETED") throw new Error("Сначала запустите разработку из основания идеи.");
    const key = sessionKey(stage, selectedTechnicalId);
    const session = workspace.sessions.stages?.[key] || {};
    await this.chatService.openIdeaArchitectThread({
      threadId: session.thread_id || null,
      title: `${workspace.metadata.title} · ${stage}`,
      foundationCompleted:workspace.foundation?.status==="COMPLETED"&&stage===IDEA_STAGE.IDEA,
      previousThreadIds:session.previous_thread_ids||[],signal,
      scope: {workspaceId, stage, technicalWorkspaceId: selectedTechnicalId, sessionKey: key, accessMode: workspace.metadata.access_mode || "partial",previousThreadIds:session.previous_thread_ids||[]}
    });
    if(chatOnly)return {opened:true};
    const technicalChanged = Boolean(selectedTechnicalId) && workspace.metadata.active_technical_workspace_id !== selectedTechnicalId;
    if (technicalChanged) {
      const metadata = await store.updateMetadata(workspaceId, {active_technical_workspace_id: selectedTechnicalId});
      workspace = {...workspace, metadata};
    }
    await store.markWorkspaceOpened(workspaceId, workspace);
    return this.viewModel(workspaceId, {technicalWorkspaceId:selectedTechnicalId,viewedStage:stage, preloadedWorkspace:workspace, skipRecovery:true});
  }

  async closeWorkbench(target={}) { return this.chatService.closeIdeaArchitectThread(target); }

  async compactStageContext({workspaceId, stage = null, technicalWorkspaceId = null} = {}) {
    if (process.env.VSC_UI_AUTOMATION !== "1") throw new Error("Idea Architect context compaction is available only to the automated verification harness.");
    if (typeof this.chatService.compactIdeaArchitectThread !== "function") throw new Error("Idea Architect context compaction is unavailable.");
    const store = this.store();
    const workspace = await store.getWorkspace(workspaceId);
    const activeStage = stage || workspace.metadata.current_stage;
    const selectedTechnicalId = stageScope(activeStage) === "technical" ? (technicalWorkspaceId || workspace.metadata.active_technical_workspace_id) : null;
    const key = sessionKey(activeStage, selectedTechnicalId);
    const session = workspace.sessions.stages?.[key] || {};
    if (!session.thread_id) throw new Error("The current Idea Architect stage has no chat thread to compact.");
    await this.chatService.compactIdeaArchitectThread(session.thread_id);
    await store.updateStageSession(workspaceId, key, {
      last_context_compaction_turn_id: session.last_turn_id || null,
      last_context_compaction_at: new Date().toISOString(),
      last_context_compaction_reason: "automation_verification",
      context_recovery_required: true
    });
    return {workspaceId, stage: activeStage, technicalWorkspaceId: selectedTechnicalId, threadId: session.thread_id};
  }

  localActivityChanged(frame){try{this.chatService?.emit?.('idea-stage-activity-changed',{projectId:frame.projectId,ownerType:'idea-architect',ownerId:frame.ownerId});}catch{}}
  executionActivityReadonly(){
    const frames=[...(this.localStageCallbacks||[])];if(frames.length>1000)throw Object.assign(Error('Native Idea stage activity exceeds its bound.'),{code:'CENTER_READ_LIMIT'});
    const active=frames.filter(frame=>frame.active&&frame.modelWaits===0);if(active.some(frame=>typeof frame.projectId!=='string'||!frame.projectId||typeof frame.ownerId!=='string'||!frame.ownerId||frame.projectId!==frame.store.projectId||frame.storeRoot!==frame.store.paths.root))throw Object.assign(Error('Native Idea stage binding changed.'),{code:'CENTER_LOCAL_ACTIVITY_UNAVAILABLE'});
    return [...active.map(frame=>({projectId:frame.projectId,ownerType:'idea-architect',ownerId:frame.ownerId,status:'running'})),...(this.foundationLaunchService?.executionActivityReadonly()||[])];
  }
  async observeStageModel(frame,operation){
    frame.modelWaits++;this.localActivityChanged(frame);try{return await operation();}finally{frame.modelWaits--;this.localActivityChanged(frame);}
  }
  async sendMessage(payload={}){
    const projectRoot=this.projectRoot(),store=this.store(projectRoot),frame={projectRoot,store,projectId:store.projectId,storeRoot:store.paths.root,ownerId:payload.workspaceId,active:true,modelWaits:0};
    this.localStageCallbacks ||= new Set();this.localStageCallbacks.add(frame);this.localActivityChanged(frame);
    try{await require("./deletion-fence").assertAccepting(store.paths.workspace(payload.workspaceId).root);return await this.sendMessageNative(payload,frame);}finally{frame.active=false;this.localStageCallbacks.delete(frame);this.localActivityChanged(frame);}
  }
  async preparePhaseStage(workspaceId,stage,technicalWorkspaceId,binding=null){
    const projectPath=this.projectRoot(),store=this.store(projectPath),workspace=await store.getWorkspace(workspaceId),session=workspace.sessions.stages?.[sessionKey(stage,technicalWorkspaceId)]||{};
    const access=stageAvailability(workspace,technicalWorkspaceId)[stage];if(!access?.available||access.requires_technical_workspace)throw new Error(access?.reason||'Рабочая стадия недоступна.');
    if(typeof this.chatService.prepareIdeaArchitectPhaseScope!=='function')throw new Error('Native phase conversation scope is unavailable.');
    return this.chatService.prepareIdeaArchitectPhaseScope({projectPath,workspaceId,stage,technicalWorkspaceId,threadId:session.thread_id||null,title:`${workspace.metadata.title} · ${stage}`,accessMode:workspace.metadata.access_mode||'partial',contextRecoveryRequired:session.context_recovery_required===true,expectedVisibleScopeId:binding?.projectPath===projectPath&&binding.workspaceId===workspaceId?binding.scopeSessionId:null});
  }
  async sendMessageNative(payload = {},activity) {
    const {workspaceId, text, replyTo = null, stage = null, technicalWorkspaceId = null, kind = "WORK", expectedRevision = null, hiddenUserMessage = false,attachmentOwner = null,messageId = null,clientRequestId = null} = payload;
    const operationContext = payload[INTERNAL_OPERATION_CONTEXT] || "";
    let resumeOperationId=payload[INTERNAL_RESUME_OPERATION_ID]||null;
    const trace = checkpoint => { if (process.env.VSC_IA_DIAGNOSTICS === "1") console.log(`[IdeaArchitect] ${checkpoint}`); };
    const projectRoot = activity.projectRoot;
    const store = activity.store;
    const workspace = await store.getWorkspace(workspaceId);
    if (workspace.foundation && workspace.foundation.status !== "COMPLETED") throw new Error("Чат заблокирован до запуска разработки из основания идеи.");
    const instructionSet=require('./stage-instruction-parts').selection(workspace.metadata);
    const stageText=require('./stage-instruction-parts').renderParts(instructionSet);
    const activeStage = stage || workspace.metadata.current_stage;
    const scope = stageScope(activeStage);
    const selectedTechnicalId = scope === "technical" ? (technicalWorkspaceId || workspace.metadata.active_technical_workspace_id) : null;
    const technical = selectedTechnicalId ? workspace.technicalWorkspaces.find(item => item.technical_workspace_id === selectedTechnicalId) : null;
    const access=stageAvailability(workspace,selectedTechnicalId)[activeStage];
    if(!access?.available||access.requires_technical_workspace)throw new Error(access?.reason||"Выбранная стадия недоступна.");
    const key = sessionKey(activeStage, selectedTechnicalId);
    const session = workspace.sessions.stages?.[key] || {};
    let effectiveKind = kind;
    if (kind === "WORK" && !resumeOperationId) {
      // A chat continuation belongs to the paused check until that check has
      // a committed outcome or is explicitly cancelled.
      const pendingCheck = await pendingReadinessForStage(store, workspaceId, activeStage, selectedTechnicalId);
      if (pendingCheck) {
        if (pendingCheck.status !== "PAUSED") throw new Error("Проверка этой стадии ещё выполняется. Дождитесь её завершения.");
        effectiveKind = "READINESS";
        resumeOperationId = pendingCheck.operation_id;
      }
    }
    const readiness = effectiveKind === "READINESS";
    const control = readiness;
    let phaseOperation=resumeOperationId?await store.getOperation(workspaceId,resumeOperationId):null;
    if(phaseOperation?.thread_id&&session.thread_id&&phaseOperation.thread_id!==session.thread_id)throw Object.assign(Error('Native phase conversation changed after its checkpoint.'),{code:'NATIVE_STOP_UNCONFIRMED'});
    const startupOperation=phaseOperation?.operation_kind==="TECHNICAL_STARTUP";
    const retainStartupResult=startupOperation&&Boolean(phaseOperation.assistant_stage_settings);
    const queuedWork=phaseOperation&&["IDEA_WORK","TECHNICAL_WORK"].includes(phaseOperation.operation_kind);
    const queuedAssistant=queuedWork||Boolean(readiness&&phaseOperation?.assistant_creation&&phaseOperation.assistant_request);
    const currentStageRevision=activeStage===IDEA_STAGE.TECHNICAL?Number(technical?.workspace_revision):Number(workspace.metadata.idea_revision);
    if(phaseOperation&&Number(phaseOperation.source_revision)!==currentStageRevision){
      // A linked startup still belongs to the full parent. Do not invalidate
      // that binding or destroy its transaction before whole-cycle stop proof.
      if(phaseOperation.queue_invocation||phaseOperation.phase_parent)throw Object.assign(Error('Ревизия сохранённой native цепочки изменилась; публикация заблокирована.'),{code:'STAGE_REVISION_CHANGED',nativeEffectUnknown:true});
      await this.transitionService.cleanupTransition({store,workspaceId,operation:phaseOperation,projectPath:projectRoot,status:'STALE',lastError:{code:'STAGE_REVISION_CHANGED',message:'Стадия изменилась после начала проверки; запустите новую проверку.'}});
      throw new Error("Стадия изменилась после начала проверки. Запустите проверку заново.");
    }
    const transaction=phaseOperation?await store.getTransaction(workspaceId,phaseOperation.transaction_id):await store.prepareTransaction(workspaceId, activeStage, {technicalWorkspaceId: selectedTechnicalId, kind: effectiveKind, expectedRevision});
    if(!transaction)throw new Error("Сохранённая транзакция проверки не найдена.");
    if(phaseOperation&&(phaseOperation.stage!==activeStage||(!startupOperation&&phaseOperation.operation_kind!==`${activeStage}_${queuedWork?'WORK':'READINESS'}`)||!["PREPARING","RUNNING","PAUSED","COMMITTING"].includes(phaseOperation.status)))throw new Error("Сохранённая операция не соответствует текущей стадии.");
    if(readiness&&!phaseOperation){
      phaseOperation=await store.recordOperation(workspaceId,{operation_id:`op-${randomUUID()}`,operation_kind:`${activeStage}_READINESS`,stage:activeStage,technical_workspace_id:selectedTechnicalId,source_revision:transaction.base_revision,transaction_id:transaction.transaction_id,thread_id:session.thread_id||null,status:'PREPARING',native_dispatch_prepared:false,current_step:'READINESS',started_at:new Date().toISOString()});
      await store.updateStageSession(workspaceId,key,{readiness_operation_id:phaseOperation.operation_id});
    }
    const phaseQueue=this.transitionService.queueAdapter;
    if((readiness||queuedWork)&&phaseOperation&&phaseQueue&&!phaseQueue.isNative())return this.observeStageModel(activity,()=>phaseQueue.run(this,{store,projectPath:projectRoot,workspaceId,operationId:phaseOperation.operation_id,resume:Boolean(phaseOperation.queue_invocation)},()=>this.sendMessageNative({...payload,stage:activeStage,technicalWorkspaceId:selectedTechnicalId,[INTERNAL_RESUME_OPERATION_ID]:phaseOperation.operation_id},activity)));
    if(phaseOperation)phaseOperation=await patchPhaseOperation(store,workspaceId,phaseOperation,{status:'RUNNING',current_step:phaseOperation.readiness_result||phaseOperation.work_result?'PUBLISH':startupOperation?'START_CHAT':queuedWork?'WORK':'READINESS',last_error:null});
    if(phaseOperation){activity.ownerId=phaseOperation.operation_id;this.localActivityChanged(activity);}
    const accessMode = workspace.metadata.access_mode || "partial";
    const fullAccess = accessMode === "fullAccess";
    const documents=definition(activeStage).documents.join(", ");
    const staticContext = [
      stageText('allowedDocuments',{documents}),
      stageText('stageBoundary'),
      activeStage===IDEA_STAGE.IDEA?stageText('canonicalIdea'):activeStage===IDEA_STAGE.TECHNICAL?stageText('canonicalTech'):"",
      activeStage===IDEA_STAGE.TECHNICAL?stageText('liveTech'):"",
      stageText('knownDocuments'),
      stageText('transactionGit'),
      stageText('attachments'),
      workspace.metadata.based_on?stageText('groupBasis',{path:store.paths.workspace(workspaceId).source}):"",
      selectedTechnicalId?stageText('technicalWorkspace',{path:store.paths.technical(workspaceId,selectedTechnicalId).metadata}):"",
      stageText('visiblePaths')
    ].filter(Boolean).join("\n");
    const activeAutonomyMode = technical?.autonomy_mode || workspace.metadata.autonomy_mode;
    if(startupOperation&&phaseOperation.assistant_stage_settings){
      const pinned=phaseOperation.assistant_stage_settings;
      if(pinned.autonomyMode!==activeAutonomyMode||pinned.accessMode!==accessMode)throw Object.assign(Error('Настройки принятого первого технического ответа изменились.'),{code:'STALE_REVISION'});
    }
    const developerInstructions = await this.promptLibrary.assemble({
      stage: activeStage,
      autonomyMode: activeAutonomyMode,
      context: staticContext,
      instructionSet
    });
    if(queuedAssistant){
      const request=phaseOperation.assistant_request;
      if(!request||require('./atomic-store').sha256(JSON.stringify(request))!==phaseOperation.assistant_request_hash||request.text!==text||request.stage!==activeStage||request.accessMode!==accessMode||request.autonomyMode!==activeAutonomyMode||request.promptHash!==require('./atomic-store').sha256(await this.promptLibrary.staticInstructions({stage:activeStage,autonomyMode:activeAutonomyMode,instructionSet})))throw Object.assign(Error('Настройки сохранённого обсуждения изменились; повторная отправка заблокирована.'),{code:'STALE_REVISION'});
      if(readiness&&request.readinessPromptHash!==require('./atomic-store').sha256(await this.promptLibrary.turnContext({readiness:true,event:activeStage+'_READINESS',context:'',instructionSet})))throw Object.assign(Error('Инструкция проверки изменилась после подготовки; отправка заблокирована.'),{code:'STALE_REVISION'});
    }
    const accessContext=stageText(fullAccess?'fullAccess':'partialAccess');
    const continuationReminder = !control && [IDEA_STAGE.IDEA, IDEA_STAGE.TECHNICAL].includes(activeStage)
      ? stageText('continueMode')
      : "";
    const visibleScope=this.chatService.ideaArchitectScope,visibleScopeMatches=visibleScope?.projectPath&&path.resolve(visibleScope.projectPath).toLowerCase()===path.resolve(projectRoot).toLowerCase()&&visibleScope.workspaceId===workspaceId&&visibleScope.stage===activeStage&&(visibleScope.technicalWorkspaceId||null)===selectedTechnicalId;
    const recoveryReminder = session.context_recovery_required === true || visibleScopeMatches&&visibleScope.contextRecoveryRequired === true
      ? stageText('recoverMode',{documents})
      : "";
    const event = readiness && activeStage === IDEA_STAGE.IDEA ? "IDEA_READINESS"
      : readiness && activeStage === IDEA_STAGE.TECHNICAL ? "TECHNICAL_READINESS"
      : null;
    const turnContext = await this.promptLibrary.turnContext({readiness, event, instructionSet,context: [accessContext, recoveryReminder, String(operationContext || "").trim(), continuationReminder].filter(Boolean).join("\n")});
    const controlText = readiness
      ? kind === "WORK" && resumeOperationId
        ? stageText('resumeCheck',{text:String(text||stageText('continueWord')).trim()})
        : activeStage === IDEA_STAGE.TECHNICAL
        ? stageText('checkTech')
        : stageText('checkIdea')
      : String(text||stageText('continueWork'));
    let state = null;
    let journal = null;
    try {
      if(queuedWork)await require('./work-result').assertWorkRetrySafe({store,workspaceId,operation:phaseOperation,projectPath:projectRoot,chatService:this.chatService});
      if(readiness&&phaseQueue&&phaseOperation?.native_execution_checkpoint&&!phaseOperation.readiness_result)await require('./readiness-result').assertReadinessRetrySafe({store,workspaceId,operation:phaseOperation,projectPath:projectRoot,chatService:this.chatService});
      const send=signal=>this.chatService.sendIdeaArchitectMessage({signal,userRulesLocale:instructionSet?.locale,
        ...(queuedAssistant?{selectedProfile:phaseOperation.assistant_request.selectedProfile}:startupOperation&&phaseOperation.model_profile?{selectedProfile:phaseOperation.model_profile}:{}),
        ...(phaseOperation&&!attachmentOwner?{preparedAttachments:[]}:{}),
        ...(phaseOperation&&typeof this.chatService.prepareIdeaArchitectPhaseScope==='function'?{nativePhaseScope:this.chatService.prepareIdeaArchitectPhaseScope({projectPath:projectRoot,workspaceId,stage:activeStage,technicalWorkspaceId:selectedTechnicalId,threadId:phaseOperation.thread_id||session.thread_id||null,title:`${workspace.metadata.title} · ${activeStage}`,accessMode,contextRecoveryRequired:session.context_recovery_required===true})}:{}),
        ...(phaseOperation?require('./phase-turn-proof').phaseTurnBinding({store,workspaceId,operation:phaseOperation,conversation:true,projectPath:projectRoot}):{}),
        projectPath:projectRoot,workspaceId,technicalWorkspaceId:selectedTechnicalId,
        operationId:phaseOperation?.operation_id||null,
        observeModelWait:operation=>this.observeStageModel(activity,operation),
        text: controlText,
        workJournalOwner:{projectId:this.workflowStore.paths(projectRoot).projectId,ownerType:"idea-architect",ownerId:workspaceId,role:"idea-architect",stage:activeStage},
        displayText: String(text || (readiness ? "Проверить готовность стадии" : controlText)),
        hideUserMessage:hiddenUserMessage,
        replyTo,
        title: `${workspace.metadata.title} · ${activeStage}`,
        stage: activeStage,
        accessMode,
        transactionRoot: transaction.worktree,
        instructionRoot: this.promptLibrary.root,
        developerInstructions,
        turnContext,
        attachmentDirectory: store.paths.workspace(workspaceId).materials,
        onAttachmentsPersisted: async records => {
          const manifest = await store.recordMaterials(workspaceId, records, {stage: activeStage});
          await store.materializeTransactionMaterials(workspaceId, transaction.worktree);
          return manifest.materials || [];
        },
        getMaterials: async () => (await store.getWorkspace(workspaceId)).materialsManifest.materials || [],
        readMaterial: args => store.readMaterial(workspaceId, args, {projectRoot}),
        openArchive: args => store.openArchiveMaterial(workspaceId, {...args,transactionRoot:transaction.worktree}),
        appliedInstructionHash: session.instruction_hash || null,
        outputSchema: control ? controlOutputSchema(effectiveKind, activeStage) : null,
        onThreadCreated: async threadId => {await store.updateStageSession(workspaceId, key, {thread_id: threadId, stage: activeStage, technical_workspace_id: selectedTechnicalId, status: startupOperation?"STARTING":"ACTIVE",context_recovery_required:session.context_recovery_required===true});if(phaseOperation)phaseOperation=await patchPhaseOperation(store,workspaceId,phaseOperation,{thread_id:threadId});},
        onStarted:async({threadId,turnId})=>{if(phaseOperation){phaseOperation=(await (this.phaseTurnAdapter?.recordExecutionStarted?this.phaseTurnAdapter.recordExecutionStarted({store,workspaceId,operationId:phaseOperation.operation_id},{threadId,turnId}):store.recordExecutionStarted(workspaceId,phaseOperation.operation_id,{threadId,turnId}))).operation;this.localActivityChanged(activity);}},
        ...(readiness&&phaseOperation?{onNativeResult:async turn=>{const result=parseControlResult(turn.response);if(!result)throw Error('Модель не вернула проверяемый структурированный итог стадии.');phaseOperation=await require('./readiness-result').saveReadinessResult({store,workspaceId,operation:phaseOperation,state:{ideaArchitectTurn:turn},result});}}:{}),
        ...(queuedWork||retainStartupResult?{onNativeResult:async turn=>{phaseOperation=await require('./work-result').saveWorkResult({store,workspaceId,operation:phaseOperation,turn});}}:{}),
        onInstructionApplied: ({hash}) => store.updateStageSession(workspaceId, key, {instruction_hash: hash}),
        attachmentOwner,
        messageId
      });
      if(readiness&&phaseOperation?.readiness_result)state=await require('./readiness-result').readCompletedReadinessResult({store,workspaceId,operation:phaseOperation,projectPath:projectRoot,chatService:this.chatService,parseResult:parseControlResult});
      if((queuedWork||retainStartupResult)&&phaseOperation.work_result)state=await require('./work-result').readCompletedWorkResult({store,workspaceId,operation:phaseOperation,projectPath:projectRoot,chatService:this.chatService});
      if(!state)state=phaseOperation&&this.phaseTurnAdapter?await this.phaseTurnAdapter({store,workspaceId,operationId:phaseOperation.operation_id,conversation:true},send):await send(null);
      trace("chat-completed");
      if (state.phase === "error") {
        // Preserve the model/turn error even when Windows still has the
        // temporary worktree open and cleanup reports EBUSY.
        if(phaseOperation)await patchPhaseOperation(store,workspaceId,phaseOperation,{status:"PAUSED",last_error:{code:state.error?.code||(startupOperation?"TECHNICAL_STARTUP_INTERRUPTED":"READINESS_INTERRUPTED"),message:state.error?.userMessage||state.error?.message||(startupOperation?"Запуск технического диалога прерван.":"Проверка прервана.")}});
        else await store.abortTransaction(workspaceId, transaction.transaction_id).catch(error => {trace("transaction-cleanup-failed", {error: String(error?.message || error), code: error?.code || null});});
        return {...publicPhaseReply(state), ideaArchitect: {workspaceId, stage: activeStage, committed: false,operation:phaseOperation?{operationId:phaseOperation.operation_id,status:"PAUSED"}:null}};
      }
      if((queuedWork||retainStartupResult)&&!phaseOperation.work_result)phaseOperation=await require('./work-result').saveWorkResult({store,workspaceId,operation:phaseOperation,turn:state.ideaArchitectTurn});
      const result = control ? parseControlResult(state.ideaArchitectTurn?.response) : null;
      if (control && !result) throw new Error("Модель не вернула проверяемый структурированный итог стадии.");
      if(readiness&&phaseOperation?.native_execution_checkpoint&&!phaseOperation.readiness_result)phaseOperation=await require('./readiness-result').saveReadinessResult({store,workspaceId,operation:phaseOperation,state,result});
      if(phaseOperation)await this.phaseTurnAdapter?.boundary?.({store,workspaceId,operationId:phaseOperation.operation_id});
      journal = await store.commitTransaction(workspaceId, transaction.transaction_id, {outcome: result?.outcome || null,clientRequestId});
      if(journal.changed_documents?.length){
        try{this.chatService.emit("work-journal-event",{
          projectId:this.workflowStore.paths(projectRoot).projectId,ownerType:"idea-architect",ownerId:workspaceId,
          sourceId:`transaction:${journal.transaction_id}`,type:"file",stage:activeStage,
          at:journal.committed_at,text:`Принято изменений документов: ${journal.changed_documents.length}.`,
          files:journal.changed_documents.map(item=>({path:item.relative_path,change:item.kind==="created"?"added":"modified",expectedDigest:item.sha256}))
        });}catch(_){}
      }
      if(phaseOperation)phaseOperation=await patchPhaseOperation(store,workspaceId,phaseOperation,{status:"COMMITTED",completed_at:new Date().toISOString(),current_step:null,last_error:null,committed_revision:journal.revision,outcome:result?.outcome||null,last_turn_id:state.ideaArchitectTurn?.turnId||null,model_id:state.ideaArchitectTurn?.modelId||null,usage:state.ideaArchitectTurn?.usage||null});
      trace("transaction-committed");
      const auxiliaryOnlyChange = journal.changed_documents.length > 0 && !journal.semantic_revision_changed;
      const nativeContextCompacted = state.ideaArchitectTurn?.contextCompacted === true;
      await store.updateStageSession(workspaceId, key, {
        thread_id: state.ideaArchitectTurn?.threadId || session.thread_id || null,
        stage: activeStage,
        technical_workspace_id: selectedTechnicalId,
        status: "ACTIVE",
        last_turn_id: state.ideaArchitectTurn?.turnId || null,
        last_outcome: auxiliaryOnlyChange && !control ? session.last_outcome || null : result?.outcome || null,
        last_message: auxiliaryOnlyChange && !control ? session.last_message || null : result?.message || null,
        last_revision: auxiliaryOnlyChange && !control ? session.last_revision ?? journal.revision : journal.revision,
        last_usage: state.ideaArchitectTurn?.usage || null,
        model_id: state.ideaArchitectTurn?.modelId || null,
        last_reasoning_effort: state.ideaArchitectTurn?.reasoningEffort || null,
        context_recovery_required: nativeContextCompacted,
        ...(nativeContextCompacted ? {
          last_context_compaction_turn_id: state.ideaArchitectTurn?.turnId || null,
          last_context_compaction_at: new Date().toISOString(),
          last_context_compaction_reason: "codex_native"
        } : {})
      });
      trace("session-updated");
      const milestones = {...(workspace.metadata.milestones || {})};
      if (activeStage === IDEA_STAGE.IDEA && journal.semantic_revision_changed) {
        milestones.idea_developed_at = journal.committed_at;
      }
      if (activeStage === IDEA_STAGE.IDEA && result?.outcome === "READY_TO_TRANSITION") milestones.idea_checked_at = journal.committed_at;
      if (activeStage === IDEA_STAGE.TECHNICAL && result?.outcome === "READY_TO_TRANSITION") milestones.technically_finalized_at = journal.committed_at;
      if (Object.keys(milestones).length) await store.updateMetadata(workspaceId, {milestones});
      trace("milestones-updated");
      const viewModel = await this.viewModel(workspaceId, {technicalWorkspaceId: selectedTechnicalId});
      trace("view-model-ready");
      this.chatService.updateIdeaArchitectScopeForTarget?.({projectPath:projectRoot,workspaceId,stage:activeStage,technicalWorkspaceId:selectedTechnicalId,threadId:state.ideaArchitectTurn?.threadId||session.thread_id||null},{contextRecoveryRequired:nativeContextCompacted,lastCommittedAt:journal.committed_at || new Date().toISOString(),lastCommittedStage:activeStage,lastCommittedRevision:journal.revision,commitNonce:randomUUID()});
      return {...publicPhaseReply(state), ideaArchitect: {workspaceId, stage: activeStage, technicalWorkspaceId: selectedTechnicalId, committed: true, journal, result, viewModel}};
    } catch (error) {
      if (journal) {
        // The model turn and documents are already durable. A failure while
        // refreshing secondary state must not turn this accepted message into
        // a retryable send failure (and potentially dispatch the turn twice).
        try { this.chatService.logEvent?.({level:"warn",category:"idea-architect",action:"post-commit-refresh-failed",message:"Ход проработки сохранён, но обновление представления не завершилось.",projectRoot,data:{workspaceId,stage:activeStage,turnId:state?.ideaArchitectTurn?.turnId||null,transactionId:journal.transaction_id,technicalMessage:String(error?.message||error)}}); } catch (_) {}
        return {...publicPhaseReply(state),ideaArchitect:{workspaceId,stage:activeStage,technicalWorkspaceId:selectedTechnicalId,committed:true,journal,viewModel:null,refreshWarning:"Ответ и документы сохранены. Обновите представление проработки, если изменения пока не видны."}};
      }
      if(phaseOperation)await patchPhaseOperation(store,workspaceId,phaseOperation,{status:"PAUSED",last_error:{code:error?.code||(startupOperation?"TECHNICAL_STARTUP_INTERRUPTED":"READINESS_INTERRUPTED"),message:String(error?.message||error)}}).catch(()=>{});
      else await store.abortTransaction(workspaceId, transaction.transaction_id).catch(() => {});
      throw error;
    }
  }

  async messageStatus(payload={}) {
    const workspaceId=String(payload.workspaceId||"").trim(),clientRequestId=String(payload.clientRequestId||"").trim().slice(0,160);
    if(!workspaceId||!clientRequestId)return{committed:false,workspaceId:workspaceId||null,clientRequestId:clientRequestId||null};
    const journal=await this.store().committedMessage(workspaceId,clientRequestId);
    return journal?{committed:true,workspaceId,clientRequestId,transactionId:journal.transaction_id,stage:journal.stage,revision:journal.revision,committedAt:journal.committed_at}:{committed:false,workspaceId,clientRequestId};
  }

  async submitMessage(payload = {}) {
    if(payload.kind&&payload.kind!=="WORK")throw new Error("Пользовательская отправка Idea Architect поддерживает только рабочие сообщения текущей фазы.");
    if(payload.clientRequestId){const receipt=await this.messageStatus(payload);if(receipt.committed)return{phase:"ready",ideaArchitect:{...receipt,replayed:true,viewModel:null}};}
    return this.chatService.submitIdeaArchitectMessage({...payload,kind:"WORK"});
  }

  async checkStage(payload) { this.chatService.assertIdeaArchitectQueueIdle?.();const pending=await pendingReadinessForStage(this.store(),payload.workspaceId,payload.stage,payload.technicalWorkspaceId||null);return pending?this.continuePhaseOperation({workspaceId:payload.workspaceId,operationId:pending.operation_id}):this.sendMessage({...payload, kind: "READINESS", text: payload?.text || "Проверить готовность стадии"}); }
  async stopPhaseOperation(payload={}) {
    const workspaceId=String(payload.workspaceId||"").trim(),operationId=String(payload.operationId||"").trim();
    if(!workspaceId||!operationId)throw new Error("Для остановки требуется точная операция проработки идеи.");
    const projectPath=this.projectRoot(),store=this.store(projectPath),operation=await store.readOperationReadonly(workspaceId,operationId);
    if(!operation)throw new Error("Сохранённая операция не найдена.");
    if(this.transitionService.queueAdapter){const queued=await this.transitionService.queueAdapter.controlCycle(this,{workspaceId,operationId},'pause',{projectPath,store});if(queued)return queued;}
    const target={workspaceId,operationId,projectPath};
    // The durable operation is recorded before Codex finishes creating and
    // registering its in-memory stream. A stop click in that short interval
    // must wait for the exact operation to become interruptible instead of
    // being acknowledged as a no-op while the transition keeps running.
    for(let attempt=0;attempt<40;attempt+=1){
      const hidden=await this.chatService.stopIdeaArchitectOperation(target);
      if(hidden.stopped)return hidden;
      if(!["PREPARING","RUNNING","COMMITTING"].includes(operation.status))break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    const checkpoint=operation.native_execution_checkpoint?.reference;
    return this.chatService.stopIdeaArchitectTurn({...target,threadId:checkpoint?.threadId||operation.thread_id||null,turnId:checkpoint?.turnId||null});
  }
}

module.exports = {IdeaArchitectService, CONTROL_OUTPUT_SCHEMA, controlOutputSchema, parseControlResult, publicPhaseReply, captureSubject, sessionKey, stageAvailability, publishImplementationPackage};
