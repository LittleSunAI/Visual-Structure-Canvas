'use strict';
const {invariant}=require('../multi-project/errors');
const {clone,fingerprint}=require('./contracts');
const {validateApplicationInput}=require('./application-input');
const types={'ContentPreparedText.v1':'text','ContentPreparedImage.v1':'image','ContentPreparedLink.v1':'link','ContentPreparedFile.v1':'file'};

// Bounded source-free model projection of selected accepted work. Native
// byte staging and original-source verification are separate admitted IO.
// No excluded content, raw binary, cache root or provisional path is exposed.
function applicationManifestPage(application,{projectId,taskId,offset=0,limit=32}={}){
 validateApplicationInput(application,{projectId,taskId});
 invariant(Number.isSafeInteger(offset)&&offset>=0&&Number.isSafeInteger(limit)&&limit>0&&limit<=100,
  'CONTENT_APPLICATION_PAGE_INVALID','Use a bounded native manifest page.');
 const accepted=application.acceptedSetSnapshot;
 invariant(offset<=accepted.items.length,'CONTENT_APPLICATION_PAGE_INVALID','Manifest page is outside the accepted subset.');
 const entries=accepted.items.slice(offset,offset+limit).map(({job,prepared})=>{
  const entry={jobId:job.id,kind:job.kind,type:types[prepared.schemaVersion],artifactHash:prepared.artifactHash,contentHash:prepared.contentHash,requirements:clone(job.requirements||{}),instructions:clone(job.instructions||[])};
  invariant(entry.type,'CONTENT_APPLICATION_INPUT_CHANGED','Unknown accepted artifact cannot enter native transfer.');
  if(job.kind==='existing')entry.target={materialId:job.materialId,relativePath:job.material.source.relativePath,sourceVersion:job.material.sourceVersion,locator:clone(job.scope?.locator||job.material.source.locator),scope:job.scope?.kind==='fragment'?'fragment':'material',...(job.scope?.kind==='fragment'?{quote:job.scope.quote}:{})};
  else entry.destination=clone(job.destination);
  if(entry.type==='text')entry.text={...clone(prepared.checks.measurements),hash:prepared.contentHash};
  if(entry.type==='image')entry.image={width:prepared.image.width,height:prepared.image.height,container:prepared.image.container,hash:prepared.image.material.asset.hash,byteLength:prepared.image.material.asset.byteLength};
  if(entry.type==='file')entry.file={resourceType:prepared.file.material.file.type,hash:prepared.file.material.asset.hash,byteLength:prepared.file.material.asset.byteLength,description:prepared.file.description||'',mediaDecoded:false};
  if(entry.type==='link')entry.link={resourceType:prepared.link.material.file.type,url:prepared.link.material.source.url,description:prepared.link.description||'',downloaded:false};
  return entry;
 });
 const body={schemaVersion:'ContentTransferManifestPage.v1',projectId,taskId,acceptedSetRef:clone(application.acceptedSetRef),acceptedSetHash:application.acceptedSetHash,applicationHash:fingerprint(application),total:accepted.items.length,offset,nextOffset:offset+limit<accepted.items.length?offset+limit:null,entries};
 return {...body,manifestHash:fingerprint(body)};
}
module.exports={applicationManifestPage};
