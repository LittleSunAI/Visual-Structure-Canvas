"use strict";
const {ContentImportResults}=require('./import-results'),{invariant}=require('../multi-project/errors'),{fingerprint}=require('./contracts'),{receiveRequest}=require('./receive-request'),{physicalPath}=require('../multi-project/model-source-permissions'),{receiveSourcePath}=require('./received-file-cache'),{ContentOwnedMaterialCache}=require('./owned-material-cache'),{AtomicJsonStore}=require('../multi-project/atomic-json-store');
// Same native whole-result publication/ACK/control as local import; this
// specializes its data proof, not execution phases or scheduling.
function assignmentLink(operation,value){
 const link=operation.receiveAssignmentsRef;
 invariant(link?.resultHash===fingerprint(value)&&link.fileId===(value.state==='cancelled'?'receive-cancel-assignment-ack':'receive-assignment-ack')&&/^sha256:[a-f0-9]{64}$/u.test(link.hash),'CONTENT_RECEIVE_ASSIGNMENT_CHANGED','Whole scoped receive needs its exact automatic-assignment ACK.');return link;
}
async function readReceiveAssignmentAck(store,ref,saved,value){
 if(!value.items.some(i=>i.scope))return null;
 const link=assignmentLink(saved.operation,value),file=await store.operationArtifactPath(ref.projectId,ref.ownerId,link.fileId),ack=await new AtomicJsonStore({filePath:file}).read(null);
 invariant(ack?.state==='acknowledged'&&fingerprint(ack)===link.hash,'CONTENT_RECEIVE_ASSIGNMENT_CHANGED','Automatic-assignment ACK is missing or changed.');
 return require('./received-assignments').ContentReceivedAssignments.prototype.validate.call(null,ack,ref,value);
}
async function readReceiveLinkEvidence(store,ref,saved,items){for(const item of items){const file=await store.operationArtifactPath(ref.projectId,ref.ownerId,item.receiveRef.fileId),receipt=await new AtomicJsonStore({filePath:file}).read(null);invariant(receipt&&fingerprint(receipt)===item.receiveRef.hash&&fingerprint(receipt.network)===fingerprint(item.link.evidence),'CONTENT_RECEIVE_LINK_CHANGED','External link requires its exact persisted network evidence.');require('./received-link-cache').ContentReceivedLinkCache.prototype.validate.call(null,receipt,saved,item.index);}}
class ContentReceiveResults extends ContentImportResults{
 constructor(options){super(options);this.schemaVersion='ContentReceiveResult.v1';this.publications=new Map();this.publicationTails=new Map();this.assignments=new(require('./received-assignments').ContentReceivedAssignments)({adapter:this.adapter,metadataAccess:this.adapter.metadataAccess||new(require('./metadata-access').ContentMetadataAccess)({admission:this.admission,contextForProject:this.adapter.contextForProject})});}
 isPublishing(ref){return (this.publications.get(ref.ownerId)||0)>0;}
 async observe(ref){
  const active=()=>({effectStopped:false,effectActive:true,unknown:false,resumeSafe:false,resumeRequired:false,cycleTerminal:false});
  if(this.isPublishing(ref))return active();const proof=await super.observe(ref);return this.isPublishing(ref)?active():proof;
 }

 async readSaved(ref){return require('./receiving-plan').resolveReceivingSaved(this.store,ref,await this.adapter.read(ref,{verifyRuntime:false}),{historical:true,allowIncomplete:true});}
 createResult(ref,saved,options){const value=super.createResult(ref,saved,options);return require('./receiving-plan').isSearchReceiving(saved.input.receiving)?{...value,searchDecisionRef:saved.operation.searchDecisionRef||null,searchNativeReceiptRef:saved.operation.turn?.receiptRef||null}:value;}
 validate(ref,saved,value){
  const {operation,input}=saved,search=require('./receiving-plan').isSearchReceiving(input.receiving),receiving=saved.receiving||input.receiving;
  invariant(operation.type==='receive'&&['file','link'].includes(receiving?.method)&&(search?input.request.binding.requiresModel===true&&Object.keys(input.roleAssignments||{}).length===1&&Boolean(input.roleAssignments.analyst)&&saved.receiving&&fingerprint(saved.searchDecision||null)===(operation.searchDecisionRef?operation.searchDecisionRef.hash:fingerprint(null))&&fingerprint(value?.searchDecisionRef||null)===fingerprint(operation.searchDecisionRef||null)&&fingerprint(value?.searchNativeReceiptRef||null)===fingerprint(operation.turn?.receiptRef||null)&&(value?.state==='cancelled'||saved.searchDecision?.outcome==='complete'&&operation.turn?.receiptRef?.nativeStatus==='completed'):!operation.turn&&input.request.binding.requiresModel===false&&Object.keys(input.roleAssignments||{}).length===0&&fingerprint(input.receiving)===fingerprint(receiveRequest(input.request.payload))),'CONTENT_RECEIVE_RESULT_CHANGED','Receive requires its frozen non-model intake or read-back native search decision/terminal, never an unverified model summary.');
  invariant(value?.schemaVersion==='ContentReceiveResult.v1'&&value.projectId===ref.projectId&&value.taskId===operation.taskId&&value.operationId===operation.id&&value.inputHash===operation.inputHash&&['completed','cancelled'].includes(value.state)&&value.accepted===false&&value.applied===false&&value.semanticReviewed===false&&value.controlAction===(value.state==='cancelled'?'cancel':null)&&Array.isArray(value.items)&&value.items.length<=receiving.items.length&&(value.state==='cancelled'||value.items.length===receiving.items.length)&&fingerprint(value.items)===fingerprint(operation.receivedItems||[]),'CONTENT_RECEIVE_RESULT_CHANGED','Only the complete received batch or proven partial cancellation can finish this cycle.');
  for(const [index,item]of value.items.entries()){
   const requested=receiving.items[index],capture=item.capture,asset=item.asset;
   if(receiving.method==='link'){
    invariant(item.index===index&&item.origin==='found'&&item.file?.type===requested.type&&item.file.title===requested.title&&item.file.usage===requested.usage&&Object.keys(item.file).every(k=>['type','title','usage'].includes(k))&&!Object.hasOwn(item,'capture')&&!Object.hasOwn(item,'asset')&&item.source?.url===requested.url&&item.source.method==='link'&&fingerprint(item.scope||null)===fingerprint(requested.scope||null)&&item.receiveRef?.fileId===`receive-link-${index}`&&/^sha256:[a-f0-9]{64}$/u.test(item.receiveRef.hash)&&item.link?.available===true&&item.link.downloaded===false,'CONTENT_RECEIVE_RESULT_CHANGED','External link cannot claim downloaded bytes or a different native destination.');
    require('./received-link-reader').validateLinkEvidence(requested,item.link.evidence);continue;
   }
   invariant(capture?.cacheRoot===physicalPath(require('node:path').join(input.request.binding.artifactRoot,'cache','materials')),'CONTENT_RECEIVE_RESULT_CHANGED','Received copy belongs to its exact native operation cache.');
   invariant(item.index===index&&item.origin==='found'&&item.file?.type===requested.type&&item.file.title===requested.title&&item.file.usage===requested.usage&&item.file.sourcePath===physicalPath(receiveSourcePath(input.request.binding.artifactRoot,index))&&item.source?.url===requested.url&&item.source.method==='file'&&fingerprint(item.scope||null)===fingerprint(requested.scope||null)&&item.receiveRef?.fileId===`receive-file-${index}`&&/^sha256:[a-f0-9]{64}$/u.test(item.receiveRef.hash)&&capture?.schemaVersion==='ContentMaterialCapture.v1'&&capture.projectId===ref.projectId&&capture.taskId===operation.taskId&&capture.operationId===operation.id&&capture.inputHash===operation.inputHash&&capture.sourcePath===item.file.sourcePath&&asset?.schemaVersion==='ContentOwnedMaterial.v1'&&asset.projectId===capture.projectId&&asset.taskId===capture.taskId&&asset.operationId===capture.operationId&&asset.inputHash===capture.inputHash&&asset.captureHash===fingerprint(capture)&&asset.hash===capture.hash&&asset.byteLength===capture.byteLength&&asset.fileId===`asset-${capture.hash?.slice(7)}`&&asset.formatValidated===false&&asset.semanticReviewed===false,'CONTENT_RECEIVE_RESULT_CHANGED','Received item lost its actual native source, owned capture or known destination.');
  }
  if(operation.resultRef){invariant(operation.status===value.state&&operation.resultRef.fileId===`cycle-${operation.id}`&&operation.resultRef.hash===fingerprint(value)&&operation.resultRef.state===value.state,'CONTENT_RECEIVE_RESULT_CHANGED','Native receive result link changed.');if(value.items.some(i=>i.scope))assignmentLink(operation,value);}return value;
 }
 async readLinkEvidence(ref,saved,items){return readReceiveLinkEvidence(this.store,ref,saved,items);}
 async read(ref){const value=await super.read(ref);if(value){const saved=await this.readSaved(ref);if(require('./receiving-plan').isSearchReceiving(saved.input.receiving)&&saved.operation.turn)await this.receipts.readReceipt(ref,saved.operation);if(saved.receiving.method==='link')await this.readLinkEvidence(ref,saved,value.items);if(value.items.some(i=>i.scope))await readReceiveAssignmentAck(this.store,ref,saved,value);}return value;}

 publish(ref,options){
  // Stop acknowledgement and the draining worker may publish the same result.
  // Serialize this one native receipt transaction, including metadata ACK;
  // waiting publication remains an active effect under the existing owner.
  const prior=this.publicationTails.get(ref.ownerId);this.publications.set(ref.ownerId,(this.publications.get(ref.ownerId)||0)+1);
  const pending=(async()=>{if(prior)await prior.catch(()=>{});return this.publishNative(ref,options);})().finally(()=>{const remaining=this.publications.get(ref.ownerId)-1;if(remaining)this.publications.set(ref.ownerId,remaining);else this.publications.delete(ref.ownerId);if(this.publicationTails.get(ref.ownerId)===pending)this.publicationTails.delete(ref.ownerId);});this.publicationTails.set(ref.ownerId,pending);return pending;
 }
 async publishNative(ref,options){
  const saved=await this.readSaved(ref);
  this.stopped(ref);this.receipts.ownership(ref,saved.binding,options.lease);
  if(require('./receiving-plan').isSearchReceiving(saved.input.receiving)&&saved.operation.turn)await this.receipts.readReceipt(ref,saved.operation);
  const committed=await this.read(ref),value=committed||this.createResult(ref,saved,options);this.validate(ref,saved,value);
  const permit={validate:claims=>{this.receipts.ownership(ref,saved.binding,options.lease);return this.admission.resources.validateDelegation({leaseId:options.lease.leaseId,generation:options.lease.generation,projectId:ref.projectId,parentOwnerType:ref.ownerType,parentOwnerId:ref.ownerId,claims});}};
  if(options.state==='completed'&&!saved.operation.resultRef){
   if(saved.receiving.method==='link')await this.readLinkEvidence(ref,saved,saved.operation.receivedItems||[]);
   else{
   const cache=new ContentOwnedMaterialCache({store:this.store});
   for(const item of saved.operation.receivedItems||[]){permit.validate(saved.binding.claims);const file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,item.receiveRef.fileId),value=await new AtomicJsonStore({filePath:file}).read(null);invariant(value&&fingerprint(value)===item.receiveRef.hash&&value.contentHash===item.asset.hash&&value.byteLength===item.asset.byteLength,'CONTENT_RECEIVE_RESULT_CHANGED','Whole completion needs exact received network evidence.');require('./received-file-cache').ContentReceivedFileCache.prototype.validate.call(null,value,saved,item.index);await cache.readBack(item.capture,{validate:claims=>permit.validate(claims)});}
   }
  }
  if(!committed&&value.items.some(i=>i.scope)){
   const link=await this.assignments.register(ref,value,{permit,signal:options.signal||null});
   await this.store.withProject(ref.projectId,async records=>{permit.validate(saved.binding.claims);invariant(!options.signal?.aborted,'OPERATION_STOPPED','Receive linkage stopped.');const current=await records.read('operations',ref.ownerId);invariant(!current.resultRef&&current.inputHash===value.inputHash&&fingerprint(current.receivedItems||[])===fingerprint(value.items)&&(value.state==='cancelled'?current.controlRequest==='cancel':current.status==='running'&&!current.controlRequest),'CONTENT_RECEIVE_ASSIGNMENT_CHANGED','Receive control changed before automatic-assignment linkage.');await records.save('operations',current.id,{...require('./contracts').recordData(current),receiveAssignmentsRef:link},current.revision);});
  }
  return super.publish(ref,options);
 }
}
function receiveResultsClass(type){return type==='receive'?ContentReceiveResults:ContentImportResults;}
module.exports={ContentReceiveResults,receiveResultsClass,readReceiveAssignmentAck,readReceiveLinkEvidence};
