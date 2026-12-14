'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const fs=require('node:fs/promises');
const {invariant}=require('../multi-project/errors');
const {fingerprint}=require('./contracts');
const {validateApplicationInput}=require('./application-input');
const {regularSourceFile}=require('./material-reader');
const {actualSourcePath,classifyAuthoredSourcePath}=require('../implementation-map/source-policy');
const {readBoundedBytes}=require('./owned-material-read');

// Addressed baseline verification before native transfer. Reads only selected
// existing targets, never scans the whole project or accepts changed baselines.
// It is not a write permit; dispatch must recheck at its own safe boundary.
async function verifyApplicationSourceFreshness({adapter,ref,permit,signal=null}){
 const saved=await adapter.read(ref),{operation,input,binding}=saved;
 validateApplicationInput(input.application,{projectId:ref.projectId,taskId:operation.taskId});
 const current=op=>invariant(isApplicationOperation(op)&&op.status==='running'&&op.executionStarted===true&&!op.controlRequest&&!op.resultRef&&op.inputHash===operation.inputHash,'CONTENT_APPLICATION_NOT_READY','Baseline verification requires its active native application.');
 const check=()=>{
  invariant(!signal?.aborted,'OPERATION_STOPPED','Application baseline verification stopped.');
  const owner=permit.validate(binding.claims,{requiresModel:false});
  if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_ANALYSIS_GUARD_ASYNC','Baseline checks need synchronous native guards.');}
  invariant(owner?.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,'TARGET_MISMATCH','Baseline verification needs its exact full-cycle owner.');
  invariant(binding.claims.some(claim=>claim.resourceRoot===binding.sourceRoot&&claim.domain==='source'&&claim.mode==='write'&&claim.confidence==='exact'),'CONTENT_BINDING_MISSING','Application baseline has no exact native product scope.');
 };
 current(operation);check();const reads=new Map(),targets=[];
 for(const {job}of input.application.acceptedSetSnapshot.items){
  if(job.kind!=='existing')continue;
  const material=job.material,source=material.source,relativePath=source.relativePath;actualSourcePath(relativePath);
  const classification=classifyAuthoredSourcePath(relativePath);
  invariant(classification.kind!=='ignored'&&!(classification.kind==='denied'&&(material.type==='text'||classification.category!=='binary')),'CONTENT_SOURCE_UNSAFE','Private or generated content cannot become an application baseline.');
  invariant(source.hash===material.sourceVersion&&/^sha256:[a-f0-9]{64}$/u.test(material.sourceVersion),'CONTENT_APPLICATION_SOURCE_INVALID','Selected target lost its original source identity.');
  const previous=reads.get(relativePath);invariant(!previous||previous.hash===material.sourceVersion,'CONTENT_SOURCE_CHANGED','Selected targets disagree on one file baseline.');
  let observed=previous;
  if(!observed){
   check();const file=await regularSourceFile(binding.sourceRoot,relativePath),stat=await fs.lstat(file);check();
   const asset={hash:material.sourceVersion,byteLength:stat.size},limit=material.type==='text'?8*1024*1024:512*1024*1024;
   // Binary hashing uses the existing streaming reader, not a large Buffer.
   if(material.type==='text'){
    let bytes;try{bytes=await readBoundedBytes({file,asset,validate:check,maxBytes:limit});}catch(error){if(error.code==='CONTENT_IMPORT_CACHE_CORRUPT')throw Object.assign(Error('Selected application source changed.'),{code:'CONTENT_SOURCE_CHANGED',cause:error});throw error;}
    let text;try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch(cause){throw Object.assign(Error('Application baseline requires an explicit source encoding adapter.'),{code:'CONTENT_SOURCE_ENCODING_UNSUPPORTED',cause});}
    invariant(!text.includes('\0'),'CONTENT_SOURCE_ENCODING_UNSUPPORTED','Binary bytes are not text.');observed={hash:material.sourceVersion,bytes:stat.size,text};
   }else{
    const actual=await require('./media-fingerprint').fingerprintMedia({sourceRoot:binding.sourceRoot,relativePath,contentType:material.type,validate:check,signal});
    invariant(actual.hashAvailable&&'sha256:'+actual.sha256===material.sourceVersion,'CONTENT_SOURCE_CHANGED','Selected media target changed from its accepted baseline.');observed={hash:material.sourceVersion,bytes:actual.byteLength};
   }
   invariant(await regularSourceFile(binding.sourceRoot,relativePath)===file,'CONTENT_SOURCE_CHANGED','Selected application target was redirected.');check();reads.set(relativePath,observed);
  }
  if(material.type==='text'){
   if(source.locator.kind==='utf16')require('./fragment-locator').validate(observed.text,{...material.scope,locator:source.locator,sourceVersion:material.sourceVersion},observed.hash);
   else invariant(source.locator.kind==='file','CONTENT_APPLICATION_SOURCE_INVALID','Text destination has no supported native address.');
   if(job.scope?.kind==='fragment')require('./fragment-locator').validate(observed.text,job.scope,observed.hash);
  }
  targets.push({jobId:job.id,materialId:job.materialId,relativePath,sourceVersion:observed.hash,byteLength:observed.bytes});
 }
 check();const live=await adapter.read(ref);current(live.operation);invariant(fingerprint(live.input.application)===fingerprint(input.application),'CONTENT_APPLICATION_INPUT_CHANGED','Application changed during baseline verification.');check();
 return {schemaVersion:'ContentApplicationSourceCheck.v1',projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,inputHash:operation.inputHash,applicationHash:fingerprint(input.application),targets,sourceApplied:false};
}
module.exports={verifyApplicationSourceFreshness};
