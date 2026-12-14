"use strict";
const {AtomicJsonStore}=require("../multi-project/atomic-json-store");
const {invariant}=require("../multi-project/errors");
const {fingerprint,recordData,serialize}=require("./contracts");

// Whole discovery proof: a settled analyst plus the immutable catalog commit.
// This proves neither material acceptance nor application. The common owner
// remains held until the durable result is read back and linked by native CAS.
class ContentDiscoveryResults {
  constructor({adapter,receipts,admission,publication,confirmLocalStopped=()=>false,evaluation=false}){Object.assign(this,{adapter,receipts,admission,publication,confirmLocalStopped});this.store=adapter.service.store;this.type=evaluation?"evaluate":"discover";this.schema=evaluation?"ContentEvaluationResult.v1":"ContentDiscoveryResult.v1";this.publicationId=evaluation?"evaluation-report":"discovery-catalog";this.refKey=evaluation?"reportRef":"catalogRef";}
  settled(ref){this.publication.settled(ref);}
  async validate(ref,operation,value){
    invariant(operation.type===this.type&&value?.schemaVersion===this.schema&&value.projectId===ref.projectId&&value.taskId===operation.taskId&&value.operationId===operation.id&&value.inputHash===operation.inputHash&&["completed","cancelled"].includes(value.state),"CONTENT_CYCLE_RESULT_CHANGED","Discovery result belongs to another native operation/input.");
    if(value.nativeNotDispatched===true){
      invariant(value.state==="cancelled"&&value.controlAction==="cancel"&&!operation.turn&&value.invocationId===null&&value.nativeReceiptRef===null&&!this.admission.snapshot().requests.some(r=>r.projectId===ref.projectId&&r.requiresModel&&r.resourceParent?.parentOwnerType===ref.ownerType&&r.resourceParent?.parentOwnerId===ref.ownerId),"CONTENT_CYCLE_RESULT_INVALID","An absent invocation cannot cover an admitted native request.");
    }else{
      invariant(operation.turn?.receiptRef&&value.invocationId===operation.turn.id&&fingerprint(value.nativeReceiptRef)===fingerprint(operation.turn.receiptRef),"CONTENT_CYCLE_RESULT_CHANGED","Discovery result belongs to another invocation.");
      const receipt=await this.receipts.readReceipt(ref,operation);
      invariant(receipt.role==="analyst"&&(receipt.native.nativeTerminalConfirmed===true&&["completed","interrupted","failed"].includes(receipt.native.status)||receipt.native.status==="not-started"&&receipt.native.nativeNotDispatched===true),"CONTENT_CYCLE_RESULT_INVALID","Discovery needs the exact stopped native effect, not an interrupt ACK.");
      if(value.state==="completed")invariant(receipt.native.status==="completed"&&receipt.result?.structuredOutput?.outcome==="complete","CONTENT_CYCLE_RESULT_INVALID","A partial answer cannot finish the analyst cycle.");
    }
    invariant(value.controlAction===(value.state==="cancelled"?"cancel":null),"CONTENT_CYCLE_RESULT_INVALID","Discovery terminal control changed.");
    if(value.state==="completed"){
      const catalog=await this.publication.read(ref);
      invariant(catalog&&fingerprint(value[this.refKey])===fingerprint({fileId:this.publicationId,hash:fingerprint(catalog)})&&value.semanticComplete===false,"CONTENT_CYCLE_RESULT_CHANGED","Whole discovery lost its immutable catalog publication; worker complete is not full semantic coverage.");
    }else invariant(value[this.refKey]===null&&value.semanticComplete===false,"CONTENT_CYCLE_RESULT_INVALID","Cancellation cannot declare a catalog accepted or semantic coverage complete.");
    if(operation.resultRef)invariant(operation.resultRef.fileId===`cycle-${operation.id}`&&operation.resultRef.hash===fingerprint(value)&&operation.resultRef.state===value.state,"CONTENT_CYCLE_RESULT_CHANGED","Native operation points to another discovery result.");
    this.settled(ref);return value;
  }
  async read(ref,{required=false}={}){
    const {operation}=await this.adapter.read(ref,{verifyRuntime:false}),file=await this.store.operationArtifactPath(ref.projectId,operation.id,`cycle-${operation.id}`,{section:"receipts"}),value=await new AtomicJsonStore({filePath:file}).read(null);
    invariant(value||!required&&!operation.resultRef,"CONTENT_CYCLE_RESULT_CHANGED","Linked discovery result is missing; retain its owner.");
    return value?this.validate(ref,operation,value):null;
  }
  async publish(ref,{state,lease,notStarted=false}){
    invariant(["completed","cancelled"].includes(state),"CONTENT_CYCLE_RESULT_INVALID","Unknown discovery terminal state.");
    const saved=await this.adapter.read(ref,{verifyRuntime:false});this.receipts.ownership(ref,saved.binding,lease);
    return this.store.withProject(ref.projectId,async records=>{
      this.receipts.ownership(ref,saved.binding,lease);const operation=await records.read("operations",ref.ownerId);
      invariant(operation.type===this.type,"CONTENT_CYCLE_RESULT_INVALID","Discovery proof cannot finish preparation or application.");
      const file=await this.store.operationArtifactPath(ref.projectId,operation.id,`cycle-${operation.id}`,{section:"receipts"}),json=new AtomicJsonStore({filePath:file});let value=await json.read(null);
      if(!value){
        invariant(state==="cancelled"?operation.controlRequest==="cancel":!operation.controlRequest,"CONTENT_CONTROL_PENDING","Pause/cancel cannot be replaced by analyst completion.");
        if(notStarted)invariant(state==="cancelled"&&this.confirmLocalStopped(ref)===true,"CONTENT_NATIVE_STOP_REQUIRED","Before-invocation cancellation needs a stopped local owner.");
        const catalog=state==="completed"?await this.publication.read(ref):null;
        value={schemaVersion:this.schema,projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,inputHash:operation.inputHash,state,controlAction:state==="cancelled"?"cancel":null,invocationId:operation.turn?.id||null,nativeReceiptRef:operation.turn?.receiptRef||null,[this.refKey]:catalog?{fileId:this.publicationId,hash:fingerprint(catalog)}:null,semanticComplete:false,...(notStarted?{nativeNotDispatched:true}:{})};
        await this.validate(ref,operation,value);invariant(Buffer.byteLength(serialize(value))<=this.store.maxRecordBytes,"CONTENT_RECORD_TOO_LARGE","Whole discovery proof contains bounded references only.");
        this.receipts.ownership(ref,saved.binding,lease);await json.write(value);
      }
      // A committed immutable result wins later controls and lost link ACKs.
      await this.validate(ref,operation,value);await this.store.operationArtifactPath(ref.projectId,operation.id,`cycle-${operation.id}`,{section:"receipts"});
      invariant(fingerprint(await json.read(null))===fingerprint(value),"CONTENT_CYCLE_RESULT_CHANGED","Read back discovery proof before linking it.");this.receipts.ownership(ref,saved.binding,lease);
      if(!operation.resultRef)await records.save("operations",operation.id,{...recordData(operation),status:value.state,resultRef:{fileId:`cycle-${operation.id}`,hash:fingerprint(value),state:value.state}},operation.revision);
      return value;
    });
  }
  async observe(ref){
    try{const value=await this.read(ref);if(!value)return null;const {operation}=await this.adapter.read(ref,{verifyRuntime:false}),terminal=Boolean(operation.resultRef&&operation.status===value.state);return {effectStopped:true,effectActive:false,unknown:false,resumeSafe:!terminal,resumeRequired:!terminal,cycleTerminal:terminal};}
    catch(error){return {effectStopped:false,effectActive:false,unknown:true,resumeSafe:false,cycleTerminal:false,nativeError:error.code||"CONTENT_CYCLE_RESULT_FAILED"};}
  }
}
module.exports={ContentDiscoveryResults};
