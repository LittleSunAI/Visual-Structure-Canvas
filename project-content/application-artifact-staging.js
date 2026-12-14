'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {invariant}=require('../multi-project/errors');
const {safeId,fingerprint,serialize,clone,recordData}=require('./contracts');
const {validateApplicationInput}=require('./application-input');
const {applicationManifestPage}=require('./application-manifest');

// Private native snapshot IO, not a public worker or transfer readiness proof.
// Text is self-contained in acceptance. A manifest is only a bounded index;
// media provenance, source freshness and child binding remain separate gates.
async function artifactContext({adapter,ref,permit,signal=null,kind,jobId,offset=0,limit=32}){
 invariant(['text','link','binary','manifest'].includes(kind),'CONTENT_APPLICATION_ARTIFACT_INVALID','Stage selected typed content or a bounded native manifest.');
 const saved=await adapter.read(ref),{operation,input,binding}=saved;
 validateApplicationInput(input.application,{projectId:ref.projectId,taskId:operation.taskId});
 const check=()=>{
  invariant(!signal?.aborted,'OPERATION_STOPPED','Application snapshot IO stopped.');
  const owner=permit.validate(binding.claims,{requiresModel:false});
  if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Snapshot IO requires a synchronous native guard.');}
  invariant(owner?.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,'TARGET_MISMATCH','Application snapshot needs its exact full-cycle owner.');
 };
 const current=op=>invariant(isApplicationOperation(op)&&op.status==='running'&&op.executionStarted===true&&!op.controlRequest&&!op.resultRef&&op.inputHash===operation.inputHash,'CONTENT_APPLICATION_NOT_READY','Only the admitted active application can stage snapshots.');
 const verifyLive=async()=>{check();const live=await adapter.read(ref);current(live.operation);invariant(fingerprint(live.input.application)===fingerprint(input.application),'CONTENT_APPLICATION_INPUT_CHANGED','Application snapshot changed during staging.');check();};
 current(operation);check();
 const identity={projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,inputHash:operation.inputHash,applicationHash:fingerprint(input.application)};
 let body;
 if(kind==='text'||kind==='link'){
  safeId(jobId);const item=input.application.acceptedSetSnapshot.items.find(item=>item.job.id===jobId);
  invariant(item?.prepared.schemaVersion===(kind==='text'?'ContentPreparedText.v1':'ContentPreparedLink.v1'),'CONTENT_APPLICATION_ARTIFACT_INVALID','Staged type must match its selected accepted artifact.');
  if(kind==='text')body={schemaVersion:'ContentApplicationText.v1',...identity,jobId,preparedHash:fingerprint(item.prepared),contentHash:item.prepared.contentHash,content:item.prepared.content};
  else{
   await require('./application-prepared-source').verifyApplicationPreparedSource({adapter,ref,jobId,permit,signal});
   body={schemaVersion:'ContentApplicationLink.v1',...identity,jobId,preparedHash:fingerprint(item.prepared),contentHash:item.prepared.contentHash,link:clone(item.prepared.link),downloaded:false,remoteMediaReviewed:false,actualDisplayChecked:false};
  }
 }else if(kind==='binary'){
  safeId(jobId);const binary=await require('./application-binary-staging').stageApplicationBinary({adapter,ref,jobId,permit,signal});
  body={schemaVersion:'ContentApplicationBinarySnapshot.v1',...identity,jobId,binary};
 }else body={schemaVersion:'ContentApplicationManifest.v1',...identity,page:applicationManifestPage(input.application,{projectId:ref.projectId,taskId:operation.taskId,offset,limit})};
 invariant(Buffer.byteLength(serialize(body))<=adapter.service.store.maxRecordBytes,'CONTENT_RECORD_TOO_LARGE','Use bounded manifest pages and individual text artifacts.');
 const fileId=`application-${kind}-${fingerprint(body).slice(7,47)}`,link={fileId,hash:fingerprint(body),kind};
 return {store:adapter.service.store,operation,body,link,check,verifyLive};
}

async function stageApplicationArtifact(args){
 const c=await artifactContext(args);await c.verifyLive();
 await c.store.withProject(args.ref.projectId,async records=>{
  c.check();const op=await records.read('operations',c.operation.id);
  invariant(op?.status==='running'&&op.executionStarted===true&&!op.controlRequest&&!op.resultRef&&op.inputHash===c.operation.inputHash,'CONTENT_APPLICATION_NOT_READY','Application stopped before snapshot publication.');
  const file=await c.store.operationArtifactPath(args.ref.projectId,op.id,c.link.fileId),json=new AtomicJsonStore({filePath:file}),old=await json.read(null);c.check();
  invariant(!old||fingerprint(old)===c.link.hash,'CONTENT_APPLICATION_ARTIFACT_CHANGED','Existing immutable snapshot is corrupt; never overwrite it.');
  if(!old){await c.store.operationArtifactPath(args.ref.projectId,op.id,c.link.fileId);c.check();await json.write(c.body);}
  const previous=op.applicationArtifactRefs?.find(link=>link.fileId===c.link.fileId);
  invariant(!previous||fingerprint(previous)===fingerprint(c.link),'CONTENT_APPLICATION_ARTIFACT_CHANGED','Published snapshot link has another immutable identity.');
  if(!previous){c.check();await records.save('operations',op.id,{...recordData(op),applicationArtifactRefs:[...(op.applicationArtifactRefs||[]),c.link]},op.revision);}
 });
 await c.verifyLive();return readStagedApplicationArtifact({...args,link:c.link});
}

async function readStagedApplicationArtifact(args){
 const c=await artifactContext(args);
 invariant(fingerprint(args.link)===fingerprint(c.link),'CONTENT_APPLICATION_ARTIFACT_CHANGED','Snapshot reference must address this exact selected input.');
 await c.verifyLive();const file=await c.store.operationArtifactPath(args.ref.projectId,c.operation.id,c.link.fileId),value=await new AtomicJsonStore({filePath:file}).read(null);c.check();
 invariant(c.operation.applicationArtifactRefs?.some(link=>fingerprint(link)===fingerprint(c.link)),'CONTENT_APPLICATION_ARTIFACT_CHANGED','Unlinked file presence is not a published native snapshot.');
 invariant(value&&fingerprint(value)===c.link.hash,'CONTENT_APPLICATION_ARTIFACT_CHANGED','Read actual immutable snapshot bytes before delivery.');
 await c.verifyLive();return {link:clone(c.link),value,path:file,sourceApplied:false,childStarted:false};
}
module.exports={stageApplicationArtifact,readStagedApplicationArtifact};
