"use strict";
const path=require('node:path'),{invariant}=require('../multi-project/errors'),{ContentOwnedMaterialCache,cacheClaim}=require('./owned-material-cache'),{readOwnedBytes}=require('./owned-material-read'),{inspectNativeImage}=require('./native-image-inspection'),{imagePreflight}=require('./image-preflight');
async function imageReferences({input,store,permit,validate=()=>{},signal=null,jobIds=null,inspectImage=inspectNativeImage}){
 const assignments=(input.preparation?.importAssignments||[]).filter(a=>a.material.source?.method!=='link'&&a.material.file.type==='image'&&(!jobIds||input.preparation.jobs.some(job=>jobIds.includes(job.id)&&job.importAssignmentIds?.includes(a.id)))),cache=new ContentOwnedMaterialCache({store}),results=new Map();
 const check=claims=>{invariant(!signal?.aborted,'OPERATION_STOPPED','Image reference IO stopped.');const checked=validate();invariant(!checked||typeof checked.then!=='function','CONTENT_IMPORT_GUARD_ASYNC','Image reference IO requires a synchronous native guard.');return permit.validate(claims,{requiresModel:false});};
 for(const assignment of assignments){const item=assignment.material,bytes=await readOwnedBytes({cache,material:item,validate:check,maxBytes:32*1024*1024}),before=imagePreflight(bytes),decoded=await inspectImage(bytes);check([cacheClaim(item.capture.cacheRoot,'read')]);
  invariant(decoded.container===before.container&&Number.isSafeInteger(decoded.width)&&decoded.width>0&&Number.isSafeInteger(decoded.height)&&decoded.height>0&&decoded.width*decoded.height===before.width*before.height,'CONTENT_IMPORT_IMAGE_INVALID','Typed image needs a confirmed preflight bounded actual native decoder.');
  const key=item.asset.hash,root=await cache.assertCapture(item.capture),file=path.join(root,item.asset.fileId),prior=results.get(key);if(prior){prior.assignmentIds.push(assignment.id);continue;}results.set(key,{hash:key,container:decoded.container,width:decoded.width,height:decoded.height,assignmentIds:[assignment.id],attachment:{name:'reference-'+key.slice(7)+(decoded.container==='jpeg'?'.jpg':'.'+decoded.container),snapshotPath:file,size:item.asset.byteLength}});
 }
 return [...results.values()];
}
module.exports={imageReferences};
