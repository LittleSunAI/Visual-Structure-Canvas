'use strict';
const {invariant}=require('../multi-project/errors'),{fingerprint}=require('./contracts'),{savedPage,savedRevision}=require('../multi-project/control-center-read-utils');
const RESULTS={discuss:['ContentDiscussionResult.v1'],discover:['ContentDiscoveryResult.v1'],evaluate:['ContentEvaluationResult.v1'],prepare:['ContentPreparationResult.v1'],'prepare-and-apply':['ContentApplicationResult.v1','ContentPairedCancellationResult.v1'],apply:['ContentApplicationResult.v1'],import:['ContentImportResult.v1'],receive:['ContentReceiveResult.v1']};
async function readContentLinkedArtifacts({store,projectId,operation,target}){
 const links=[...(operation.resultRef?[{kind:'result',link:operation.resultRef,schemas:RESULTS[operation.type]||[]}]:[]),...(operation.preparationBoundaryRef?[{kind:'preparation',link:operation.preparationBoundaryRef,schemas:['ContentPreparationBoundary.v1']}]:[]),...(operation.materialReviewRefs||[]).map(link=>({kind:'material-review',link,schemas:['ContentMaterialReview.v1']})),...(operation.applicationReviewRefs||[]).map(link=>({kind:'application-review',link,schemas:['ContentApplicationReview.v1']}))];
 const selected=target.reference===undefined?links:links.filter(item=>item.link.fileId===target.reference);
 invariant(target.reference===undefined||typeof target.reference==='string'&&selected.length===1,'TARGET_MISMATCH','Native artifact is not linked to this exact content operation.');
 const source=savedRevision(operation),page=savedPage(selected,target,source),items=[];
 for(const item of page.items){
  const value=await store.readOperationArtifactReadonly(projectId,operation.id,item.link.fileId,{section:'receipts',signal:target.signal});
  invariant(value&&fingerprint(value)===item.link.hash&&item.schemas.includes(value.schemaVersion)&&value.projectId===projectId&&value.taskId===operation.taskId&&value.operationId===operation.id&&value.inputHash===operation.inputHash,'CONTENT_ARTIFACT_CHANGED','Linked content artifact hash, schema or native subject differs.');
  if(value.contentHash!==undefined){const {contentHash,...body}=value;invariant(contentHash===fingerprint(body),'CONTENT_ARTIFACT_CHANGED','Native artifact content hash differs.');}
  if(item.kind==='result')invariant(value.state===item.link.state&&value.state===operation.status,'CONTENT_ARTIFACT_CHANGED','Native whole result has a different state.');
  if(item.kind.endsWith('-review')){
   const inputRef=item.kind==='material-review'?value.reviewInputRef:value.applicationReviewInputRef;
   invariant(value.reviewerInvocationId===item.link.reviewerInvocationId&&inputRef?.hash===item.link.reviewInputHash&&['pass','revise'].includes(value.verdict)&&Array.isArray(value.issues)&&value.issues.every(issue=>typeof issue==='string')&&(value.mechanicalIssues===undefined||Array.isArray(value.mechanicalIssues)),'CONTENT_ARTIFACT_CHANGED','Saved native review lost its exact candidate or reviewer.');
  }
  const recordedVerdict=item.kind.endsWith('-review')?(value.verdict==='pass'&&(value.issues.length||value.mechanicalIssues?.length)?'unverified':value.verdict):null;
  items.push({kind:item.kind,reference:item.link.fileId,hash:item.link.hash,value,recordedVerdict,identityAndHashVerified:true,currentSourceVerified:false});
 }
 return {...page,items,source:'saved-linked-native-content-artifacts',currentSourceVerified:false};
}
module.exports={readContentLinkedArtifacts};

async function readContentSavedTurn({store,projectId,operation,input,target}){
 const turn=operation.turn;
 if(!turn?.receiptRef)return null;
 const fileId='turn-'+require('./contracts').safeId(turn.id);
 invariant(turn.receiptRef.fileId===fileId&&input.roleAssignments?.[turn.role]&&fingerprint(turn.promptRef)===fingerprint(input.roleAssignments[turn.role].promptRef),'CONTENT_NATIVE_RECEIPT_CHANGED','Saved native turn has a different invocation or captured role instruction.');
 invariant((target.reference===undefined||target.reference===fileId)&&(target.channel===undefined||target.channel===turn.role)&&(target.threadId===undefined||target.threadId===turn.threadId)&&(target.turnId===undefined||target.turnId===turn.turnId),'TARGET_MISMATCH','Select the exact recorded content role/turn.');
 const value=await store.readOperationArtifactReadonly(projectId,operation.id,fileId,{section:'receipts',signal:target.signal,maxBytes:2*1024*1024});
 invariant(value&&fingerprint(value)===turn.receiptRef.hash&&value.schemaVersion==='ContentNativeTurnReceipt.v1'&&value.projectId===projectId&&value.taskId===operation.taskId&&value.operationId===operation.id&&value.inputHash===operation.inputHash&&value.id===turn.id&&value.role===turn.role&&fingerprint(value.promptRef)===fingerprint(turn.promptRef)&&fingerprint(value.reviewInputRef||null)===fingerprint(turn.reviewInputRef||null)&&value.native?.threadId===turn.threadId&&value.native.turnId===turn.turnId&&value.native.status===turn.receiptRef.nativeStatus,'CONTENT_NATIVE_RECEIPT_CHANGED','Saved native receipt hash, input or exact role/turn differs.');
 invariant(value.native.status==='not-started'?value.native.nativeNotDispatched===true&&value.native.nativeTerminalConfirmed===false&&!turn.turnId&&value.result===null:value.native.nativeTerminalConfirmed===true&&['completed','interrupted','failed'].includes(value.native.status),'CONTENT_NATIVE_RECEIPT_CHANGED','Saved native turn outcome is invalid.');
 return {reference:fileId,hash:turn.receiptRef.hash,value,identityAndHashVerified:true,currentSourceVerified:false};
}
module.exports.readContentSavedTurn=readContentSavedTurn;
