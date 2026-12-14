"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const {invariant} = require("../multi-project/errors");

function safeId(value, label = "id") {
  invariant(typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(value) && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/iu.test(value),
    "CONTENT_INVALID_ID", `${label} is invalid.`);
  return value;
}

// Canonical JSON is for backend identity, never an additional model form.
function canonical(value, depth = 0) {
  invariant(depth <= 64, "CONTENT_INVALID_DATA", "Content metadata is too deeply nested.");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    invariant(Number.isFinite(value), "CONTENT_INVALID_DATA", "A finite JSON number is required.");
    return value;
  }
  if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1));
  invariant(value && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value)),
    "CONTENT_INVALID_DATA", "Content metadata must be JSON data.");
  const result = Object.create(null);
  for (const key of Object.keys(value).sort()) result[key] = canonical(value[key], depth + 1);
  return result;
}

const serialize = value => JSON.stringify(canonical(value));
const clone = value => JSON.parse(serialize(value));
const hash = value => `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;
const fingerprint = value => hash(serialize(value));
const operationIdFor = (projectId, taskId, commandId) => {
  safeId(projectId, "projectId"); safeId(taskId, "taskId"); safeId(commandId, "commandId");
  return `co-${fingerprint({projectId, taskId, commandId}).slice(7, 47)}`;
};
const RECORD_META = new Set(["id", "projectId", "schemaVersion", "revision", "createdAt", "updatedAt", "contentHash"]);
const recordData = record => Object.fromEntries(Object.entries(record).filter(([key]) => !RECORD_META.has(key)));

function revision(value) {
  invariant(Number.isSafeInteger(value) && value >= 0, "CONTENT_INVALID_REVISION", "expectedRevision is required.");
  return value;
}

function object(value, label) {
  invariant(value && !Array.isArray(value) && typeof value === "object", "CONTENT_INVALID_DATA", `${label} must be an object.`);
  return clone(value);
}

function ids(value, label) {
  invariant(Array.isArray(value), "CONTENT_INVALID_DATA", `${label} must be an array.`);
  return [...new Set(value.map(item => safeId(item, label)))];
}

const RECORDS = Object.freeze({
  tasks: {directory: "drafts/tasks", schema: "ContentTask.v1"},
  instructions: {directory: "drafts/instructions", schema: "ContentInstruction.v1"},
  layouts: {directory: "drafts/layouts", schema: "ContentLayout.v1"},
  channels: {directory: "drafts/channels", schema: "ContentChannel.v1"},
  "chat-messages": {directory: "drafts/messages", schema: "ContentMessage.v1", immutable: true},
  operations: {directory: "runtime/operations", schema: "ContentOperation.v1"},
  commands: {directory: "runtime/commands", schema: "ContentCommandReceipt.v1"},
  inputs: {directory: "runtime/inputs", schema: "ContentInputSnapshot.v1", immutable: true},
  accepted: {directory: "artifacts/accepted", schema: "ContentAcceptedSet.v1", immutable: true},
  "prompt-pins": {directory: "artifacts/prompt-pins", schema: "ContentPromptPin.v1", immutable: true},
  "catalog-pages": {directory: "catalog/pages", schema: "ContentCatalogPage.v1", immutable: true},
  catalog: {directory: "catalog/head", schema: "ContentCatalog.v1"}
});

function recordPath(root, kind, id) {
  invariant(Object.hasOwn(RECORDS, kind), "CONTENT_RECORD_KIND", "Unknown content record kind.");
  return path.join(root, RECORDS[kind].directory, safeId(id), "record.json");
}

function validatePayload(kind, value) {
  object(value, "record payload");
  const check = (ok, message) => invariant(ok, "CONTENT_RECORD_CORRUPT", message);
  if (kind === "prompt-pins") {
    check(require("./roles").ROLES.includes(value.role) && value.promptId === `project-content.${value.role}.v1`,"Prompt pin role is invalid.");
    check(Number.isSafeInteger(value.selectedRevision) && value.selectedRevision > 0 && typeof value.body === "string" && value.body.trim() && value.bodyHash === hash(value.body),"Pinned role instruction text is incomplete or changed.");
  }
  if (kind === "channels" || kind === "chat-messages") {
    safeId(value.taskId);
    const role=kind === "channels" ? value.role : value.channelRole;
    check(require("./roles").ROLES.includes(role) && role !== "executor","Content conversation role is invalid.");
    if (kind === "channels") {
      check(Array.isArray(value.messageIds) && new Set(value.messageIds).size === value.messageIds.length,"Conversation repeats a message reference.");
      for(const id of value.messageIds)safeId(typeof id==='string'&&id.startsWith('native:')?id.slice(7):id);
      if(value.threadId !== null)safeId(value.threadId,"threadId");
      if(value.workspaceOperationId!==undefined){safeId(value.workspaceOperationId);check(Boolean(value.threadId),"Native workspace needs its exact channel thread.");}
      if(value.workspaceInvocationId!==undefined){safeId(value.workspaceInvocationId);check(Boolean(value.workspaceOperationId),"Workspace invocation needs its original operation.");}
      if(value.workspaceReceiptRef!==undefined)check(value.workspaceInvocationId && value.workspaceReceiptRef.fileId===`turn-${value.workspaceInvocationId}` && /^sha256:[a-f0-9]{64}$/u.test(value.workspaceReceiptRef.hash),"Workspace receipt needs its exact invocation and hash.");
      if(value.appliedInstructionHash!==undefined)check(value.threadId && /^sha256:[a-f0-9]{64}$/u.test(value.appliedInstructionHash),"Channel instruction delivery is incomplete.");
    } else {
      safeId(value.clientRequestId);
      check(["user","assistant","system"].includes(value.speaker) && typeof value.text === "string" && value.text.trim() && Array.isArray(value.attachments),"Conversation message is incomplete.");
    }
  }
  if (kind === "commands") {
    const receipt = object(value.receipt, "command receipt");
    if (receipt.kind === "metadata") {
      safeId(receipt.taskId); safeId(receipt.id);
      check(["tasks", "instructions", "layouts"].includes(receipt.recordKind) && ["prepared", "acknowledged"].includes(receipt.state) && Number.isSafeInteger(receipt.resultRevision) && receipt.resultRevision > 0,
        "Metadata receipt target/state is incomplete.");
      check(/^sha256:[0-9a-f]{64}$/u.test(receipt.requestHash) && /^sha256:[0-9a-f]{64}$/u.test(receipt.resultHash), "Metadata receipt fingerprints are invalid.");
    } else {
      check(receipt.schemaVersion === 1 && ["prepared", "referenced", "rejected", "acknowledged"].includes(receipt.state), "Native command receipt is incomplete.");
      safeId(receipt.projectId); safeId(receipt.commandId);
      check(receipt.ownerId === receipt.commandId && typeof receipt.sourceRoot === "string" && /^sha256:[0-9a-f]{64}$/u.test(receipt.fingerprint), "Native command ownership is incomplete.");
      if(receipt.nativeRef?.kind === 'content-native-mailbox'){
        const ref=receipt.nativeRef, executor=ref.role==='executor';
        for(const key of ['taskId','operationId','threadId','messageId'])safeId(ref[key]);
        check(ref.projectId===receipt.projectId&&ref.messageId===receipt.commandId&&require('./roles').ROLES.includes(ref.role),'Native message command address is inconsistent.');
        check(path.isAbsolute(ref.projectRoot||'')&&path.isAbsolute(ref.nativeCwd||'')&&/^sha256:[a-f0-9]{64}$/u.test(ref.inputHash)&&/^sha256:[a-f0-9]{64}$/u.test(ref.payloadHash),'Native message source/input identity is incomplete.');
        check(ref.owner?.role===ref.role&&typeof ref.owner.ownerId==='string'&&ref.owner.ownerId.length>0,'Native message owner is incomplete.');safeId(ref.owner.taskId);
        if(executor){
          for(const key of ['runId','workItemId','handoffId'])safeId(ref[key]);
          check(ref.owner.kind==='project-workflow'&&/^sha256:[a-f0-9]{64}$/u.test(ref.parentHash),'Native message child requires its immutable parent proof.');
        }else{
          safeId(ref.invocationId);check(ref.owner.kind==='project-content'&&ref.owner.taskId===ref.taskId&&ref.owner.ownerId===`${ref.projectId}:${ref.taskId}`,'Native message local owner is inconsistent.');
        }
        if(receipt.ack)check(receipt.ack.commandId===receipt.commandId&&receipt.ack.messageId===ref.messageId&&receipt.ack.taskId===ref.taskId&&fingerprint(receipt.ack.nativeRef)===fingerprint(ref)&&receipt.ack.state==='queued'&&receipt.ack.applied===false&&receipt.ack.modelCompleted===false,'Native message ACK cannot claim a new operation or model completion.');
      }else{
        check(receipt.nativeRef?.operationId === operationIdFor(receipt.projectId, receipt.nativeRef?.taskId, receipt.commandId), "Native command reference is inconsistent.");
      }
      if (receipt.ack && receipt.nativeRef?.kind !== 'content-native-mailbox') {
        safeId(receipt.ack.jobId, "ACK jobId");
        check(receipt.ack.operationId === receipt.nativeRef.operationId && Number.isSafeInteger(receipt.ack.revision) && receipt.ack.revision > 0 && ["waiting", "active", "stopping", "unconfirmed", "completed", "cancelled", "error"].includes(receipt.ack.state), "Native ACK refers to another operation.");
      }
    }
  }
  if (kind === "tasks") {
    check(typeof value.title === "string" && Array.isArray(value.groups), "Task draft is incomplete.");
    object(value.settings, "task settings"); object(value.requirements, "task requirements");
    if(value.materialRequirements!==undefined)require('./material-requirements').validateMaterialRequirements(value.materialRequirements);
    if(value.importAssignments!==undefined)require('./import-assignments').importAssignments(value.importAssignments);
    ids(value.selectedMaterialIds, "selectedMaterialIds"); ids(value.instructionIds, "instructionIds");
    if (value.currentOperationRef !== null) safeId(value.currentOperationRef, "currentOperationRef");
  } else if (kind === "instructions") {
    safeId(value.taskId, "taskId");
    check(["literal", "instruction"].includes(value.mode) && typeof value.text === "string", "Instruction body is incomplete.");
    object(value.scope, "instruction scope");
  } else if (kind === "operations") {
    const application=value.type==='apply'||value.type==='prepare-and-apply'&&Boolean(value.applicationInputRef);
    safeId(value.taskId, "taskId"); safeId(value.commandId, "commandId");
    check(typeof value.type === "string" && ["created", "running", "waiting", "paused", "unknown", "completed", "cancelled", "failed"].includes(value.status), "Operation status is invalid.");
    check(/^sha256:[a-f0-9]{64}$/u.test(value.requestHash) && /^sha256:[a-f0-9]{64}$/u.test(value.inputHash), "Operation input identity is incomplete.");
    check(value.inputRef?.kind === "inputs", "Operation has no immutable input reference."); safeId(value.inputRef.id, "inputRef.id");
    if(value.controlRequest!==undefined)check(["pause","cancel"].includes(value.controlRequest),"Native control request is invalid.");
    if(value.applicationTransferRef!==undefined)check(application&&Object.keys(value.applicationTransferRef).length===2&&/^application-transfer-[a-f0-9]{40}$/u.test(value.applicationTransferRef.fileId)&&/^sha256:[a-f0-9]{64}$/u.test(value.applicationTransferRef.hash),'Application transfer needs its exact immutable native snapshot.');
    if(value.applicationReviewInputRefs!==undefined){check(application&&Array.isArray(value.applicationReviewInputRefs),'Application review inputs need their native apply owner.');const seen=new Set();for(const ref of value.applicationReviewInputRefs){check(ref&&Object.keys(ref).length===2&&/^application-review-input-[a-f0-9]{40}$/u.test(ref.fileId)&&/^sha256:[a-f0-9]{64}$/u.test(ref.hash)&&!seen.has(ref.fileId),'Application review input reference is malformed or repeated.');seen.add(ref.fileId);}}
    if(value.applicationInspectionRefs!==undefined){check(application&&Array.isArray(value.applicationInspectionRefs),'DOM evidence needs its native apply owner.');const seen=new Set();for(const ref of value.applicationInspectionRefs){check(ref&&Object.keys(ref).length===4&&/^application-inspection-[a-f0-9]{40}$/u.test(ref.fileId)&&/^sha256:[a-f0-9]{64}$/u.test(ref.hash)&&/^sha256:[a-f0-9]{64}$/u.test(ref.reviewInputHash)&&!seen.has(ref.fileId),'DOM evidence reference is malformed or repeated.');safeId(ref.reviewerInvocationId);seen.add(ref.fileId);}}
    if(value.applicationReviewRefs!==undefined){check(application&&Array.isArray(value.applicationReviewRefs),'Application verdicts need their native apply owner.');const seen=new Set();for(const ref of value.applicationReviewRefs){check(ref&&Object.keys(ref).length===4&&/^application-review-[a-f0-9]{40}$/u.test(ref.fileId)&&/^sha256:[a-f0-9]{64}$/u.test(ref.hash)&&/^sha256:[a-f0-9]{64}$/u.test(ref.reviewInputHash)&&!seen.has(ref.fileId),'Application verdict reference is malformed or repeated.');safeId(ref.reviewerInvocationId);seen.add(ref.fileId);}}
    if(value.applicationArtifactRefs!==undefined){check(application&&Array.isArray(value.applicationArtifactRefs),'Application snapshots need their native apply owner.');const seen=new Set();for(const ref of value.applicationArtifactRefs){check(ref&&Object.keys(ref).length===3&&['text','link','binary','manifest'].includes(ref.kind)&&new RegExp(`^application-${ref.kind}-[a-f0-9]{40}$`,'u').test(ref.fileId)&&/^sha256:[a-f0-9]{64}$/u.test(ref.hash)&&!seen.has(ref.fileId),'Application snapshot reference is malformed or repeated.');seen.add(ref.fileId);}}
    if(value.searchChoiceRefs!==undefined){check(value.type==='receive'&&value.turn?.role==='analyst'&&Array.isArray(value.searchChoiceRefs)&&value.searchChoiceRefs.length<=256,'Search choices need their bounded native analyst receive owner.');const seen=new Set();for(const ref of value.searchChoiceRefs){check(/^search-choices-[a-f0-9]{40}$/u.test(ref?.fileId||'')&&/^sha256:[a-f0-9]{64}$/u.test(ref?.hash||'')&&/^ctr-[a-f0-9]{40}$/u.test(ref?.invocationId||'')&&!seen.has(ref.fileId),'Search choice reference is malformed or repeated.');seen.add(ref.fileId);}}
    if(value.searchDecisionRef!==undefined)check(value.type==='receive'&&value.turn?.role==='analyst'&&/^search-decision-ctr-[a-f0-9]{40}$/u.test(value.searchDecisionRef?.fileId||'')&&/^sha256:[a-f0-9]{64}$/u.test(value.searchDecisionRef?.hash||''),'Search decision needs an exact native analyst receive reference.');
    if(value.findingRefs!==undefined){check(value.type==="discover"&&Array.isArray(value.findingRefs),"Finding references require their native discovery owner.");const seen=new Set();for(const ref of value.findingRefs){check(/^finding-cm-[a-f0-9]{40}$/u.test(ref?.fileId)&&/^sha256:[a-f0-9]{64}$/u.test(ref?.hash)&&!seen.has(ref.fileId),"Native finding reference is incomplete or duplicated.");seen.add(ref.fileId);}}
    if(value.preparationBoundaryRef!==undefined)check(value.type==='prepare-and-apply'&&Object.keys(value.preparationBoundaryRef).length===2&&value.preparationBoundaryRef.fileId===`preparation-${value.inputRef.id}`&&/^sha256:[a-f0-9]{64}$/u.test(value.preparationBoundaryRef.hash),'A whole reviewed preparation boundary belongs only to its full-cycle owner.');
    if(value.pairedAcceptanceRef!==undefined)check(value.type==='prepare-and-apply'&&Boolean(value.preparationBoundaryRef)&&Object.keys(value.pairedAcceptanceRef).length===2&&value.pairedAcceptanceRef.acceptedSetRef?.kind==='accepted'&&Object.keys(value.pairedAcceptanceRef.acceptedSetRef).length===2&&safeId(value.pairedAcceptanceRef.acceptedSetRef.id)&&/^sha256:[a-f0-9]{64}$/u.test(value.pairedAcceptanceRef.acceptedSetHash),'Paired acceptance needs one exact reviewed selected version.');
    if(value.applicationInputRef!==undefined)check(value.type==='prepare-and-apply'&&Boolean(value.preparationBoundaryRef)&&Boolean(value.pairedAcceptanceRef)&&Object.keys(value.applicationInputRef).length===2&&value.applicationInputRef.fileId===`application-input-${value.inputRef.id}`&&/^sha256:[a-f0-9]{64}$/u.test(value.applicationInputRef.hash),'Derived application requires its exact reviewed and accepted full-cycle input.');
    if(value.preparedRefs!==undefined){check(["prepare","prepare-and-apply"].includes(value.type)&&Array.isArray(value.preparedRefs),"Prepared references require their native preparation owner.");const seen=new Set();for(const ref of value.preparedRefs){check(/^pj-[a-f0-9]{40}$/u.test(ref?.jobId)&&/^prepared-[a-f0-9]{40}$/u.test(ref?.fileId)&&/^sha256:[a-f0-9]{64}$/u.test(ref?.hash)&&/^sha256:[a-f0-9]{64}$/u.test(ref?.contentHash)&&!seen.has(ref.jobId),"Native prepared reference is incomplete or duplicated.");seen.add(ref.jobId);}}
    if(value.preparedReviewRef!==undefined)check(["prepare","prepare-and-apply"].includes(value.type)&&/^prepared-review-[a-f0-9]{40}$/u.test(value.preparedReviewRef?.fileId)&&/^sha256:[a-f0-9]{64}$/u.test(value.preparedReviewRef?.hash),"Prepared review reference needs its native preparation owner.");
    if(value.materialReviewRefs!==undefined){check(["prepare","prepare-and-apply"].includes(value.type)&&Array.isArray(value.materialReviewRefs),"Material review references require their native preparation owner.");const seen=new Set();for(const ref of value.materialReviewRefs){check(/^material-review-[a-f0-9]{40}$/u.test(ref?.fileId)&&/^sha256:[a-f0-9]{64}$/u.test(ref?.hash)&&/^sha256:[a-f0-9]{64}$/u.test(ref?.reviewInputHash)&&!seen.has(ref.fileId),"Material review reference is incomplete or duplicated.");safeId(ref.reviewerInvocationId);seen.add(ref.fileId);}}
    if(value.receivedItems!==undefined){check(value.type==='receive'&&Array.isArray(value.receivedItems)&&value.receivedItems.length<=100,'Received materials need their native non-model owner.');for(const [index,item]of value.receivedItems.entries()){
      check(item.index===index&&item.origin==='found'&&/^sha256:[a-f0-9]{64}$/u.test(item.receiveRef?.hash),'Received identity/order is incomplete.');
      if(item.source?.method==='link')check(item.receiveRef.fileId===`receive-link-${index}`&&!Object.hasOwn(item,'capture')&&!Object.hasOwn(item,'asset')&&item.file&&Object.keys(item.file).every(k=>['type','title','usage'].includes(k))&&item.link?.available===true&&item.link.downloaded===false&&item.link.evidence?.schemaVersion==='ContentReceiveLinkEvidence.v1'&&item.link.evidence.requestedUrl===item.source.url&&item.link.evidence.downloaded===false&&item.link.evidence.formatValidated===false&&item.link.evidence.semanticReviewed===false,'External link cannot claim a downloaded copy.');
      else check(item.receiveRef.fileId===`receive-file-${index}`&&item.capture?.operationId===value.inputRef.id&&item.capture.inputHash===value.inputHash&&item.asset?.captureHash===fingerprint(item.capture)&&item.asset.hash===item.capture.hash&&item.asset.byteLength===item.capture.byteLength,'Received copy identity/order is incomplete.');
    }}
    if(value.receiveAssignmentsRef!==undefined)check(value.type==='receive'&&['receive-assignment-ack','receive-cancel-assignment-ack'].includes(value.receiveAssignmentsRef?.fileId)&&/^sha256:[a-f0-9]{64}$/u.test(value.receiveAssignmentsRef.hash)&&/^sha256:[a-f0-9]{64}$/u.test(value.receiveAssignmentsRef.resultHash)&&(!value.resultRef||value.receiveAssignmentsRef.resultHash===value.resultRef.hash),'Automatic receive assignment needs its exact native whole result.');
    if(value.importCaptureRefs!==undefined){check(value.type==="import"&&Array.isArray(value.importCaptureRefs)&&value.importCaptureRefs.length<=100,"Import captures require their native local-copy owner.");for(const [index,ref]of value.importCaptureRefs.entries())check(ref.fileId===`import-capture-${index}`&&/^sha256:[a-f0-9]{64}$/u.test(ref.hash),"Import capture identity/order is incomplete.");}
    if(value.importedItems!==undefined){check(value.type==="import"&&Array.isArray(value.importedItems)&&value.importedItems.length<=(value.importCaptureRefs?.length||0),"Imported copies require their frozen native captures.");for(const [index,item]of value.importedItems.entries())check(item.index===index&&item.capture?.operationId===value.inputRef.id&&item.capture.inputHash===value.inputHash&&fingerprint(item.capture)===value.importCaptureRefs[index].hash&&item.asset?.captureHash===fingerprint(item.capture)&&item.asset.hash===item.capture.hash&&item.asset.byteLength===item.capture.byteLength,"Imported copy identity/order is incomplete.");}
    if(value.resultRef!==undefined)check(["discuss","discover","evaluate","prepare","prepare-and-apply","apply","import","receive"].includes(value.type) && (value.type!=="prepare-and-apply"||value.resultRef.state==="cancelled"||Boolean(value.applicationInputRef)) && value.resultRef.fileId===`cycle-${value.inputRef.id}` && /^sha256:[a-f0-9]{64}$/u.test(value.resultRef.hash) && ["completed","cancelled"].includes(value.resultRef.state) && value.status===value.resultRef.state,"Final native content result reference is incomplete.");
    if(value.turn!==undefined) {
      const turn=object(value.turn,"native turn");safeId(turn.id);
      if(turn.reviewInputRef!==undefined)check(application&&turn.role==='implementation-reviewer'&&Object.keys(turn.reviewInputRef).length===2&&/^application-review-input-[a-f0-9]{40}$/u.test(turn.reviewInputRef.fileId)&&/^sha256:[a-f0-9]{64}$/u.test(turn.reviewInputRef.hash)&&value.applicationReviewInputRefs?.some(ref=>fingerprint(ref)===fingerprint(turn.reviewInputRef)),'Native implementation reviewer needs its exact published input.');
      check(Number.isSafeInteger(turn.sequence) && turn.sequence>0 && require("./roles").ROLES.includes(turn.role) && turn.role!=="executor","Native turn role/sequence is invalid.");
      if(turn.afterTurnId!==null)safeId(turn.afterTurnId);
      check((turn.sequence===1)===(turn.afterTurnId===null) && typeof turn.threadCreating==="boolean" && typeof turn.startRequested==="boolean","Native invocation checkpoints are incomplete.");
      check(turn.promptRef?.kind==="prompt-pins" && turn.promptRef.role===turn.role && /^sha256:[a-f0-9]{64}$/u.test(turn.promptRef.hash),"Native turn prompt reference is incomplete.");safeId(turn.promptRef.id);
      if(turn.threadId!==null)safeId(turn.threadId);
      if(turn.turnId!==null)safeId(turn.turnId);
      if(turn.admissionRef!==undefined) {
        const admitted=turn.admissionRef;safeId(admitted.leaseId);
        check(admitted.ownerType==="auxiliary" && typeof admitted.ownerId==="string" && admitted.ownerId.length>0 && typeof admitted.commandId==="string" && admitted.commandId.length>0,"Native turn model owner is incomplete.");
      }
      check((!turn.startRequested || turn.threadId) && (!turn.turnId || turn.startRequested),"Native turn dispatch checkpoints are inconsistent.");
      if(turn.receiptRef!==null) {
        check(turn.receiptRef.fileId===`turn-${turn.id}` && /^sha256:[a-f0-9]{64}$/u.test(turn.receiptRef.hash) && (turn.receiptRef.nativeStatus==="not-started" ? !turn.turnId && (turn.admissionRef && (!turn.threadCreating || turn.threadId) || !turn.admissionRef && !turn.threadCreating && !turn.startRequested && (!turn.threadId || turn.sequence>1 && turn.afterTurnId)) : turn.threadId && turn.turnId && ["completed","interrupted","failed"].includes(turn.receiptRef.nativeStatus)),"Native terminal reference is incomplete.");
      }
    }
    if (value.handoffs !== undefined) {
      check(Array.isArray(value.handoffs), "Native handoffs must be a reference list.");
      const handoffs = new Set(), tasks = new Set(), commands = new Set();
      for (const handoff of value.handoffs) {
        object(handoff, "handoff"); safeId(handoff.handoffId); safeId(handoff.childTaskId); safeId(handoff.transferCommandId);
        check(!handoffs.has(handoff.handoffId) && !tasks.has(handoff.childTaskId) && !commands.has(handoff.transferCommandId), "Native handoff identities are repeated.");
        handoffs.add(handoff.handoffId); tasks.add(handoff.childTaskId); commands.add(handoff.transferCommandId);
        require("../project-workflow/authoritative-records").validateRunPolicySnapshot(handoff.childPolicy);
        if(handoff.correctionReviewRef!==undefined)check(application&&handoff.correctionReviewRef&&Object.keys(handoff.correctionReviewRef).length===4&&/^application-review-[a-f0-9]{40}$/u.test(handoff.correctionReviewRef.fileId)&&/^sha256:[a-f0-9]{64}$/u.test(handoff.correctionReviewRef.hash)&&value.applicationReviewRefs?.some(ref=>fingerprint(ref)===fingerprint(handoff.correctionReviewRef)),'Correction needs its immutable independent application verdict.');
        if(handoff.baselineRef!==undefined){
          object(handoff.baselineRef,"native baseline reference");
          check(Object.keys(handoff.baselineRef).every(key=>["revision","fingerprint"].includes(key))&&Number.isSafeInteger(handoff.baselineRef.revision)&&handoff.baselineRef.revision>=0&&typeof handoff.baselineRef.fingerprint==="string"&&handoff.baselineRef.fingerprint.trim()&&handoff.baselineRef.fingerprint.length<=256,"Native handoff baseline is incomplete.");
        }
        check(handoff.acceptedSetRef?.kind === "accepted" && /^sha256:[a-f0-9]{64}$/u.test(handoff.acceptedSetHash), "Native handoff accepted set is incomplete."); safeId(handoff.acceptedSetRef.id);
        if (handoff.native !== undefined) {
          object(handoff.native, "native transfer binding"); safeId(handoff.native.runId);
          check(Number.isSafeInteger(handoff.native.transferRevision) && handoff.native.transferRevision > 0
            && typeof handoff.native.taskSnapshotRef === "string" && handoff.native.taskSnapshotRef.length > 0
            && [handoff.native.commandHash, handoff.native.taskSnapshotHash].every(hash => /^sha256:[a-f0-9]{64}$/u.test(hash)), "Native handoff binding is incomplete.");
        }
      }
    }
  } else if (kind === "inputs") {
    object(value.request, "request"); object(value.taskSnapshot, "taskSnapshot");
    check(Array.isArray(value.instructions) && value.requestHash === fingerprint(value.request), "Frozen request is incomplete.");
    if(value.application!==undefined){
      check(value.request.type==='apply'&&value.instructions.length===0,'Accepted application cannot be substituted for another operation or draft instructions.');
      require('./application-input').validateApplicationInput(value.application,{projectId:value.request.projectId,taskId:value.taskSnapshot.id});
      check(value.taskSnapshot.projectId===value.request.projectId&&value.request.taskId===value.taskSnapshot.id&&fingerprint(value.request.payload.acceptedSetRef)===fingerprint(value.application.acceptedSetRef)&&value.request.payload.acceptedSetHash===value.application.acceptedSetHash,'Application request must retain its exact accepted snapshot reference.');
    }
    if(value.roleAssignments !== undefined) {
      object(value.roleAssignments,"role assignments");
      for(const [role,assignment] of Object.entries(value.roleAssignments)) {
        check(require("./roles").ROLES.includes(role),"Assigned content role is invalid.");
        const ref=assignment?.promptRef;
        check(ref?.kind==="prompt-pins" && ref.role===role && /^sha256:[a-f0-9]{64}$/u.test(ref.hash) && /^sha256:[a-f0-9]{64}$/u.test(ref.bodyHash),"Assigned prompt reference is incomplete.");safeId(ref.id);
        check(typeof assignment.modelId==="string" && assignment.modelId.trim() && typeof assignment.reasoningEffort==="string" && assignment.reasoningEffort.trim(),"Assigned model selection is incomplete.");
      }
    }
    if(require('./receiving-plan').isSearchReceiving(value.receiving)){const receiving=require('./search-receive-plan').searchReceiveRequest(value.receiving);check(value.request.type==='receive'&&value.request.binding?.requiresModel===true&&Object.keys(value.roleAssignments||{}).length===1&&Boolean(value.roleAssignments.analyst)&&fingerprint(receiving)===fingerprint(require('./search-receive-plan').searchReceiveRequest(value.request.payload)),'Automatic search needs its frozen request and own captured analyst, not a hidden non-model invocation.');require('./receive-request').validateReceiveTargets({items:receiving.searches},value.taskSnapshot,value.instructions);}
  } else if (kind === "catalog") {
    check(Array.isArray(value.pages) && Number.isSafeInteger(value.total) && value.total >= 0, "Catalog page list is invalid.");
    let total = 0; const pageIds = new Set();
    for (const ref of value.pages) {
      safeId(ref.id, "page id");
      check(!pageIds.has(ref.id), "Catalog repeats the same page identity."); pageIds.add(ref.id);
      check(Number.isSafeInteger(ref.count) && ref.count >= 1 && ref.count <= 500 && /^sha256:[a-f0-9]{64}$/u.test(ref.hash), "Catalog page reference is invalid.");
      total += ref.count;
    }
    check(total === value.total, "Catalog total differs from its published page list."); object(value.coverage, "coverage");
  } else if (kind === "catalog-pages") {
    check(Array.isArray(value.materials) && value.materials.length >= 1 && value.materials.length <= 500, "Catalog page size is invalid.");
    for (const material of value.materials) { object(material, "material"); safeId(material.materialId, "materialId"); }
  }
}

module.exports = {safeId, serialize, clone, hash, fingerprint, revision, object, ids, RECORDS, RECORD_META, recordData, validatePayload, operationIdFor, recordPath};
