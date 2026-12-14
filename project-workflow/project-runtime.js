"use strict";

const crypto = require("crypto");
const {ProjectBoundaryService} = require("./project-boundary-service");
const {reduceProjectCommand, reduceProjectRoleResult} = require("./project-lifecycle-reducer");
const {reducerResult} = require("./model-output-contracts");

const DOCUMENT_FIELD_BY_KIND = Object.freeze({
  TECH_MANIFEST: "techManifest",
  PLAN_PACKAGE: "planManifest",
  VERIFICATION_PLAN: "verificationPlan",
  DIRECT_ORDER: "directOrder"
});

function runtimeError(message) {
  const error = new Error(message);
  error.code = "PROJECT_RUNTIME_CONFIGURATION_INVALID";
  return error;
}

class ProjectRuntime {
  #boundary;
  #lifecycleStore;
  #projectId;
  #transferProjectTask;
  #recoverProjectTransfers;
  #readImmutableDocument;
  #commitImmutableArtifact;
  #now;
  #createId;

  constructor({
    commitValidatedDocument,
    commitValidatedPlanPackage,
    dispatchValidatedWork,
    lifecycleStore = null,
    projectId = null,
    transferProjectTask = null,
    recoverProjectTransfers = null,
    readImmutableDocument = null,
    commitImmutableArtifact = null,
    now = () => new Date().toISOString(),
    createId = prefix => `${prefix}-${crypto.randomUUID()}`
  }) {
    this.#boundary = new ProjectBoundaryService({
      commitDocument: commitValidatedDocument,
      commitPlanPackage: commitValidatedPlanPackage,
      dispatch: dispatchValidatedWork
    });
    this.#lifecycleStore = lifecycleStore;
    this.#projectId = projectId;
    this.#transferProjectTask = transferProjectTask;
    this.#recoverProjectTransfers = recoverProjectTransfers;
    this.#readImmutableDocument = readImmutableDocument;
    this.#commitImmutableArtifact = commitImmutableArtifact;
    this.#now = now;
    this.#createId = createId;
  }

  writeCurrentTask(request, context = null) {
    return this.#writeDocument("CURRENT_TASK", "model", request, context);
  }

  writeDirectOrder(request, context = null) {
    return this.#writeDocument("DIRECT_ORDER", "model", request, context);
  }

  writeTechManifest(request, context = null) {
    return this.#writeDocument("TECH_MANIFEST", "runtime", request, context);
  }

  writePlanMap(request, context = null) {
    return this.#writeDocument("PLAN_MAP", "model", request, context);
  }

  writePlanGroup(request, context = null) {
    return this.#writeDocument("PLAN_GROUP", "model", request, context);
  }

  writeVerificationPlan(request, context = null) {
    return this.#writeDocument("VERIFICATION_PLAN", "model", request, context);
  }

  writePlanPackage(request, context = null) {
    return this.#boundary.commitPlanPackage(request, context);
  }

  dispatchWork(request, context = null) {
    return this.#boundary.dispatch(request, context);
  }

  transferToWork(request, internal = {}) {
    if (typeof this.#transferProjectTask !== "function") throw runtimeError("Project task transfer is not configured.");
    return this.#transferProjectTask(request, internal);
  }

  recoverPendingTransfers() {
    return typeof this.#recoverProjectTransfers==="function"?this.#recoverProjectTransfers():Promise.resolve([]);
  }

  readDocumentReference(reference) {
    if (typeof this.#readImmutableDocument !== "function") throw runtimeError("Immutable project document reader is not configured.");
    return this.#readImmutableDocument(reference);
  }

  commitWorkflowArtifact(request) {
    if(typeof this.#commitImmutableArtifact!=="function")throw runtimeError("Immutable workflow artifact writer is not configured.");
    return this.#commitImmutableArtifact(request);
  }

  async readRunState(runId) {
    if (!this.#lifecycleStore || typeof this.#lifecycleStore.getRunState !== "function") {
      throw runtimeError("ProjectRuntime lifecycleStore is not configured.");
    }
    if (typeof this.#projectId !== "string" || !this.#projectId) throw runtimeError("ProjectRuntime projectId is not configured.");
    if (typeof runId !== "string" || !runId) throw runtimeError("runId is required.");
    const state = await this.#lifecycleStore.getRunState(this.#projectId, runId);
    if (!state) throw runtimeError(`Project run ${runId} does not exist.`);
    return state;
  }

  async applyCommand({runId, expectedStateRevision, expectedLifecycleRevision, command,beforeCommit}) {
    if(beforeCommit!==undefined&&typeof beforeCommit!=="function")throw runtimeError("Native command guard must be a trusted callback.");
    const state = await this.#readLifecycleState(runId, expectedStateRevision);
    const reduced = reduceProjectCommand(state, command, this.#reducerContext());
    return this.#commitReduced(reduced,expectedLifecycleRevision,beforeCommit);
  }

  async applyExecutionControl({runId,expectedStateRevision,expectedControlRevision,expectedLifecycleRevision,commandId,action,beforeCommit}) {
    if(!Number.isSafeInteger(expectedStateRevision)||expectedStateRevision<1||!Number.isSafeInteger(expectedControlRevision)||expectedControlRevision<0
      ||typeof commandId!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/u.test(commandId)
      ||!["PAUSE_BOUNDARY","INTERRUPT_NOW","CONTINUE"].includes(action))throw runtimeError("Invalid exact execution control request.");
    // Existing owner journal is the receipt authority. Re-delivery of an old
    // command returns its original acceptance, never a fresh desired intent.
    if(typeof this.#lifecycleStore.getExecutionControlReceipt!=="function")throw runtimeError("Bounded native execution receipt reader is unavailable.");
    const previous=await this.#lifecycleStore.getExecutionControlReceipt(this.#projectId,runId,commandId);
    if(previous){
      const receipt=previous.payload.executionControl;
      if(receipt.action!==action||receipt.revision!==expectedControlRevision+1||previous.expectedStateRevision!==expectedStateRevision)
        throw Object.assign(new Error("Execution command payload changed."),{code:"PROJECT_EXECUTION_COMMAND_CONFLICT"});
      return {state:await this.readRunState(runId),receipt:{...receipt,eventId:previous.eventId,expectedStateRevision},replayed:true,transition:"EXECUTION_CONTROL_REPLAYED"};
    }
    const result=await this.applyCommand({runId,expectedStateRevision,expectedLifecycleRevision,beforeCommit,
      command:{type:"SET_EXECUTION_CONTROL",commandId,expectedControlRevision,action}});
    return {...result,receipt:{...result.state.executionControl,eventId:result.transitions[0].event.eventId,expectedStateRevision},replayed:false};
  }

  async applyRoleResult({runId, expectedStateRevision, expectedLifecycleRevision, ...input}) {
    const state = await this.#readLifecycleState(runId, expectedStateRevision);
    const workItem = state.workItems[input.workItemId];
    if (workItem && input.result && !Object.prototype.hasOwnProperty.call(input.result,"schemaVersion")) {
      const kind = workItem.kind === "THINK" ? (workItem.role === "thinker" ? "projectThinker" : "workAuthor")
        : workItem.kind === "EXECUTE" ? "executor"
        : workItem.kind === "CHECK" ? "workCheck" : "workCheckAndFix";
      input = {...input,result:reducerResult(kind,input.result,input.rawResultRef||input.payloadRef)};
    }
    const events = await this.#lifecycleStore.getRunEvents(this.#projectId, runId);
    const dispatch = [...events].reverse().find(event => event.type === "DISPATCH_STARTED"
      && event.workItemId === input.workItemId
      && event.generation === input.generation
      && event.payload?.attemptNo === state.workItems[input.workItemId]?.attemptNo);
    const received=dispatch&&events.find(event=>event.type==="RESULT_RECEIVED"&&event.workItemId===input.workItemId
      &&event.payload?.dispatchEventId===dispatch.eventId);
    const captured=dispatch&&events.find(event=>event.type==="RECEIPTS_CAPTURED"&&event.workItemId===input.workItemId
      &&event.payload?.dispatchEventId===dispatch.eventId);
    if(received){
      const resultRef=input.rawResultRef||input.payloadRef;
      const storedRef=received.payload?.rawResultRef||received.payloadRef;
      if(received.payload?.outcome!==input.result.status||storedRef!==resultRef){
        const error=new Error("Stored RESULT_RECEIVED conflicts with the replayed role result.");error.code="RECONCILE_REQUIRED";throw error;
      }
    }
    // Tool activity may arrive after the result was applied. The durable
    // outcome and result reference determine replay; diagnostic receipts do not.
    const reduced = reduceProjectRoleResult(state, input, {...this.#reducerContext(), dispatch,resultAlreadyReceived:Boolean(received),receiptsAlreadyCaptured:Boolean(captured)});
    return this.#commitReduced(reduced,expectedLifecycleRevision);
  }

  async prepareDocumentActivation({runId, expectedStateRevision, command, revision}) {
    if (!revision || typeof revision !== "object") throw runtimeError("Immutable document revision receipt is required.");
    const expectedField = DOCUMENT_FIELD_BY_KIND[revision.documentKind];
    if (!expectedField) throw runtimeError(`Document kind ${revision.documentKind || "<empty>"} cannot activate project lifecycle state.`);
    if (!command || command.type !== "ACTIVATE_DOCUMENT" || command.documentField !== expectedField) {
      throw runtimeError(`ACTIVATE_DOCUMENT for ${expectedField} is required.`);
    }
    const effective = {...command, documentRef: revision.revisionRef};
    if (effective.executionBasis) {
      const hashField = expectedField === "techManifest" ? "techManifestHash"
        : expectedField === "planManifest" ? "planManifestHash"
        : expectedField === "directOrder" ? "directOrderHash"
        : "verificationPlanHash";
      effective.executionBasis = {...effective.executionBasis, [hashField]: revision.bodyHash};
    }
    const state = await this.#readLifecycleState(runId, expectedStateRevision);
    const reduced = reduceProjectCommand(state, effective, this.#reducerContext());
    if (reduced.transitions.length !== 1) throw runtimeError("Document activation must produce exactly one transition.");
    return reduced.transitions[0];
  }

  async #readLifecycleState(runId, expectedStateRevision) {
    if (!this.#lifecycleStore || typeof this.#lifecycleStore.getRunState !== "function" || typeof this.#lifecycleStore.commitRunTransition !== "function") {
      throw runtimeError("ProjectRuntime lifecycleStore is not configured.");
    }
    if (typeof this.#projectId !== "string" || !this.#projectId) throw runtimeError("ProjectRuntime projectId is not configured.");
    if (typeof runId !== "string" || !runId) throw runtimeError("runId is required.");
    if (!Number.isSafeInteger(expectedStateRevision) || expectedStateRevision < 1) throw runtimeError("expectedStateRevision must be a positive integer.");
    const state = await this.#lifecycleStore.getRunState(this.#projectId, runId);
    if (!state) throw runtimeError(`Project run ${runId} does not exist.`);
    if (state.stateRevision !== expectedStateRevision) {
      const error = new Error(`ProjectRunState revision conflict: expected ${expectedStateRevision}, actual ${state.stateRevision}.`);
      error.code = "PROJECT_STORE_REVISION_CONFLICT";
      throw error;
    }
    return state;
  }

  #reducerContext() {
    return {at: this.#now(), createId: this.#createId};
  }

  async #commitReduced(reduced,expectedLifecycleRevision,beforeCommit) {
    let committed = null;
    for (const transition of reduced.transitions) committed = await this.#lifecycleStore.commitRunTransition({...transition,...(expectedLifecycleRevision!==undefined?{expectedLifecycleRevision}:{}),...(beforeCommit?{beforeCommit}:{})});
    return {...reduced, committed};
  }

  #writeDocument(kind, authority, request, context) {
    return this.#boundary.commitDocument({...request, kind, authority}, context);
  }
}

module.exports = {ProjectRuntime};
