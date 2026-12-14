'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const path=require('node:path');
const {invariant}=require('../multi-project/errors');
const {safeId,fingerprint}=require('./contracts');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {ContentOwnedMaterialCache,cacheClaim}=require('./owned-material-cache');
const {validateApplicationInput}=require('./application-input');

// Unregistered host IO foundation. Copies only selected accepted owned bytes
// into the current operation, reusing the existing bounded streaming cache.
// No source replacement, child start, decoder, model or whole-cycle success.
async function stageApplicationBinary({adapter,ref,jobId,permit,signal=null}){
 safeId(jobId);const saved=await adapter.read(ref),{operation,input,binding}=saved;
 invariant(isApplicationOperation(operation)&&operation.status==='running'&&operation.executionStarted===true&&!operation.controlRequest,
  'CONTENT_APPLICATION_NOT_READY','Binary staging requires its admitted native application owner.');
 validateApplicationInput(input.application,{projectId:ref.projectId,taskId:operation.taskId});
 const item=input.application.acceptedSetSnapshot.items.find(item=>item.job.id===jobId);
 invariant(item&&['ContentPreparedImage.v1','ContentPreparedFile.v1'].includes(item.prepared.schemaVersion),
  'CONTENT_APPLICATION_BINARY_UNAVAILABLE','Stage only a selected accepted owned binary, not a path, URL or text.');
 const source=item.prepared.schemaVersion==='ContentPreparedImage.v1'?item.prepared.image:item.prepared.file,material=source.material,cache=new ContentOwnedMaterialCache({store:adapter.service.store});
 const check=()=>{
  invariant(!signal?.aborted,'OPERATION_STOPPED','Accepted binary staging was stopped.');
  const owner=permit.validate(binding.claims,{requiresModel:false});
  if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Staging requires a synchronous native IO guard.');}
  invariant(owner&&owner.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,
   'TARGET_MISMATCH','Accepted binary staging needs its exact full-cycle native owner.');return owner;
 };
 check();await require('./application-prepared-source').verifyApplicationPreparedSource({adapter,ref,jobId,permit,signal});
 const oldRoot=await cache.assertCapture(material.capture),oldFile=physicalPath(path.join(oldRoot,material.asset.fileId)),newRoot=(await cache.directory(ref.projectId,operation.id)).root;
 const destinationClaim={resourceRoot:binding.artifactRoot,domain:'documents',namespace:'project-content-artifacts',mode:'write',confidence:'exact'},oldClaim=cacheClaim(oldRoot,'read');
 // The cache copies ordinary files. This addressed adapter maps precisely the
 // one owned source file and this operation's cache to their metadata grants;
 // arbitrary filesystem source claims never acquire new authority here.
 const validate=claims=>{
  check();return permit.validate(claims.map(claim=>{
   if(claim.domain==='source'&&claim.namespace==='project-content-import-source'&&claim.mode==='read'&&claim.resourceRoot===oldFile)return oldClaim;
   if(claim.domain==='documents'&&claim.namespace==='project-content-materials'&&claim.resourceRoot===physicalPath(newRoot))return destinationClaim;
   return claim;
  }),{requiresModel:false});
 };
 const prior=await cache.readBack(material.capture,{validate,signal});
 invariant(fingerprint(prior)===fingerprint(material.asset),'CONTENT_IMPORT_CACHE_CORRUPT','Accepted binary source differs from its reviewed immutable asset.');
 const capture=await cache.capture({projectId:ref.projectId,operationId:operation.id,sourcePath:oldFile,validate,signal});
 invariant(capture.hash===material.asset.hash&&capture.byteLength===material.asset.byteLength,'CONTENT_IMPORT_CACHE_CORRUPT','Staging cannot adopt changed accepted bytes.');
 const asset=await cache.ensure(capture,{validate,signal});check();
 const live=await adapter.read(ref);invariant(live.operation.status==='running'&&!live.operation.controlRequest&&live.operation.inputHash===operation.inputHash&&fingerprint(live.input.application)===fingerprint(input.application),
  'CONTENT_APPLICATION_INPUT_CHANGED','Native application changed while its owned copy was staged.');
 await require('./application-prepared-source').verifyApplicationPreparedSource({adapter,ref,jobId,permit,signal});
 check();return {schemaVersion:'ContentApplicationBinary.v1',projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,inputHash:operation.inputHash,applicationHash:fingerprint(input.application),jobId,preparedHash:fingerprint(item.prepared),importRef:source.importRef,capture,asset,binaryHashesVerified:true,sourceApplied:false,childStarted:false};
}
module.exports={stageApplicationBinary};
