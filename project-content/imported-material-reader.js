"use strict";
const path=require("node:path"),{readOwnedBytes,ownedUtf8}=require("./owned-material-read");
const {normalizeClaim}=require("../multi-project/resource-coordinator");
const {invariant}=require("../multi-project/errors"),{physicalPath}=require("../multi-project/model-source-permissions");
const {safeId,fingerprint,hash,recordPath}=require("./contracts"),{contentReference}=require("./queue-adapter"),{ContentOwnedMaterialCache,cacheClaim}=require("./owned-material-cache");

const TEXT_BYTES=1024*1024,IMAGE_BYTES=32*1024*1024;
function imageContainer(bytes){
 if(bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'png';
 if(bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'jpeg';
 if(bytes.length>=6&&['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString('ascii')))return 'gif';
 if(bytes.length>=12&&bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP')return 'webp';
 if(bytes.length>=2&&bytes.subarray(0,2).toString('ascii')==='BM')return 'bmp';
 return null;
}

// Exact owned refs only. No caller-provided path/URL/decoder/permissions and no
// fallback to an original that might now contain different bytes.
class ContentImportedMaterialReader{
 constructor({adapter,metadataAccess,inspectImage=null}){Object.assign(this,{adapter,metadataAccess,inspectImage});this.store=adapter.service.store;this.cache=new ContentOwnedMaterialCache({store:this.store});}
 async history(projectId,request){
  invariant(Object.keys(request).every(key=>['type','projectId','taskId','commandId','afterId','limit'].includes(key)),'CONTENT_IMPORT_READ_INVALID','Imported history takes only native identities and a bounded cursor.');
  safeId(projectId);safeId(request.taskId);if(request.afterId!==undefined&&request.afterId!==null)safeId(request.afterId);if(request.commandId!==undefined)safeId(request.commandId);invariant(!request.projectId||request.projectId===projectId,'CONTENT_TARGET_MISMATCH','Imported history belongs to another project.');
  const limit=request.limit??50;invariant(Number.isSafeInteger(limit)&&limit>=1&&limit<=50,'CONTENT_INVALID_CURSOR','Imported history pages are bounded.');await this.adapter.service.task(projectId,request.taskId);
  const page=await this.store.list(projectId,'operations',{afterId:request.afterId??null,limit});
  return {projectId,taskId:request.taskId,operations:page.records.filter(op=>op.taskId===request.taskId&&['import','receive'].includes(op.type)&&op.resultRef&&['completed','cancelled'].includes(op.status)).map(op=>({operationId:op.id,resultHash:op.resultRef.hash,status:op.status})),nextCursor:page.nextCursor};
 }
 async page(projectId,request){
  invariant(Object.keys(request).every(key=>['type','projectId','taskId','operationId','commandId','offset','limit','index','resultHash'].includes(key)),"CONTENT_IMPORT_READ_INVALID","Imported preview accepts native identities only.");
  if(request.commandId!==undefined)safeId(request.commandId);
  safeId(projectId);safeId(request.taskId);safeId(request.operationId);invariant(!request.projectId||request.projectId===projectId,'CONTENT_TARGET_MISMATCH','Imported reader belongs to another project.');const offset=request.offset??0,limit=request.limit??50;
  invariant(Number.isSafeInteger(offset)&&offset>=0&&Number.isSafeInteger(limit)&&limit>=1&&limit<=50,"CONTENT_INVALID_CURSOR","Imported pages have bounded native offsets.");
  const saved=await this.adapter.read({projectId,ownerType:'project-content',ownerId:request.operationId,commandId:(await this.store.read(projectId,'operations',request.operationId))?.commandId,nativeRef:{taskId:request.taskId,operationId:request.operationId}},{verifyRuntime:false});
  invariant(saved.operation.taskId===request.taskId&&['import','receive'].includes(saved.operation.type)&&['completed','cancelled'].includes(saved.operation.status)&&saved.operation.resultRef,"CONTENT_TARGET_MISMATCH","Imported materials need their own terminal local-copy proof.");
  const results=saved.operation.type==="receive"?this.adapter.runner?.receiveResults:this.adapter.runner?.importResults;
  invariant(results&&typeof results.read==='function',"CONTENT_RUNTIME_NOT_READY","Imported material reader is not connected.");
  const result=await results.read(contentReference(saved.operation));
  invariant(result&&(!request.resultHash||request.resultHash===saved.operation.resultRef.hash),"CONTENT_IMPORT_RESULT_CHANGED","Imported preview belongs to another exact result version.");
  const metadata=item=>({index:item.index,origin:item.origin,title:item.file.title||(item.source?.method==='link'?item.source.url:path.basename(item.file.sourcePath)),type:item.file.type,usage:item.file.usage||'',hash:item.asset?.hash||null,byteLength:item.asset?.byteLength??null,formatValidated:false,semanticReviewed:false,...(item.source?{source:require("./contracts").clone(item.source),scope:item.scope||null}:{}),...(item.link?{link:require('./contracts').clone(item.link)}:{})});
  const response={projectId,taskId:request.taskId,operationId:request.operationId,resultHash:saved.operation.resultRef.hash,state:result.state,total:result.items.length,items:result.items.slice(offset,offset+limit).map(metadata),nextOffset:offset+limit<result.items.length?offset+limit:null};
  if(request.index===undefined)return response;
  invariant(Number.isSafeInteger(request.index)&&request.index>=0&&request.index<result.items.length&&request.resultHash===saved.operation.resultRef.hash,"CONTENT_IMPORT_READ_INVALID","A preview needs an exact result hash and material index.");
  const item=result.items[request.index],type=item.file.type;
  invariant(item.source?.method!=='link','CONTENT_EXTERNAL_LINK_PREVIEW_UNAVAILABLE','Availability does not provide owned bytes or an embedded resource preview.');
  invariant(['text','image'].includes(type),"CONTENT_IMPORT_PREVIEW_UNSUPPORTED","Audio/video semantic or format decoding is not provided by a byte hash.");
  invariant(item.asset.byteLength<=(type==='text'?TEXT_BYTES:IMAGE_BYTES),"CONTENT_IMPORT_PREVIEW_LIMIT","Material is too large for this bounded preview; its owned copy remains intact.");
  const root=await this.cache.assertCapture(item.capture),context=await this.metadataAccess.captureContext(projectId),claims=[cacheClaim(root,'read'),{resourceRoot:physicalPath(recordPath(saved.binding.owned.root,'operations',request.operationId)),domain:'documents',namespace:'project-content-documents',mode:'read',confidence:'exact'}];
  response.preview=await this.metadataAccess.run(context,claims,async(validate,{lease})=>{
   await validate();const guard=needed=>{
    const held=this.metadataAccess.admission.validateLease(lease.leaseId,{projectId,ownerType:'project-content-metadata',ownerId:lease.ownerId});
    invariant(held.requiresModel===false,'CONTENT_METADATA_SCOPE_REQUIRED','Owned preview must use its non-model native grant.');
    for(const claim of needed){const exact=normalizeClaim(projectId,claim);invariant(held.resourceClaims.some(value=>value.projectId===exact.projectId&&value.resourceRoot===exact.resourceRoot&&value.domain===exact.domain&&value.namespace===exact.namespace&&value.confidence==='exact'&&(value.mode==='write'||exact.mode==='read')),'CONTENT_METADATA_SCOPE_REQUIRED','Preview IO lies outside the exact granted material address.');}
   };
   const bytes=await readOwnedBytes({cache:this.cache,material:item,validate:guard,maxBytes:type==='text'?TEXT_BYTES:IMAGE_BYTES});await validate();
   const current=await this.store.read(projectId,'operations',request.operationId);invariant(fingerprint(current)===fingerprint(saved.operation),"CONTENT_IMPORT_RESULT_CHANGED","Native preview owner changed while reading.");
   const base={hash:item.asset.hash.slice(7),relativePath:metadata(item).title,size:bytes.length,semanticReviewed:false};
   if(type==='text'){const content=ownedUtf8(bytes);return {...base,kind:'text',content,markdown:/\.md$/iu.test(item.file.sourcePath),formatValidated:true};}
   const container=imageContainer(bytes);invariant(container&&typeof this.inspectImage==='function',"CONTENT_IMPORT_IMAGE_UNSUPPORTED","Image preview needs a supported container and actual native decoder, not an extension.");
   const decoded=await this.inspectImage(bytes);await validate();invariant(decoded?.mime==='image/png'&&typeof decoded.dataUrl==='string'&&decoded.dataUrl.startsWith('data:image/png;base64,')&&Number.isSafeInteger(decoded.width)&&decoded.width>0&&Number.isSafeInteger(decoded.height)&&decoded.height>0&&decoded.width*decoded.height<=16*1024*1024,"CONTENT_IMPORT_IMAGE_INVALID","Native image decoding did not confirm bounded valid pixels.");
   invariant(fingerprint(await this.store.read(projectId,'operations',request.operationId))===fingerprint(saved.operation),'CONTENT_IMPORT_RESULT_CHANGED','Preview owner changed during image decoding.');
   return {...base,kind:'image',mime:decoded.mime,dataUrl:decoded.dataUrl,width:decoded.width,height:decoded.height,container,formatValidated:true};
  });
  return response;
 }
}
module.exports={ContentImportedMaterialReader,imageContainer};
