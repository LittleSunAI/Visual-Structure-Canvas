'use strict';
const path=require('node:path');
const {invariant}=require('../multi-project/errors');
const {fingerprint,recordPath}=require('./contracts');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {importReadClaims}=require('./import-assignments');
const {validateApplicationInput}=require('./application-input');

// Derived only from the immutable accepted subset and the native owned root.
// Does not acquire permissions, decode media, read original import files or
// reserve drafts. Native staging must separately verify every referenced byte.
function applicationReadClaims(application,root,{projectId,taskId}={}){
 validateApplicationInput(application,{projectId,taskId});
 invariant(path.isAbsolute(root),'CONTENT_ROOT_REQUIRED','Accepted readers require the native owned storage root.');
 const refs=new Map(),accepted=application.acceptedSetSnapshot;
 for(const {prepared} of accepted.items){
  const source=prepared.schemaVersion==='ContentPreparedImage.v1'?prepared.image:prepared.schemaVersion==='ContentPreparedFile.v1'?prepared.file:prepared.schemaVersion==='ContentPreparedLink.v1'?prepared.link:null;
  if(!source)continue;
  const ref=source.importRef,materials=prepared.schemaVersion!=='ContentPreparedLink.v1',previous=refs.get(ref.operationId);
  invariant(!previous||previous.resultHash===ref.resultHash,'CONTENT_ACCEPTED_SET_CHANGED','One accepted source cannot declare two different whole results.');
  refs.set(ref.operationId,{operationId:ref.operationId,resultHash:ref.resultHash,materials:materials||previous?.materials===true});
 }
 const claims=[{resourceRoot:physicalPath(recordPath(root,'accepted',application.acceptedSetRef.id)),domain:'documents',namespace:'project-content-documents',mode:'read',confidence:'exact'}];
 if(refs.size)claims.push({resourceRoot:physicalPath(recordPath(root,'inputs',accepted.sourceOperationId)),domain:'documents',namespace:'project-content-documents',mode:'read',confidence:'exact'});
 for(const ref of refs.values())claims.push(...importReadClaims(root,[ref],{materials:ref.materials}));
 return [...new Map(claims.map(claim=>[fingerprint(claim),claim])).values()];
}
module.exports={applicationReadClaims};
