"use strict";
const {AtomicJsonStore}=require("../multi-project/atomic-json-store"),{invariant}=require("../multi-project/errors");
const {resolveDiscoveredText}=require("./discovered-text"),{fingerprint,serialize,clone}=require("./contracts");

// Provisional native finding receipts only. Global catalog publication and
// material acceptance happen after the worker/IO/source checks, not in a tool
// callback. Root/IDs/hashes never come from model arguments.
class ContentDiscoveredTextRegistry {
  constructor({adapter,ref,prepared,permit,validateCall,signal=null}){
    invariant(adapter&&prepared?.capture&&prepared?.publication&&typeof validateCall==="function","CONTENT_DISCOVERY_BOUNDARY_REQUIRED","Text registration requires a native bound analysis snapshot and exact-call guard.");
    Object.assign(this,{adapter,ref,prepared,permit,validateCall,signal});this.store=adapter.service.store;this.pending=new Set();this.closed=false;
  }
  async waitForIdle(){while(this.pending.size)await Promise.allSettled([...this.pending]);}
  get activeCallCount(){return this.pending.size;}
  close(){this.closed=true;return this.waitForIdle();}
  get schemaVersion(){return 'ContentDiscoveredText.v1';}
  resolveMaterial(options){return resolveDiscoveredText(options);}
  register(descriptor,callContext=null){
    invariant(!this.closed,"CONTENT_DISCOVERY_CLOSED","This native discovery tool is closed.");
    const call=this.write(descriptor,callContext).finally(()=>this.pending.delete(call));this.pending.add(call);return call;
  }
  async write(descriptor,callContext){
    const {ref,prepared,permit,signal}=this,saved=await this.adapter.read(ref),{operation,input,binding}=saved;
    const owner=()=>{
      invariant(!signal?.aborted&&!this.closed,"OPERATION_STOPPED","Discovery registration was stopped.");
      const lease=permit.validate(binding.claims,{requiresModel:false});
      invariant(lease?.projectId===ref.projectId&&lease.ownerType===ref.ownerType&&lease.ownerId===ref.ownerId,"TARGET_MISMATCH","Finding belongs to another native owner.");
    };
    const current=op=>invariant(op?.type==="discover"&&op.status==="running"&&!op.controlRequest&&!op.resultRef&&op.inputHash===operation.inputHash&&op.turn?.id===operation.turn?.id&&op.turn?.role==="analyst"&&op.turn.startRequested&&op.turn.threadId&&op.turn.turnId&&!op.turn.receiptRef,"CONTENT_TURN_TARGET_MISMATCH","Only the current acknowledged analyst invocation may register provisional findings.");
    invariant(prepared.publication.inputHash===operation.inputHash&&prepared.publication.manifest.indexHash===fingerprint(prepared.capture.index)&&prepared.publication.manifest.scopeKey===fingerprint(binding.sourceRoot),"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Finding snapshot belongs to another immutable native input.");
    const validate=async()=>{owner();await this.validateCall(callContext);const live=await this.adapter.read(ref);current(live.operation);invariant((await this.store.read(ref.projectId,"tasks",operation.taskId))?.currentOperationRef===operation.id,"CONTENT_ROLE_NOT_RUNNING","Finding belongs to an obsolete task head.");owner();};
    await validate();
    const material=await this.resolveMaterial({sourceRoot:binding.sourceRoot,capture:prepared.capture,descriptor,validate,validateRead:owner,signal});
    const fileId=`finding-${material.materialId}`,file=await this.store.operationArtifactPath(ref.projectId,operation.id,fileId),json=new AtomicJsonStore({filePath:file});
    await validate();
    const stored=await this.store.withProject(ref.projectId,async records=>{
      // No async model guard inside the native metadata lock (it may read the
      // task through this same lock). Recheck exact operation/head and the
      // synchronous parent permit under the lock before the immutable write.
      owner();const live=await records.read("operations",operation.id);current(live);invariant((await records.read("tasks",operation.taskId))?.currentOperationRef===operation.id,"CONTENT_ROLE_NOT_RUNNING","Finding head changed before metadata CAS.");
      await this.store.operationArtifactPath(ref.projectId,operation.id,fileId);
      const previous=await json.read(null),data={schemaVersion:this.schemaVersion,projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,inputHash:operation.inputHash,material};
      if(previous){
        const {contentHash,...body}=previous;
        invariant(contentHash===fingerprint(body)&&body.schemaVersion===data.schemaVersion&&body.projectId===data.projectId&&body.taskId===data.taskId&&body.operationId===data.operationId&&body.inputHash===data.inputHash&&body.material?.materialId===material.materialId&&body.material.sourceVersion===material.sourceVersion&&fingerprint(body.material.source)===fingerprint(material.source),"CONTENT_DISCOVERY_RECEIPT_CHANGED","A finding receipt cannot be adopted or overwritten by a changed address/source.");
      }
      const value=previous||{...data,contentHash:fingerprint(data)};
      invariant(Buffer.byteLength(serialize(value))<=this.store.maxRecordBytes,"CONTENT_RECORD_TOO_LARGE","One provisional finding exceeds the native record bound.");
      owner();if(!previous)await json.write(value);
      const receiptRef={fileId,hash:fingerprint(value)},known=live.findingRefs?.find(ref=>ref.fileId===fileId);
      invariant(!known||known.hash===receiptRef.hash,"CONTENT_DISCOVERY_RECEIPT_CHANGED","Native finding link points to different immutable bytes.");
      // Link before tool ACK. A missing file on later publication must never
      // silently become zero findings. File-before-link ACK loss reuses the
      // immutable receipt and repairs this same short native CAS.
      if(!known){owner();await records.save("operations",operation.id,{...require("./contracts").recordData(live),findingRefs:[...(live.findingRefs||[]),receiptRef]},live.revision);}
      return value;
    });
    await validate();await this.store.operationArtifactPath(ref.projectId,operation.id,fileId);
    invariant(fingerprint(await json.read(null))===fingerprint(stored),"CONTENT_DISCOVERY_RECEIPT_CHANGED","Finding bytes must be confirmed before their tool ACK.");
    return {material:clone(stored.material),receiptRef:{fileId,hash:fingerprint(stored)},provisional:true,catalogPublished:false,accepted:false};
  }
}
module.exports={ContentDiscoveredTextRegistry};
