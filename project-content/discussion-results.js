"use strict";
const {AtomicJsonStore}=require("../multi-project/atomic-json-store");
const {invariant}=require("../multi-project/errors");
const {fingerprint,recordData,serialize}=require("./contracts");

// Final proof for the source-free discussion operation only. Preparation,
// accepted material sets and linked Workflow have their own whole-cycle proof.
class ContentDiscussionResults {
  constructor({adapter,receipts,admission,confirmLocalStopped=()=>false}) {Object.assign(this,{adapter,receipts,admission,confirmLocalStopped});this.store=adapter.service.store;}
  settled(ref) {
    const pending=this.admission.snapshot().requests.some(value=>value.projectId===ref.projectId && value.requiresModel && value.resourceParent?.parentOwnerType===ref.ownerType && value.resourceParent?.parentOwnerId===ref.ownerId && (["running","pausing","unconfirmed"].includes(value.status)||value.status.startsWith("queued")));
    invariant(!pending,"CONTENT_NATIVE_UNCONFIRMED","A discussion result cannot release an unsettled native model owner.");
  }
  async validate(ref,operation,value) {
    invariant(operation.type==="discuss" && value?.schemaVersion==="ContentDiscussionResult.v1" && value.projectId===ref.projectId && value.taskId===operation.taskId && value.operationId===operation.id && value.inputHash===operation.inputHash && ["completed","cancelled"].includes(value.state),"CONTENT_CYCLE_RESULT_CHANGED","Discussion result belongs to another operation/input.");
    if(value.nativeNotDispatched===true) {
      // Transport persists its invocation BEFORE acquiring admission or any
      // RPC. This stored local stop proof is only for that preceding boundary.
      invariant(value.state==="cancelled" && value.controlAction==="cancel" && !operation.turn && value.invocationId===null && value.nativeReceiptRef===null && !this.admission.snapshot().requests.some(request=>request.projectId===ref.projectId && request.requiresModel && request.resourceParent?.parentOwnerType===ref.ownerType && request.resourceParent?.parentOwnerId===ref.ownerId),"CONTENT_CYCLE_RESULT_INVALID","Before-invocation cancellation cannot cover an admitted or dispatched turn.");
    } else {
      invariant(operation.turn?.receiptRef && value.invocationId===operation.turn.id && fingerprint(value.nativeReceiptRef)===fingerprint(operation.turn.receiptRef),"CONTENT_CYCLE_RESULT_CHANGED","Discussion result belongs to another invocation.");
      const receipt=await this.receipts.readReceipt(ref,operation);
      invariant(receipt.role===require("./discussion-role").discussionRole((await this.adapter.read(ref,{verifyRuntime:false})).input.request.payload) && (value.state==="cancelled" ? value.controlAction==="cancel" : receipt.native.status==="completed" && require("./discussion-role").discussionComplete(receipt.role,receipt.result?.structuredOutput)),"CONTENT_CYCLE_RESULT_INVALID","Native terminal alone is not a completed worker result.");
    }
    if(operation.resultRef)invariant(operation.resultRef.fileId===`cycle-${operation.id}` && operation.resultRef.hash===fingerprint(value) && operation.resultRef.state===value.state,"CONTENT_CYCLE_RESULT_CHANGED","Operation points to a different final discussion result.");
    this.settled(ref);return value;
  }
  async read(ref,{required=false}={}) {
    const {operation}=await this.adapter.read(ref,{verifyRuntime:false}),file=await this.store.operationArtifactPath(ref.projectId,operation.id,`cycle-${operation.id}`,{section:"receipts"}),value=await new AtomicJsonStore({filePath:file}).read(null);
    invariant(value || !required && !operation.resultRef,"CONTENT_CYCLE_RESULT_CHANGED","A linked final result is missing; do not treat it as stopped/completed.");
    return value?this.validate(ref,operation,value):null;
  }
  async publish(ref,{state,lease,notStarted=false}) {
    invariant(["completed","cancelled"].includes(state),"CONTENT_CYCLE_RESULT_INVALID","Unsupported discussion terminal result.");
    const saved=await this.adapter.read(ref,{verifyRuntime:false});this.receipts.ownership(ref,saved.binding,lease);
    return this.store.withProject(ref.projectId,async records=>{
      this.receipts.ownership(ref,saved.binding,lease);
      const operation=await records.read("operations",ref.ownerId);
      invariant(operation.type==="discuss","CONTENT_CYCLE_RESULT_INVALID","Discussion terminal proof cannot finish preparation or application.");
      const file=await this.store.operationArtifactPath(ref.projectId,operation.id,`cycle-${operation.id}`,{section:"receipts"}),json=new AtomicJsonStore({filePath:file});let value=await json.read(null);
      // A committed immutable decision wins a lost link ACK. A later control
      // cannot rewrite it; repair the same decision before any new invocation.
      if(!value) {
        invariant(state==="cancelled" ? operation.controlRequest==="cancel" : !operation.controlRequest,"CONTENT_CONTROL_PENDING","Pending pause/cancel cannot be overwritten by a worker complete.");
        if(notStarted)invariant(state==="cancelled" && this.confirmLocalStopped(ref)===true,"CONTENT_NATIVE_STOP_REQUIRED","Before-invocation cancellation needs the stopped native local owner, not a missing file alone.");
        value={schemaVersion:"ContentDiscussionResult.v1",projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,inputHash:operation.inputHash,state,controlAction:state==="cancelled"?"cancel":null,invocationId:operation.turn?.id||null,nativeReceiptRef:operation.turn?.receiptRef||null,...(notStarted?{nativeNotDispatched:true}:{})};
        await this.validate(ref,operation,value);
        invariant(Buffer.byteLength(serialize(value))<=this.store.maxRecordBytes,"CONTENT_RECORD_TOO_LARGE","Discussion result must contain references, not unbounded content.");
        this.receipts.ownership(ref,saved.binding,lease);await json.write(value);
      }
      await this.validate(ref,operation,value);await this.store.operationArtifactPath(ref.projectId,operation.id,`cycle-${operation.id}`,{section:"receipts"});
      invariant(fingerprint(await json.read(null))===fingerprint(value),"CONTENT_CYCLE_RESULT_CHANGED","Final result must be read back before linking.");
      this.receipts.ownership(ref,saved.binding,lease);
      const resultRef={fileId:`cycle-${operation.id}`,hash:fingerprint(value),state:value.state};
      if(!operation.resultRef)await records.save("operations",operation.id,{...recordData(operation),status:value.state,resultRef},operation.revision);
      return value;
    });
  }
  async observe(ref) {
    try {
      const value=await this.read(ref);if(!value)return null;
      const {operation}=await this.adapter.read(ref,{verifyRuntime:false}),terminal=Boolean(operation.resultRef && operation.status===value.state);
      return {effectStopped:true,effectActive:false,unknown:false,resumeSafe:!terminal,resumeRequired:!terminal,cycleTerminal:terminal};
    } catch(error){return {effectStopped:false,effectActive:false,unknown:true,resumeSafe:false,cycleTerminal:false,nativeError:error.code||"CONTENT_CYCLE_RESULT_FAILED"};}
  }
}
module.exports={ContentDiscussionResults};
