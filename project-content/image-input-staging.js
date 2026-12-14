"use strict";
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto'),{physicalPath}=require('../multi-project/model-source-permissions'),{invariant}=require('../multi-project/errors'),{safeId,hash,fingerprint}=require('./contracts'),{safeDirectory,ContentOwnedMaterialCache}=require('./owned-material-cache'),{readOwnedBytes,readBoundedBytes}=require('./owned-material-read');
function imageStage(binding,workspace,operationId){
 safeId(operationId);const root=physicalPath(workspace.root),directory=path.join(root,'cache','content-image-inputs',operationId),current=root===binding.artifactRoot;
 return {directory,claim:{resourceRoot:current?binding.artifactRoot:physicalPath(directory),domain:'documents',namespace:current?'project-content-artifacts':'project-content-image-inputs',mode:'write',confidence:'exact'}};
}
async function stageRoleImages({adapter,ref,role,images,permit,signal=null,inspectImage=undefined}){
 if(!images.length)return images;const saved=await adapter.read(ref),workspace=await adapter.roleWorkspace(ref,role),stage=imageStage(saved.binding,workspace,saved.operation.id),cache=new ContentOwnedMaterialCache({store:adapter.service.store});
 // The trusted original operation proves the workspace ancestry; never accept
 // an arbitrary renderer/attachment root or widen the scoped read profile.
 const anchor=await adapter.service.store.operationArtifactPath(ref.projectId,workspace.operationId,'image-stage-anchor');invariant(physicalPath(path.dirname(path.dirname(anchor)))===physicalPath(workspace.root),'CONTENT_CHANNEL_WORKSPACE_CHANGED','Image staging lost the native original workspace.');
 const check=()=>{invariant(!signal?.aborted,'OPERATION_STOPPED','Role image staging stopped.');return permit.validate([stage.claim],{requiresModel:false});};check();await safeDirectory(stage.directory);await fs.mkdir(stage.directory,{recursive:true});check();const results=[];
 for(const image of images){const sourceJobId=image.sourceJobIds?.[0],assignment=(saved.input.preparation.importAssignments||[]).find(a=>a.id===image.assignmentIds[0]),item=assignment?.material;
  const baseline=sourceJobId?await require('./source-image-input').readSourceImage({input:saved.input,sourceRoot:saved.binding.sourceRoot,jobId:sourceJobId,signal,...(inspectImage?{inspectImage}:{}),validate:()=>{check();return permit.validate(saved.binding.claims.filter(claim=>claim.domain==='source').map(claim=>({...claim,mode:'read'})),{requiresModel:false});}}):null;
  invariant(baseline?image.sourceJobIds.length===1&&baseline.hash===image.hash&&baseline.materialId===image.materialId&&baseline.sourceVersion===image.sourceVersion&&baseline.container===image.container&&baseline.width===image.width&&baseline.height===image.height&&baseline.bytes.length===image.attachment.size:item&&item.asset.hash===image.hash,'CONTENT_IMPORT_IMAGE_CHANGED','Typed image lost its frozen assignment or source baseline.');
  const file=path.join(stage.directory,'image-'+image.hash.slice(7)+(image.container==='jpeg'?'.jpg':'.'+image.container)),asset={hash:image.hash,byteLength:baseline?baseline.bytes.length:item.asset.byteLength};await safeDirectory(stage.directory);check();const exists=await fs.lstat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(!exists){const bytes=baseline?baseline.bytes:await readOwnedBytes({cache,material:item,validate:claims=>{check();return permit.validate(claims,{requiresModel:false});},maxBytes:32*1024*1024}),temporary=path.join(stage.directory,'.pending-'+randomUUID());let handle,created=false;
   try{check();handle=await fs.open(temporary,'wx',0o600);created=true;await handle.writeFile(bytes);check();await handle.sync();await handle.close();handle=null;await safeDirectory(stage.directory);check();try{await fs.link(temporary,file);}catch(error){if(error.code!=='EEXIST')throw error;}}
   finally{if(handle)await handle.close();if(created){await safeDirectory(stage.directory);await fs.unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}}
  }
  await readBoundedBytes({file,asset,validate:check,maxBytes:32*1024*1024});results.push({...image,attachment:{...image.attachment,snapshotPath:file},stage:{directory:stage.directory,claim:stage.claim,asset}});
 }
 return results;
}
async function verifyRoleImages(images,{permit,signal=null}){for(const image of images){const check=()=>{invariant(!signal?.aborted,'OPERATION_STOPPED','Image input verification stopped.');return permit.validate([image.stage.claim],{requiresModel:false});};check();await safeDirectory(image.stage.directory);await readBoundedBytes({file:image.attachment.snapshotPath,asset:image.stage.asset,validate:check,maxBytes:32*1024*1024});}}
module.exports={imageStage,stageRoleImages,verifyRoleImages};
