"use strict";

const crypto = require("crypto");
const {
  validateProjectDocument,
  serializeProjectDocument
} = require("./strict-json-documents");
const {
  validateProjectTaskRecord,
  validateProjectRunState,
  validateRunEvent,
  validateRunPolicySnapshot
} = require("./authoritative-records");
const {runSettingsSnapshot,validateRunPolicyOverride}=require("./unified-project-settings");
const {validateAcceptedInputSet}=require("./project-accepted-input-set");
const {reduceProjectCommand} = require("./project-lifecycle-reducer");
const {validateExecutionParent, sameExecutionParent} = require("./execution-parent");

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u;
const SNAPSHOT_KIND = "TASK_SNAPSHOT";
const TRANSFER_METADATA_VERSION = "ProjectTaskTransfer.v4";
const LINKED_TRANSFER_METADATA_VERSION = "ProjectTaskTransfer.v5";
const PREVIOUS_TRANSFER_METADATA_VERSION = "ProjectTaskTransfer.v3";
const INTERMEDIATE_TRANSFER_METADATA_VERSION = "ProjectTaskTransfer.v2";
const LEGACY_TRANSFER_METADATA_VERSION = "ProjectTaskTransfer.v1";
const THINKER_GRANT_REF = "project-grants/thinker-documents.v1";
const projectTransferLocks = new Map();

function withProjectTransferLock(projectId, operation) {
  const prior=projectTransferLocks.get(projectId)||Promise.resolve();
  const next=prior.catch(()=>{}).then(operation);
  const tracked=next.finally(()=>{if(projectTransferLocks.get(projectId)===tracked)projectTransferLocks.delete(projectId);});
  projectTransferLocks.set(projectId,tracked);
  return tracked;
}

function transferError(message, code = "PROJECT_TRANSFER_INVALID") {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function exactObject(value, required, optional, label) {
  if (!isObject(value)) throw transferError(`${label} must be an object.`);
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw transferError(`${label} contains unknown field ${key}.`);
  for (const key of required) if (!Object.prototype.hasOwnProperty.call(value, key)) throw transferError(`${label}.${key} is required.`);
}

function safeId(value, label) {
  const normalized = String(value || "").trim();
  if (!SAFE_ID.test(normalized)) throw transferError(`${label} is invalid.`);
  return normalized;
}

function safeRevision(value, label, {positive = false} = {}) {
  const minimum = positive ? 1 : 0;
  if (!Number.isSafeInteger(value) || value < minimum) throw transferError(`${label} must be an integer >= ${minimum}.`);
  return value;
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]));
}

function sha256(value) {
  return `sha256:${crypto.createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function compactId(prefix, ...parts) {
  const digest = crypto.createHash("sha256").update(parts.join("\n"), "utf8").digest("hex");
  return `${prefix}-${digest.slice(0, 40)}`;
}

// The same native identities are used for passive receipt reconciliation.
function transferCommandIdentity({projectId,taskId,commandId}) {
  for(const [name,value] of Object.entries({projectId,taskId,commandId}))safeId(value,`$transfer.${name}`);
  return {runId:compactId("run",projectId,taskId,commandId),eventId:compactId("event",projectId,taskId,commandId,"run-created"),operationId:compactId("transfer",projectId,taskId,commandId)};
}

function normalizeBaselineRef(value) {
  exactObject(value, ["revision", "fingerprint"], ["receiptRef"], "$transfer.baselineRef");
  safeRevision(value.revision, "$transfer.baselineRef.revision");
  if (typeof value.fingerprint !== "string" || !value.fingerprint.trim()) throw transferError("$transfer.baselineRef.fingerprint must be non-empty.");
  if (value.receiptRef != null && (typeof value.receiptRef !== "string" || !value.receiptRef.trim())) throw transferError("$transfer.baselineRef.receiptRef must be non-empty when present.");
  return {
    revision: value.revision,
    fingerprint: value.fingerprint.trim(),
    ...(value.receiptRef == null ? {} : {receiptRef: value.receiptRef.trim()})
  };
}

function settingsSnapshot(project,route="PROJECT",override=null) {
  return canonicalize(runSettingsSnapshot(project,route,override));
}

function normalizeTransferCommand(value) {
  exactObject(
    value,
    ["type", "route", "commandId", "taskId", "expectedTaskGeneration", "expectedTransferRevision", "currentTask", "baselineRef"],
    ["acceptedInputSet", "expectedLifecycleRevision", "settingsOverride"],
    "$transfer"
  );
  if (value.type !== "TRANSFER_TO_WORK") throw transferError("$transfer.type must be TRANSFER_TO_WORK.");
  if (!["PROJECT","DIRECT"].includes(value.route)) throw transferError("$transfer.route must be PROJECT or DIRECT.");
  const commandId = safeId(value.commandId, "$transfer.commandId");
  const taskId = safeId(value.taskId, "$transfer.taskId");
  const expectedTaskGeneration = safeRevision(value.expectedTaskGeneration, "$transfer.expectedTaskGeneration", {positive:true});
  const expectedTransferRevision = safeRevision(value.expectedTransferRevision, "$transfer.expectedTransferRevision");
  const expectedLifecycleRevision = value.expectedLifecycleRevision===undefined?0:safeRevision(value.expectedLifecycleRevision,"$transfer.expectedLifecycleRevision");
  const currentTask = validateProjectDocument("CURRENT_TASK", value.currentTask);
  const baselineRef = normalizeBaselineRef(value.baselineRef);
  const acceptedInputSet=value.acceptedInputSet===undefined?null:validateAcceptedInputSet(value.acceptedInputSet);
  const settingsOverride=validateRunPolicyOverride(value.settingsOverride);
  if(value.route==="DIRECT"&&acceptedInputSet)throw transferError("DIRECT transfer cannot carry an accepted implementation package.");
  return {type:value.type,route:value.route,commandId,taskId,expectedTaskGeneration,expectedTransferRevision,expectedLifecycleRevision,currentTask,baselineRef,...(acceptedInputSet?{acceptedInputSet}:{}),...(settingsOverride?{settingsOverride}:{})};
}

function firstStage({route,settings,acceptedInputSet,bootstrapHistory}){
  if(route==="DIRECT")return "EXECUTION";
  if(!acceptedInputSet){
    if(settings.planningMode==="reuseAccepted")throw transferError("The selected accepted PLAN is absent from the transfer.","PROJECT_ACCEPTED_INPUT_MISSING");
    if(settings.verificationPlanMode==="reuseAccepted")throw transferError("The selected accepted VERIFICATION_PLAN is absent from the transfer.","PROJECT_ACCEPTED_INPUT_MISSING");
    return bootstrapHistory?"TECH":"SOURCE_IDEA_CHECK";
  }
  if(!acceptedInputSet.hasTech)return "TECH";
  if(settings.planningMode==="reuseAccepted"&&!acceptedInputSet.hasPlan)throw transferError("The selected accepted PLAN is absent from the verified package.","PROJECT_ACCEPTED_INPUT_MISSING");
  if(settings.verificationPlanMode==="reuseAccepted"&&!acceptedInputSet.hasVerificationPlan)throw transferError("The selected accepted VERIFICATION_PLAN is absent from the verified package.","PROJECT_ACCEPTED_INPUT_MISSING");
  if(settings.verificationPlanMode==="generate")return "TECH";
  return settings.planningMode==="generate"?"PLAN":"EXECUTION";
}

function sameValue(left, right) {
  return JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));
}

class ProjectTaskTransferCoordinator {
  constructor({projectStore, documentStore, projectId, resolveExecutionParent=null, resolveLinkedPolicy=null, capturePromptSelection=null, waitForBoundary=delay=>new Promise(resolve=>setTimeout(resolve,delay)), boundaryPollMs=50} = {}) {
    if (!projectStore || typeof projectStore.readTask !== "function" || typeof projectStore.saveTask !== "function"
      || typeof projectStore.readRunState !== "function" || typeof projectStore.commitRunTransition !== "function" || typeof projectStore.hasProjectBootstrapHistory !== "function") {
      throw transferError("A project store with task and run transition support is required.", "PROJECT_RUNTIME_CONFIGURATION_INVALID");
    }
    if (!documentStore || typeof documentStore.commitImmutableRevision !== "function"
      || typeof documentStore.finalizeCurrentTaskGeneration !== "function"
      || typeof documentStore.openEmptyCurrentTaskGeneration !== "function"
      || typeof documentStore.readImmutableRevision !== "function"
      || typeof documentStore.readAdvisorHandoff !== "function"
      || typeof documentStore.findPendingTaskTransfer !== "function") {
      throw transferError("An IA task document store is required.", "PROJECT_RUNTIME_CONFIGURATION_INVALID");
    }
    this.projectStore = projectStore;
    this.documentStore = documentStore;
    this.projectId = safeId(projectId, "projectId");
    this.waitForBoundary=waitForBoundary;
    this.boundaryPollMs=boundaryPollMs;
    if (resolveExecutionParent !== null && typeof resolveExecutionParent !== "function") throw transferError("Execution parent resolver must be a backend function.", "PROJECT_RUNTIME_CONFIGURATION_INVALID");
    this.resolveExecutionParent = resolveExecutionParent;
    if (resolveLinkedPolicy !== null && typeof resolveLinkedPolicy !== "function") throw transferError("Linked run policy resolver must be a backend function.", "PROJECT_RUNTIME_CONFIGURATION_INVALID");
    this.resolveLinkedPolicy = resolveLinkedPolicy;
    if(capturePromptSelection!==null&&typeof capturePromptSelection!=='function')throw transferError('Instruction capture must be a trusted backend callback.','PROJECT_RUNTIME_CONFIGURATION_INVALID');
    this.capturePromptSelection=capturePromptSelection;
  }

  async transferToWork(input,{beforeCommit}={}) {
    if(beforeCommit!==undefined&&typeof beforeCommit!=="function")throw transferError("Native transfer guard must be a trusted callback.");
    const command = normalizeTransferCommand(input);
    return withProjectTransferLock(this.projectId,async()=>{await beforeCommit?.();return this.#transferToWorkLocked(command,{beforeCommit});});
  }

  async recoverPendingTransfers() {
    if(typeof this.projectStore.listTasks!=="function")return [];
    const recovered=[];
    for(const task of await this.projectStore.listTasks(this.projectId)){
      if(task.recordStatus!=="ACTIVE")continue;
      let revisionRef=null;
      if(task.transferRevision>0&&task.currentTaskGeneration===task.transferRevision)revisionRef=task.latestTaskSnapshotRef;
      else{
        const orphan=await this.documentStore.findPendingTaskTransfer({projectId:this.projectId,taskId:task.taskId,closedTaskGeneration:task.currentTaskGeneration,transferRevision:task.transferRevision+1,lifecycleRevision:task.lifecycleRevision||0});
        revisionRef=orphan?.revisionRef||null;
      }
      if(!revisionRef)continue;
      const transfer=await withProjectTransferLock(this.projectId,()=>this.#recoverPendingTransfer(task,revisionRef));
      if(transfer)recovered.push(transfer);
    }
    return recovered;
  }

  // Addressed recovery for an already-created native handoff. Do not touch other tasks.
  async recoverTaskTransfer(taskId) {
    const id=safeId(taskId,"taskId");
    return withProjectTransferLock(this.projectId,async()=>{
      const task=await this.projectStore.readTask(this.projectId,id);
      if(!task||task.recordStatus!=="ACTIVE"||task.selectedRunId)return null;
      let revisionRef=null;
      if(task.transferRevision>0&&task.currentTaskGeneration===task.transferRevision)revisionRef=task.latestTaskSnapshotRef;
      else{
        const orphan=await this.documentStore.findPendingTaskTransfer({projectId:this.projectId,taskId:id,closedTaskGeneration:task.currentTaskGeneration,transferRevision:task.transferRevision+1,lifecycleRevision:task.lifecycleRevision||0});
        revisionRef=orphan?.revisionRef||null;
      }
      return revisionRef?this.#recoverPendingTransfer(task,revisionRef):null;
    });
  }

  async #transferToWorkLocked(command,{skipPendingRecovery=false,beforeCommit}={}) {
    if(!skipPendingRecovery){
      const pendingTask=await this.projectStore.readTask(this.projectId,command.taskId);
      if(pendingTask&&pendingTask.recordStatus==="ACTIVE"&&pendingTask.transferRevision>0
        &&pendingTask.currentTaskGeneration===pendingTask.transferRevision){
        await this.#recoverPendingTransfer(pendingTask);
      }else if(pendingTask&&pendingTask.recordStatus==="ACTIVE"){
        const orphan=await this.documentStore.findPendingTaskTransfer({
          projectId:this.projectId,
          taskId:pendingTask.taskId,
          closedTaskGeneration:pendingTask.currentTaskGeneration,
          transferRevision:pendingTask.transferRevision+1,
          lifecycleRevision:pendingTask.lifecycleRevision||0
        });
        if(orphan)await this.#recoverPendingTransfer(pendingTask,orphan.revisionRef);
      }
    }
    const operationId = compactId("transfer", this.projectId, command.taskId, command.commandId);
    const desiredTransferRevision = command.expectedTransferRevision + 1;
    const advisorHandoffOperationId=compactId("advisor-handoff",this.projectId,command.taskId,command.commandId);
    const storedHandoff=await this.documentStore.findByOperationId(advisorHandoffOperationId);
    const advisorHandoff=storedHandoff?{serialized:(await this.documentStore.readImmutableRevision(storedHandoff.revisionRef)).artifact.serialized}:await this.documentStore.readAdvisorHandoff({taskId:command.taskId,generation:command.expectedTaskGeneration,taskScoped:Boolean((await this.projectStore.readTask(this.projectId,command.taskId))?.preparation)});
    const advisorHandoffHash=sha256(advisorHandoff.serialized);
    const predictedAdvisorHandoffRef=this.documentStore.revisionReference(advisorHandoffOperationId,desiredTransferRevision);
    const {expectedLifecycleRevision:_,...legacyCommand}=command;
    const legacyCommandHash=sha256(JSON.stringify(canonicalize(legacyCommand)));
    const commandHash = sha256(JSON.stringify(canonicalize({...command,advisorHandoffHash})));
    const runId = compactId("run", this.projectId, command.taskId, command.commandId);
    const workItemId = compactId("work", this.projectId, command.taskId, command.commandId, command.route==="DIRECT"?"executor":"thinker");
    const eventId = compactId("event", this.projectId, command.taskId, command.commandId, "run-created");
    const serializedTask = serializeProjectDocument("CURRENT_TASK", command.currentTask);
    const bodyHash = sha256(serializedTask);
    const directOrder=command.route==="DIRECT"?{...command.currentTask,schemaVersion:"DirectOrder.v1"}:null;
    const serializedDirectOrder=directOrder?serializeProjectDocument("DIRECT_ORDER",directOrder):null;
    const directOrderHash=serializedDirectOrder?sha256(serializedDirectOrder):null;
    const directOperationId=command.route==="DIRECT"?compactId("direct",this.projectId,command.taskId,command.commandId):null;
    const predictedDirectOrderRef=directOperationId?this.documentStore.revisionReference(directOperationId,desiredTransferRevision):null;

    const [project, initialTask, existingReceipt, bootstrapHistory] = await Promise.all([
      this.projectStore.readProject(this.projectId),
      this.projectStore.readTask(this.projectId, command.taskId),
      this.documentStore.findByOperationId(operationId),
      this.projectStore.hasProjectBootstrapHistory(this.projectId,{excludeTaskId:command.taskId,excludeTransferRevision:desiredTransferRevision})
    ]);
    let task=initialTask;
    if (!project) throw transferError(`Project ${this.projectId} does not exist.`, "PROJECT_NOT_FOUND");
    if (!task) throw transferError(`Project task ${command.taskId} does not exist.`, "PROJECT_TASK_NOT_FOUND");
    if (task.recordStatus !== "ACTIVE") throw transferError("Only an ACTIVE project task can be transferred.", "PROJECT_TASK_NOT_ACTIVE");
    if((task.lifecycleRevision||0)!==command.expectedLifecycleRevision)throw transferError("Task lifecycle changed before transfer.","PROJECT_STORE_REVISION_CONFLICT");
    const effectiveSettings=settingsSnapshot(task.preparation?{...project,...task.preparation.settings}:project,command.route,command.settingsOverride),stage=firstStage({route:command.route,settings:effectiveSettings,acceptedInputSet:command.acceptedInputSet||null,bootstrapHistory});

    const originalDraftRef = this.documentStore.currentTaskDraftReference(command.taskId, command.expectedTaskGeneration);
    const nextDraftRef = this.documentStore.currentTaskDraftReference(command.taskId, command.expectedTaskGeneration + 1);
    const generationActivated = task.transferRevision === desiredTransferRevision
      && task.currentTaskGeneration === command.expectedTaskGeneration + 1;
    const snapshotLinked = task.transferRevision === desiredTransferRevision
      && task.currentTaskGeneration === command.expectedTaskGeneration;
    const readyToLinkSnapshot = task.transferRevision === command.expectedTransferRevision
      && task.currentTaskGeneration === command.expectedTaskGeneration;
    if (!generationActivated && !snapshotLinked && !readyToLinkSnapshot) {
      throw transferError(
        `TRANSFER_TO_WORK is stale: task generation/revision is ${task.currentTaskGeneration}/${task.transferRevision}, expected ${command.expectedTaskGeneration}/${command.expectedTransferRevision}.`,
        "PROJECT_STORE_REVISION_CONFLICT"
      );
    }
    if ((readyToLinkSnapshot || snapshotLinked) && task.currentTaskDraftRef !== originalDraftRef) {
      throw transferError("The active CURRENT_TASK draft is not the requested generation.", "PROJECT_STORE_REVISION_CONFLICT");
    }
    if (generationActivated && task.currentTaskDraftRef !== nextDraftRef) {
      throw transferError("The active CURRENT_TASK draft does not match the activated generation.", "RECONCILE_REQUIRED");
    }

    let metadata;
    if (existingReceipt) {
      if (!await this.documentStore.revisionExists(existingReceipt.revisionRef)) {
        throw transferError("The immutable transfer receipt does not match its task snapshot artifact.", "RECONCILE_REQUIRED");
      }
      const expectedCommandHash=existingReceipt.metadata?.schemaVersion===LEGACY_TRANSFER_METADATA_VERSION
        ? legacyCommandHash
        : [TRANSFER_METADATA_VERSION,LINKED_TRANSFER_METADATA_VERSION].includes(existingReceipt.metadata?.schemaVersion)
          ? sha256(JSON.stringify(canonicalize({...command,advisorHandoffHash:existingReceipt.metadata?.advisorHandoffHash})))
          : sha256(JSON.stringify(canonicalize({...legacyCommand,advisorHandoffHash:existingReceipt.metadata?.advisorHandoffHash})));
      if (existingReceipt.documentKind !== SNAPSHOT_KIND || existingReceipt.revision !== desiredTransferRevision
        || existingReceipt.bodyHash !== bodyHash || existingReceipt.metadata?.commandHash !== expectedCommandHash) {
        throw transferError(`commandId ${command.commandId} was reused with a different transfer payload.`, "RECONCILE_REQUIRED");
      }
      metadata = existingReceipt.metadata;
    } else {
      if (!readyToLinkSnapshot) {
        const missingReceiptRef=this.documentStore.revisionReference(operationId,desiredTransferRevision);
        const code=task.latestTaskSnapshotRef===missingReceiptRef?"RECONCILE_REQUIRED":"PROJECT_STORE_REVISION_CONFLICT";
        throw transferError("A linked transfer cannot be replaced by a different command.",code);
      }
      metadata = canonicalize({
        schemaVersion: TRANSFER_METADATA_VERSION,
        commandId: command.commandId,
        commandHash,
        projectId: this.projectId,
        taskId: command.taskId,
        lifecycleRevision: command.expectedLifecycleRevision,
        transferRevision: desiredTransferRevision,
        closedTaskGeneration: command.expectedTaskGeneration,
        nextTaskGeneration: command.expectedTaskGeneration + 1,
        runId,
        workItemId,
        eventId,
        route: command.route,
        stage,
        predecessorRunId: task.selectedRunId || null,
        ...(!bootstrapHistory&&command.route==="PROJECT"?{sourceIdeaRef:project.bootstrapProvenanceRef}:{}),
        advisorHandoffRef:predictedAdvisorHandoffRef,
        advisorHandoffHash,
        dialogContextId: task.dialogContextId,
        baselineRef: command.baselineRef,
        settingsSnapshot: effectiveSettings,
        ...(command.settingsOverride?{settingsOverride:command.settingsOverride}:{}),
        ...(command.acceptedInputSet?{acceptedInputSet:command.acceptedInputSet}:{}),
        ...(predictedDirectOrderRef?{directOrderRef:predictedDirectOrderRef,directOrderHash}: {})
      });
    }
    if (!metadata || ![LINKED_TRANSFER_METADATA_VERSION,TRANSFER_METADATA_VERSION,PREVIOUS_TRANSFER_METADATA_VERSION,INTERMEDIATE_TRANSFER_METADATA_VERSION,LEGACY_TRANSFER_METADATA_VERSION].includes(metadata.schemaVersion) || metadata.projectId !== this.projectId
      || metadata.taskId !== command.taskId || metadata.runId !== runId || metadata.workItemId !== workItemId
      || metadata.transferRevision !== desiredTransferRevision || metadata.closedTaskGeneration !== command.expectedTaskGeneration
      || metadata.nextTaskGeneration !== command.expectedTaskGeneration + 1
      || (metadata.lifecycleRevision??0)!==command.expectedLifecycleRevision
      || !["SOURCE_IDEA_CHECK","TECH","PLAN","EXECUTION"].includes(metadata.stage) || metadata.dialogContextId !== task.dialogContextId
      || (metadata.route||"PROJECT")!==command.route
      || (metadata.stage==="SOURCE_IDEA_CHECK"&&metadata.sourceIdeaRef!==project.bootstrapProvenanceRef)
      || ([LINKED_TRANSFER_METADATA_VERSION,TRANSFER_METADATA_VERSION,PREVIOUS_TRANSFER_METADATA_VERSION,INTERMEDIATE_TRANSFER_METADATA_VERSION].includes(metadata.schemaVersion)&&(metadata.advisorHandoffRef!==predictedAdvisorHandoffRef||!/^sha256:[a-f0-9]{64}$/u.test(String(metadata.advisorHandoffHash||""))))
      || (command.route==="DIRECT"&&(metadata.directOrderRef!==predictedDirectOrderRef||metadata.directOrderHash!==directOrderHash))) {
      throw transferError("Immutable transfer provenance is incomplete or inconsistent.", "RECONCILE_REQUIRED");
    }
    const predictedSnapshotRef = existingReceipt?.revisionRef
      || this.documentStore.revisionReference(operationId, desiredTransferRevision);
    const previousParent = metadata.executionParent;
    if (existingReceipt && Boolean(previousParent) !== (metadata.schemaVersion === LINKED_TRANSFER_METADATA_VERSION)) throw transferError("Linked transfer receipt version and provenance disagree.", "RECONCILE_REQUIRED");
    if (previousParent && !this.resolveExecutionParent) throw transferError("Linked transfer recovery requires its trusted parent resolver.", "EXECUTION_PARENT_RESOLVER_REQUIRED");
    // The resolver durably binds the native IDs computed above BEFORE the
    // immutable TASK_SNAPSHOT is written. Public commands cannot supply it.
    const resolvedParent = this.resolveExecutionParent ? await this.resolveExecutionParent({
      projectId: this.projectId, taskId: command.taskId, commandId: command.commandId, commandHash,
      transferRevision: desiredTransferRevision, runId, taskSnapshotRef: predictedSnapshotRef,
      taskSnapshotHash: bodyHash, previousParent: previousParent ? validateExecutionParent(previousParent) : null
    }) : null;
    const executionParent = resolvedParent == null ? undefined : validateExecutionParent(resolvedParent);
    if (executionParent && typeof this.documentStore.commitDetachedCurrentTaskGeneration !== "function") throw transferError("Linked background transfer requires task-local document publication.", "PROJECT_RUNTIME_CONFIGURATION_INVALID");
    if (existingReceipt && !sameExecutionParent(previousParent, executionParent)) throw transferError("Immutable transfer cannot acquire or change its execution parent on replay.", "RECONCILE_REQUIRED");
    if (!existingReceipt && executionParent) metadata = canonicalize({...metadata, schemaVersion: LINKED_TRANSFER_METADATA_VERSION, executionParent});
    if (executionParent && this.resolveLinkedPolicy) {
      const policy = validateRunPolicySnapshot(await this.resolveLinkedPolicy({projectId: this.projectId, taskId: command.taskId, runId, executionParent}));
      if (existingReceipt && !sameValue(metadata.settingsSnapshot, policy)) throw transferError("Linked run policy differs from its immutable transfer snapshot.", "RECONCILE_REQUIRED");
      if (!existingReceipt) metadata = canonicalize({...metadata, settingsSnapshot: policy, stage: firstStage({route: command.route, settings: policy, acceptedInputSet: command.acceptedInputSet, bootstrapHistory})});
    }
    // Only a newly accepted independent run may capture today's instruction
    // choice. Replays/recovery retain the original immutable receipt; a linked
    // child must use the policy already pinned by its native owning parent.
    if(!existingReceipt&&!executionParent&&this.capturePromptSelection){
      const revision=await this.capturePromptSelection({projectId:this.projectId,taskId:command.taskId,runId,settingsSnapshot:JSON.parse(JSON.stringify(metadata.settingsSnapshot)),beforeCommit});
      safeRevision(revision,'captured promptSelectionRevision',{positive:true});
      metadata=canonicalize({...metadata,settingsSnapshot:validateRunPolicySnapshot({...metadata.settingsSnapshot,promptSelectionRevision:revision})});
    }
    if(metadata.stage==="SOURCE_IDEA_CHECK"&&(!metadata.sourceIdeaRef||!await this.documentStore.revisionExists(metadata.sourceIdeaRef))){
      throw transferError("SOURCE_IDEA_CHECK requires immutable bootstrap provenance.","RECONCILE_REQUIRED");
    }
    let advisorHandoffRevision=null;
    if(metadata.advisorHandoffRef){
      const existingAdvisorHandoff=await this.documentStore.findByOperationId(advisorHandoffOperationId);
      if(existingAdvisorHandoff&&(existingAdvisorHandoff.documentKind!=="ADVISOR_HANDOFF"||existingAdvisorHandoff.revision!==desiredTransferRevision||existingAdvisorHandoff.bodyHash!==metadata.advisorHandoffHash))throw transferError("The immutable Advisor handoff conflicts with transfer provenance.","RECONCILE_REQUIRED");
      advisorHandoffRevision=existingAdvisorHandoff||await this.documentStore.commitImmutableRevision({operationId:advisorHandoffOperationId,document:{documentKind:"ADVISOR_HANDOFF",revision:desiredTransferRevision,bodyHash:advisorHandoffHash,serialized:advisorHandoff.serialized,metadata:{schemaVersion:"AdvisorHandoffReceipt.v1",projectId:this.projectId,taskId:command.taskId,transferRevision:desiredTransferRevision,taskGeneration:command.expectedTaskGeneration,commandHash}}});
      if(advisorHandoffRevision.revisionRef!==metadata.advisorHandoffRef||!await this.documentStore.revisionExists(metadata.advisorHandoffRef))throw transferError("The immutable Advisor handoff revision is missing.","RECONCILE_REQUIRED");
    }

    if (!existingReceipt) {
      const finalize = executionParent || task.preparation ? this.documentStore.commitDetachedCurrentTaskGeneration.bind(this.documentStore) : this.documentStore.finalizeCurrentTaskGeneration.bind(this.documentStore);
      await finalize({
        taskId:command.taskId,
        generation:command.expectedTaskGeneration,
        body:command.currentTask
      });
    }
    const snapshot = existingReceipt || await this.documentStore.commitImmutableRevision({
      operationId,
      beforeCommit,
      document: {
        documentKind: SNAPSHOT_KIND,
        revision: desiredTransferRevision,
        bodyHash,
        serialized: serializedTask,
        metadata
      }
    });
    if (snapshot.revisionRef !== predictedSnapshotRef) throw transferError("Committed task snapshot ref changed unexpectedly.", "RECONCILE_REQUIRED");
    let directOrderRevision=null;
    if(command.route==="DIRECT"){
      const existingDirect=await this.documentStore.findByOperationId(directOperationId);
      if(existingDirect&&(existingDirect.documentKind!=="DIRECT_ORDER"||existingDirect.revision!==desiredTransferRevision||existingDirect.bodyHash!==directOrderHash))throw transferError("The immutable DirectOrder conflicts with transfer provenance.","RECONCILE_REQUIRED");
      directOrderRevision=existingDirect||await this.documentStore.commitImmutableRevision({operationId:directOperationId,document:{documentKind:"DIRECT_ORDER",revision:desiredTransferRevision,bodyHash:directOrderHash,serialized:serializedDirectOrder,metadata:{schemaVersion:"ProjectDirectOrder.v1",projectId:this.projectId,taskId:command.taskId,transferRevision:desiredTransferRevision,taskSnapshotRef:predictedSnapshotRef,commandHash}}});
      if(directOrderRevision.revisionRef!==predictedDirectOrderRef||!await this.documentStore.revisionExists(predictedDirectOrderRef))throw transferError("The immutable DirectOrder revision is missing.","RECONCILE_REQUIRED");
    }
    const predecessor=await this.#preparePredecessorForSupersession(metadata.predecessorRunId,command.taskId,command.expectedLifecycleRevision);
    const effectiveBaselineRef=predecessor?.candidateRef||predecessor?.baselineRef||metadata.baselineRef;
    const committedAt = snapshot.committedAt;
    const accepted=metadata.acceptedInputSet||null,acceptedRefs=accepted?.documentRefs||{},acceptedHashes=accepted?.receiptHashes||{};
    const usesAcceptedPlan=Boolean(accepted?.hasPlan&&metadata.settingsSnapshot.planningMode==="reuseAccepted"),usesAcceptedVerification=Boolean(accepted?.hasVerificationPlan&&metadata.settingsSnapshot.verificationPlanMode==="reuseAccepted"&&metadata.settingsSnapshot.finalVerificationEnabled);
    const acceptedDocumentRefs=accepted?{...(accepted.hasTech?{techManifest:acceptedRefs.techManifest}:{}),...(usesAcceptedPlan?{planManifest:acceptedRefs.planManifest}:{}),...(usesAcceptedVerification?{verificationPlan:acceptedRefs.verificationPlan}:{})}:{};
    const acceptedExecutionBasis=metadata.stage==="EXECUTION"&&accepted?.hasTech?{basisRevision:1,transferRevision:desiredTransferRevision,route:"PROJECT",taskSnapshotHash:bodyHash,techManifestHash:acceptedHashes.techManifestHash,...(usesAcceptedPlan?{planManifestHash:acceptedHashes.planManifestHash,planStepIds:[...accepted.orderedStepIds]}:{}),...(usesAcceptedVerification?{verificationPlanHash:acceptedHashes.verificationPlanHash}:{}),baselineRevision:effectiveBaselineRef.revision,createdAt:committedAt}:null;
    const linkedTask = canonicalize({
      ...task,
      currentTaskGeneration: command.expectedTaskGeneration,
      currentTaskDraftRef: originalDraftRef,
      latestTaskSnapshotRef: predictedSnapshotRef,
      transferRevision: desiredTransferRevision,
      updatedAt: committedAt
    });
    const nextRunIds = linkedTask.runIds.includes(runId) ? [...linkedTask.runIds] : [...linkedTask.runIds, runId];
    const activatedTask = canonicalize({
      ...linkedTask,
      currentTaskGeneration: command.expectedTaskGeneration + 1,
      currentTaskDraftRef: nextDraftRef,
      selectedRunId: runId,
      runIds: nextRunIds,
      updatedAt: committedAt
    });
    const plannerOwnsAcceptedStart=Boolean(accepted),workItem = plannerOwnsAcceptedStart?null:canonicalize({
      workItemId,
      kind: command.route==="DIRECT"?"EXECUTE":"THINK",
      role: command.route==="DIRECT"?"executor":"thinker",
      targetRef: command.route==="DIRECT"?predictedDirectOrderRef:metadata.stage==="SOURCE_IDEA_CHECK"?metadata.sourceIdeaRef:predictedSnapshotRef,
      objective: metadata.stage === "SOURCE_IDEA_CHECK"
        ? "Проверить, достаточно ли исходного замысла вместе с переданным текущим заданием для подготовки первого TECH. На этом ходе ничего не записывать. Если задача однозначна по совокупности доступных материалов, завершить проверку без запроса дополнительных формальностей."
        : command.currentTask.instruction,
      expectedOutcome: command.currentTask.expectedResult,
      dependsOn: [],
      resourceKeys: command.route==="DIRECT"?[`project:${this.projectId}:product`]:[],
      mutating: command.route==="DIRECT",
      contextKey: metadata.dialogContextId,
      state: "QUEUED",
      attemptNo: 0,
      pinned: {
        transferRevision: desiredTransferRevision,
        documentRevision: desiredTransferRevision,
        baselineRevision: effectiveBaselineRef.revision,
        ...(command.route==="DIRECT"?{basisRevision:1}:{})
      },
      grantRef: command.route==="DIRECT"?"project-grants/executor.write.v1":THINKER_GRANT_REF,
      currentIssueIds: [],
      createdAt: committedAt,
      updatedAt: committedAt
    });
    const runState = canonicalize({
      schemaVersion: "ProjectRunState.v2",
      projectId: this.projectId,
      runId,
      taskId: command.taskId,
      transferRevision: desiredTransferRevision,
      route: command.route,
      ...(executionParent ? {executionParent} : {}),
      stage: metadata.stage,
      status: "RUNNING",
      stateRevision: 1,
      generation: 1,
      documentRefs: {taskSnapshot: predictedSnapshotRef,...(metadata.advisorHandoffRef?{advisorHandoff:metadata.advisorHandoffRef}:{}),...(metadata.sourceIdeaRef?{sourceIdea:metadata.sourceIdeaRef}:{}),...(predictedDirectOrderRef?{directOrder:predictedDirectOrderRef}:{}),...acceptedDocumentRefs},
      settingsSnapshot: metadata.settingsSnapshot,
      baselineRef: effectiveBaselineRef,
      ...(command.route==="DIRECT"?{executionBasis:{basisRevision:1,transferRevision:desiredTransferRevision,route:"DIRECT",taskSnapshotHash:bodyHash,directOrderHash,baselineRevision:effectiveBaselineRef.revision,createdAt:committedAt}}:acceptedExecutionBasis?{executionBasis:acceptedExecutionBasis}:{}),
      ...(accepted?{acceptedInputSet:accepted}:{}),
      workItems: workItem?{[workItemId]: workItem}:{},
      activeWorkItemIds: workItem?[workItemId]:[],
      issues: {},
      finalChecks: {},
      ...(metadata.predecessorRunId ? {predecessorRunId: metadata.predecessorRunId} : {}),
      createdAt: committedAt,
      updatedAt: committedAt
    });
    const event = canonicalize({
      schemaVersion: "RunEvent.v1",
      eventId: metadata.eventId,
      projectId: this.projectId,
      taskId: command.taskId,
      runId,
      type: "RUN_CREATED",
      generation: 1,
      expectedStateRevision: 0,
      payload: {operationId, command: "TRANSFER_TO_WORK", transition: metadata.stage},
      at: committedAt
    });

    validateProjectTaskRecord(linkedTask);
    validateProjectTaskRecord(activatedTask);
    validateProjectRunState(runState);
    validateRunEvent(event);

    let taskCommitted = false;
    if (readyToLinkSnapshot) {
      try {
        await this.projectStore.saveTask(linkedTask, {expectedTaskGeneration:command.expectedTaskGeneration,expectedLifecycleRevision:command.expectedLifecycleRevision,beforeCommit});
        taskCommitted = true;
        task=linkedTask;
      } catch(error) {
        if(error?.code!=="PROJECT_STORE_REVISION_CONFLICT")throw error;
        const concurrent=await this.projectStore.readTask(this.projectId,command.taskId);
        if(!sameValue(concurrent,linkedTask))throw error;
        task=concurrent;
      }
    } else if(snapshotLinked) {
      if (!sameValue(task, linkedTask)) {
        throw transferError("The linked ProjectTaskRecord does not match immutable transfer provenance.", "RECONCILE_REQUIRED");
      }
    }

    const runCommit = await this.projectStore.commitRunTransition({state:runState,event,expectedStateRevision:0,expectedLifecycleRevision:command.expectedLifecycleRevision,beforeCommit});
    if(!generationActivated){
      const openNext = executionParent || task.preparation ? this.documentStore.commitDetachedCurrentTaskGeneration.bind(this.documentStore) : this.documentStore.openEmptyCurrentTaskGeneration.bind(this.documentStore);
      await openNext({
        taskId: command.taskId,
        generation: command.expectedTaskGeneration + 1,
        ...(executionParent || task.preparation ? {body:null} : {}),
        createdAt: committedAt
      });
      try{
        await this.projectStore.saveTask(activatedTask,{expectedTaskGeneration:command.expectedTaskGeneration,expectedLifecycleRevision:command.expectedLifecycleRevision,beforeCommit});
        taskCommitted=true;
        task=activatedTask;
      }catch(error){
        if(error?.code!=="PROJECT_STORE_REVISION_CONFLICT")throw error;
        const concurrent=await this.projectStore.readTask(this.projectId,command.taskId);
        if(!sameValue(concurrent,activatedTask))throw error;
        task=concurrent;
      }
    }else if(!sameValue(task,activatedTask)){
      throw transferError("The activated ProjectTaskRecord does not match immutable transfer provenance.","RECONCILE_REQUIRED");
    }
    return {
      commandId: command.commandId,
      route: command.route,
      transferRevision: desiredTransferRevision,
      snapshot,
      ...(advisorHandoffRevision?{advisorHandoff:advisorHandoffRevision}:{}),
      ...(directOrderRevision?{directOrder:directOrderRevision}:{}),
      task,
      run: runCommit.state,
      workItem: runCommit.state.workItems[workItemId]||null,
      committed: {snapshot:!existingReceipt,task:taskCommitted,run:runCommit.committed}
    };
  }

  async #preparePredecessorForSupersession(runId,taskId,expectedLifecycleRevision){
    if(!runId)return null;
    while(true){
      const task=await this.projectStore.readTask(this.projectId,taskId);
      if(task?.recordStatus!=="ACTIVE"||(task.lifecycleRevision||0)!==expectedLifecycleRevision)throw transferError("Task changed while waiting for predecessor.","PROJECT_STORE_REVISION_CONFLICT");
      let predecessor=await this.projectStore.readRunState(this.projectId,runId);
      if(!predecessor)throw transferError("The predecessor run referenced by the task is missing.","RECONCILE_REQUIRED");
      if(["STOPPED","COMPLETED"].includes(predecessor.status))return predecessor;
      if(!predecessor.admissionClosed){
        const reduced=reduceProjectCommand(predecessor,{type:"CLOSE_ADMISSION"},{at:new Date().toISOString(),createId:prefix=>compactId(prefix,this.projectId,runId,String(predecessor.stateRevision+1))});
        try{for(const transition of reduced.transitions)await this.projectStore.commitRunTransition(transition);predecessor=reduced.state;}
        catch(error){if(["PROJECT_STORE_REVISION_CONFLICT","PROJECT_TRANSFER_BOUNDARY_CHANGED"].includes(error?.code))continue;throw error;}
      }
      const inFlight=predecessor.activeWorkItemIds.some(workItemId=>["RUNNING","CHECKING"].includes(predecessor.workItems[workItemId]?.state));
      if(!inFlight&&!predecessor.mutationLease){
        try{return await this.#stopPredecessor(runId,new Date().toISOString());}
        catch(error){if(["PROJECT_STORE_REVISION_CONFLICT","PROJECT_TRANSFER_BOUNDARY_CHANGED"].includes(error?.code))continue;throw error;}
      }
      await this.waitForBoundary(this.boundaryPollMs);
    }
  }

  async #stopPredecessor(runId,at){
    if(!runId)return null;
    const predecessor=await this.projectStore.readRunState(this.projectId,runId);
    if(!predecessor)throw transferError("The predecessor run referenced by the task is missing.","RECONCILE_REQUIRED");
    if(["STOPPED","COMPLETED"].includes(predecessor.status))return predecessor;
    const inFlight=predecessor.activeWorkItemIds.some(workItemId=>["RUNNING","CHECKING"].includes(predecessor.workItems[workItemId]?.state));
    if(inFlight||predecessor.mutationLease){
      throw transferError("The predecessor boundary changed before supersession.","PROJECT_TRANSFER_BOUNDARY_CHANGED");
    }
    const reduced=reduceProjectCommand(predecessor,{type:"STOP"},{at,createId:prefix=>compactId(prefix,this.projectId,runId,String(predecessor.stateRevision+1))});
    let committed;
    for(const transition of reduced.transitions)committed=await this.projectStore.commitRunTransition(transition);
    return committed?.state||reduced.state;
  }

  async #recoverPendingTransfer(task,revisionRef=task.latestTaskSnapshotRef) {
    const pending=await this.documentStore.readImmutableRevision(revisionRef);
    const metadata=pending.receipt.metadata;
    if((metadata?.lifecycleRevision??0)!==(task.lifecycleRevision||0))return null;
    const snapshotLinked=task.transferRevision===metadata?.transferRevision;
    const orphanSnapshot=task.transferRevision+1===metadata?.transferRevision;
    if(pending.artifact.documentKind!==SNAPSHOT_KIND||!metadata||![LINKED_TRANSFER_METADATA_VERSION,TRANSFER_METADATA_VERSION,PREVIOUS_TRANSFER_METADATA_VERSION,INTERMEDIATE_TRANSFER_METADATA_VERSION].includes(metadata.schemaVersion)
      ||metadata.projectId!==this.projectId||metadata.taskId!==task.taskId
      ||(!snapshotLinked&&!orphanSnapshot)
      ||metadata.closedTaskGeneration!==task.currentTaskGeneration
      ||metadata.nextTaskGeneration!==task.currentTaskGeneration+1){
      throw transferError("Pending task transfer provenance is incomplete or inconsistent.","RECONCILE_REQUIRED");
    }
    let currentTask;
    try{currentTask=JSON.parse(pending.artifact.serialized);}
    catch(_){throw transferError("Pending task snapshot is not valid JSON.","RECONCILE_REQUIRED");}
    const recoveryCommand=normalizeTransferCommand({
      type:"TRANSFER_TO_WORK",
      route:metadata.route||"PROJECT",
      commandId:metadata.commandId,
      taskId:task.taskId,
      expectedTaskGeneration:metadata.closedTaskGeneration,
      expectedTransferRevision:metadata.transferRevision-1,
      expectedLifecycleRevision:metadata.lifecycleRevision||0,
      currentTask,
      baselineRef:metadata.baselineRef,
      ...(metadata.acceptedInputSet?{acceptedInputSet:metadata.acceptedInputSet}:{}),
      ...(metadata.settingsOverride?{settingsOverride:metadata.settingsOverride}:{})
    });
    return this.#transferToWorkLocked(recoveryCommand,{skipPendingRecovery:true});
  }
}

module.exports = {
  transferCommandIdentity,
  ProjectTaskTransferCoordinator,
  SNAPSHOT_KIND,
  TRANSFER_METADATA_VERSION,
  normalizeTransferCommand,
  firstStage,
  withProjectTransferLock
};
