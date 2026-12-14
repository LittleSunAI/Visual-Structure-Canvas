"use strict";
const path=require("node:path");
const {AtomicJsonStore}=require("../multi-project/atomic-json-store"),{invariant}=require("../multi-project/errors");
const {fingerprint,serialize}=require("./contracts"),{evaluationRequest}=require("./evaluation-request"),{validateDiscoveryPublication}=require("./discovery-tools");

// Native report only, with no catalog mutation, plan creation or acceptance.
// The existing worker and full-cycle result gate own controls and recovery.
class ContentEvaluationReport {
  constructor({adapter,receipts,admission}){Object.assign(this,{adapter,receipts,admission});this.store=adapter.service.store;}
  settled(ref){invariant(!this.admission.snapshot().requests.some(r=>r.projectId===ref.projectId&&r.requiresModel&&r.resourceParent?.parentOwnerType===ref.ownerType&&r.resourceParent?.parentOwnerId===ref.ownerId&&(["running","pausing","unconfirmed"].includes(r.status)||r.status.startsWith("queued"))),"CONTENT_NATIVE_UNCONFIRMED","Evaluation waits for every native model/host IO effect to settle.");}
  async validate(ref,saved,value){
    const {operation,input,binding}=saved,{contentHash,...body}=value;
    invariant(operation.type==="evaluate"&&value.schemaVersion==="ContentEvaluationReport.v1"&&contentHash===fingerprint(body)&&value.projectId===ref.projectId&&value.taskId===operation.taskId&&value.operationId===operation.id&&value.inputHash===operation.inputHash&&fingerprint(value.request)===fingerprint(evaluationRequest(input.request.payload))&&fingerprint(value.nativeReceiptRef)===fingerprint(operation.turn?.receiptRef)&&value.semanticComplete===false&&value.materialsAccepted===false&&value.applied===false,"CONTENT_EVALUATION_REPORT_CHANGED","Evaluation report belongs to another input or native result.");
    const receipt=await this.receipts.readReceipt(ref,operation);
    invariant(receipt.role==="analyst"&&receipt.native.status==="completed"&&receipt.result?.structuredOutput?.outcome==="complete"&&typeof receipt.result.structuredOutput.summary==="string"&&receipt.result.structuredOutput.summary.trim()&&value.text===receipt.result.structuredOutput.summary,"CONTENT_WORKER_RESULT_INVALID","The report is the exact completed analyst summary, not a fabricated reviewer pass.");
    const root=path.join(binding.artifactRoot,`analysis-${operation.inputHash.slice(7)}`),manifest=await require("./analysis-snapshot").readPublishedAnalysisManifest(root,()=>this.settled(ref));
    invariant(fingerprint(manifest.selection||null)===fingerprint(input.evaluationSelection?require("./evaluation-selection").selectionManifest(input.evaluationSelection):null),"CONTENT_EVALUATION_REPORT_CHANGED","Evaluation report cannot widen or replace its frozen material selection.");
    invariant(value.snapshotRef?.manifestHash===fingerprint(manifest)&&manifest.inputHash===operation.inputHash&&manifest.scopeKey===fingerprint(binding.sourceRoot)&&value.snapshotRef.sourceFingerprint===manifest.sourceFingerprint&&fingerprint(value.analysisTypes)===fingerprint(manifest.analysisTypes)&&fingerprint(value.coverage)===fingerprint(manifest.coverage),"CONTENT_EVALUATION_REPORT_CHANGED","Evaluation lost its immutable analysis identity or mechanical coverage.");
    this.settled(ref);return value;
  }
  async read(ref){
    const saved=await this.adapter.read(ref,{verifyRuntime:false}),file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,"evaluation-report",{section:"receipts"}),value=await new AtomicJsonStore({filePath:file}).read(null);
    return value?this.validate(ref,saved,value):null;
  }
  async publish(ref,prepared,permit,{signal=null}={}){
    const saved=await this.adapter.read(ref),{operation,binding}=saved;validateDiscoveryPublication(saved,prepared);
    invariant(operation.type==="evaluate","CONTENT_EVALUATION_REPORT_CHANGED","Evaluation cannot publish discovery or prepare results.");
    const owner=()=>{invariant(!signal?.aborted,"OPERATION_STOPPED","Evaluation report was stopped.");const lease=permit.validate(binding.claims,{requiresModel:false});invariant(lease?.projectId===ref.projectId&&lease.ownerType===ref.ownerType&&lease.ownerId===ref.ownerId,"TARGET_MISMATCH","Report belongs to another full-cycle owner.");this.settled(ref);};
    const check=async()=>{owner();const live=await this.adapter.read(ref);invariant(live.operation.status==="running"&&!live.operation.controlRequest&&!live.operation.resultRef&&live.operation.inputHash===operation.inputHash&&live.operation.turn?.id===operation.turn?.id&&(await this.store.read(ref.projectId,"tasks",operation.taskId))?.currentOperationRef===operation.id,"CONTENT_ROLE_NOT_RUNNING","Report lost its current native task/operation.");owner();};
    await check();const prior=await this.read(ref);if(prior)return prior;
    const receipt=await this.receipts.readReceipt(ref,operation);await prepared.capture.verify();await check();
    const body={schemaVersion:"ContentEvaluationReport.v1",projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,inputHash:operation.inputHash,request:evaluationRequest(saved.input.request.payload),nativeReceiptRef:operation.turn.receiptRef,text:receipt.result?.structuredOutput?.summary||"",snapshotRef:{manifestHash:prepared.publication.manifestHash,sourceFingerprint:prepared.publication.manifest.sourceFingerprint},analysisTypes:prepared.publication.manifest.analysisTypes,coverage:prepared.publication.manifest.coverage,semanticComplete:false,materialsAccepted:false,applied:false};
    const value={...body,contentHash:fingerprint(body)};await this.validate(ref,saved,value);invariant(Buffer.byteLength(serialize(value))<=this.store.maxRecordBytes,"CONTENT_RECORD_TOO_LARGE","An evaluation report exceeds its native record bound.");
    const file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,"evaluation-report",{section:"receipts"}),json=new AtomicJsonStore({filePath:file});
    await this.store.withProject(ref.projectId,async records=>{owner();const op=await records.read("operations",operation.id),task=await records.read("tasks",operation.taskId);invariant(op.status==="running"&&!op.controlRequest&&!op.resultRef&&op.inputHash===operation.inputHash&&op.turn?.id===operation.turn?.id&&task.currentOperationRef===op.id,"CONTENT_ROLE_NOT_RUNNING","Report head changed before its immutable commit.");const old=await json.read(null);invariant(!old||fingerprint(old)===fingerprint(value),"CONTENT_EVALUATION_REPORT_CHANGED","A report cannot be overwritten by another decision.");owner();if(!old)await json.write(value);});
    // File commit wins lost ACK/control recovery. The separate whole result
    // must link it before the common queue can release the full-cycle owner.
    const confirmed=await this.read(ref);invariant(confirmed&&fingerprint(confirmed)===fingerprint(value),"CONTENT_EVALUATION_REPORT_CHANGED","Read back the immutable evaluation report before ACK.");return confirmed;
  }
}
module.exports={ContentEvaluationReport};
