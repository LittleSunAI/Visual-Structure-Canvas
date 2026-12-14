'use strict';
const path=require('node:path');
const {invariant}=require('../multi-project/errors');
const {fingerprint}=require('./contracts');
const {contentReference}=require('./queue-adapter');
const {readApplicationTransferArtifacts}=require('./application-transfer-snapshot');
const {readStagedApplicationArtifact}=require('./application-artifact-staging');
const {applicationCurrentTask}=require('./application-native-task');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {ContentOwnedMaterialCache}=require('./owned-material-cache');
const {nativePart}=require('../localization/workflow-instruction-selection');

// Backend-only typed context foundation. No model dispatch, source writes,
// acceptance or baseline permission. Large text/binary files are addressed
// read-only; never decoded as UTF-8 or embedded wholesale in CURRENT_TASK.
class ContentApplicationContext{
 constructor({adapter,workflowLinks}){Object.assign(this,{adapter,workflowLinks});}
 async resolve({run,permit,signal=null,part=nativePart}){
  invariant(run?.executionParent?.ownerType==='project-content','CONTENT_PARENT_UNCONFIRMED','Typed Content context requires its native linked run.');
  await this.workflowLinks.resolveRunParent(run);
  const operation=await this.adapter.service.store.read(run.projectId,'operations',run.executionParent.ownerId),ref=contentReference(operation),args={adapter:this.adapter,ref,permit,signal},saved=await this.adapter.read(ref),handoff=operation.handoffs?.find(item=>item.handoffId===run.executionParent.handoffId);
  invariant(handoff?.native?.runId===run.runId&&handoff.childTaskId===run.taskId,'CONTENT_PARENT_UNCONFIRMED','Context run differs from its native parent handoff.');
  const transfer=await readApplicationTransferArtifacts(args),snapshot=await this.workflowLinks.readSnapshot(run.projectId,handoff.native.taskSnapshotRef);
  const correction=handoff.correctionReviewRef?await this.reviews?.readRecorded(ref,handoff.correctionReviewRef):null;
  invariant(!handoff.correctionReviewRef||correction?.value.verdict==='revise','CONTENT_APPLICATION_REVIEW_CHANGED','Correction context lost its exact independent revise.');
  let task;try{task=JSON.parse(snapshot.artifact.serialized);}catch{}
  invariant(task&&fingerprint(task)===fingerprint(applicationCurrentTask(transfer,correction)),'CONTENT_NATIVE_TASK_CONFLICT','Native task snapshot does not address this exact staged accepted set and correction.');
  const documents=[{name:'content-application-transfer.json',sourcePath:transfer.path,recordHash:transfer.ref.hash}],materials=[],cache=new ContentOwnedMaterialCache({store:this.adapter.service.store});
  for(const page of transfer.value.pages){const artifact=await readStagedApplicationArtifact({...args,kind:'manifest',offset:page.offset,limit:page.limit,link:page.ref});documents.push({name:`content-manifest-${page.offset}.json`,sourcePath:artifact.path,recordHash:page.ref.hash});}
  if(correction)for(const [name,refLink]of [['correction-review',correction.link],['correction-input',correction.value.applicationReviewInputRef]])documents.push({name:`content-${name}.json`,sourcePath:await this.adapter.service.store.operationArtifactPath(ref.projectId,operation.id,refLink.fileId,{section:'receipts'}),recordHash:refLink.hash});
  for(const material of transfer.value.materials){
   const artifact=await readStagedApplicationArtifact({...args,kind:material.kind,jobId:material.jobId,link:material.ref});documents.push({name:`content-${material.kind}-${material.jobId}.json`,sourcePath:artifact.path,recordHash:material.ref.hash});
   if(material.kind==='binary'){
    const binary=artifact.value.binary,root=await cache.assertCapture(binary.capture),sourcePath=physicalPath(path.join(root,binary.asset.fileId));
    invariant(binary.capture.operationId===operation.id&&binary.asset.operationId===operation.id&&binary.binaryHashesVerified===true,'CONTENT_APPLICATION_ARTIFACT_CHANGED','Deliver only a verified copy owned by this application.');
    materials.push({jobId:material.jobId,kind:'binary',sourcePath,hash:binary.asset.hash,byteLength:binary.asset.byteLength});
   }else materials.push({jobId:material.jobId,kind:material.kind,sourcePath:artifact.path,hash:material.ref.hash});
  }
  await this.workflowLinks.resolveRunParent(run);const live=await this.adapter.read(ref);invariant(live.operation.status==='running'&&!live.operation.controlRequest&&!live.operation.resultRef&&fingerprint(live.input.application)===transfer.value.applicationHash,'CONTENT_APPLICATION_NOT_READY','Application changed during typed context delivery.');
  const owner=permit.validate(saved.binding.claims,{requiresModel:false});if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Typed context requires synchronous native guards.');}
  invariant(owner?.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId&&!signal?.aborted,'CONTENT_PARENT_UNCONFIRMED','Typed context lost its full-cycle owner.');
  const readablePaths=[...new Set([...documents.map(document=>document.sourcePath),...materials.map(material=>material.sourcePath)])];
  const bootstrapText=['ContentApplicationContext.v1',part('content-context-count',{count:String(transfer.value.materials.length)}),
   part('content-context-materials'),
   JSON.stringify({transfer:{ref:transfer.ref,path:transfer.path},documents,materials})].join('\n');
  return {bootstrapText,readablePaths,documents,materials,attachments:[],applicationHash:transfer.value.applicationHash,sourceFreshnessChecked:false,sourceApplied:false,childComplete:false};
 }
}
module.exports={ContentApplicationContext};
