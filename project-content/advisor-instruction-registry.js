"use strict";
const {invariant}=require('../multi-project/errors'),{fingerprint}=require('./contracts'),{advisorInstructionRequest}=require('./advisor-instruction-request'),{contentSaveAdmission}=require('./metadata-admission');

// Draft persistence reuses the native
// metadata command/ACK and addressed broker; it has no worker/apply scheduler.
class ContentAdvisorInstructionRegistry{
 constructor({adapter,ref,permit,validateCall,metadata,metadataAccess,signal=null}){
  invariant(adapter&&ref&&typeof permit?.validate==='function'&&typeof validateCall==='function'&&typeof metadata?.save==='function'&&metadataAccess,'CONTENT_ADVISOR_BOUNDARY_REQUIRED','Advisor draft writes require exact native call, parent and metadata admission.');Object.assign(this,{adapter,ref,permit,validateCall,metadata,metadataAccess,signal});this.store=adapter.service.store;this.pending=new Set();this.closed=false;
 }
 get activeCallCount(){return this.pending.size;}
 async waitForIdle(){while(this.pending.size)await Promise.allSettled([...this.pending]);}
 close(){this.closed=true;return this.waitForIdle();}
 save(args,call){invariant(!this.closed,'CONTENT_ADVISOR_CLOSED','Advisor writer is closed.');const pending=this.write(args,call).finally(()=>this.pending.delete(pending));this.pending.add(pending);return pending;}
 async write(args,call){
  const {ref,permit,signal}=this,saved=await this.adapter.read(ref),{input,operation,binding}=saved;
  const owner=()=>{invariant(!this.closed&&!signal?.aborted,'OPERATION_STOPPED','Advisor draft write was stopped.');const lease=permit.validate(binding.claims,{requiresModel:false});invariant(lease?.projectId===ref.projectId&&lease.ownerType===ref.ownerType&&lease.ownerId===ref.ownerId,'TARGET_MISMATCH','Draft belongs to another full-cycle owner.');};
  const current=op=>invariant(op?.type==='discuss'&&op.status==='running'&&!op.controlRequest&&!op.resultRef&&op.inputHash===operation.inputHash&&op.turn?.id===operation.turn?.id&&op.turn.role==='advisor'&&!op.turn.receiptRef,'CONTENT_TURN_TARGET_MISMATCH','Only the current live advisor invocation may save a draft.');
  const validate=async()=>{owner();await this.validateCall(call);const live=await this.adapter.read(ref);current(live.operation);invariant((await this.store.read(ref.projectId,'tasks',operation.taskId))?.currentOperationRef===operation.id,'CONTENT_ROLE_NOT_RUNNING','Draft belongs to an obsolete task head.');owner();};
  await validate();const request=advisorInstructionRequest({input,turn:operation.turn,call,args}),context=await this.metadataAccess.captureContext(ref.projectId),runtime=await this.adapter.contextForProject(ref.projectId),claims=contentSaveAdmission({runtime,envelope:{payload:{args:[request]}},rootForProject:()=>binding.owned.root}).claims;
  return this.metadataAccess.run(context,claims,async metadataValidate=>{
   await metadataValidate();await validate();const ack=await this.metadata.save(ref.projectId,request);await metadataValidate();await validate();
   const command=await this.store.read(ref.projectId,'commands',request.commandId);invariant(command?.receipt.kind==='metadata'&&command.receipt.state==='acknowledged'&&command.receipt.taskId===operation.taskId&&command.receipt.requestHash===fingerprint(request),'CONTENT_METADATA_UNCONFIRMED','Confirm the exact durable wish command before tool ACK.');
   return {instructionRef:ack.recordRef,revision:ack.revision,scope:request.scope,mode:request.mode,text:request.text,draftSaved:true,accepted:false,applied:false};
  },null,{signal});
 }
}
module.exports={ContentAdvisorInstructionRegistry};
