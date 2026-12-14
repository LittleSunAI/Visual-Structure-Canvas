"use strict";
const path=require('node:path'),{invariant}=require('../multi-project/errors'),{physicalPath}=require('../multi-project/model-source-permissions'),{safeId,clone,fingerprint,recordPath}=require('./contracts'),{AtomicJsonStore}=require('../multi-project/atomic-json-store');
const digest=value=>typeof value==='string'&&/^sha256:[a-f0-9]{64}$/u.test(value);
function importAssignments(value){
 invariant(Array.isArray(value)&&value.length<=100,'CONTENT_IMPORT_ASSIGNMENT_INVALID','Use bounded native import assignments, not paths or binary data.');const seen=new Set(),versions=new Map();
 for(const item of value){invariant(item&&Object.keys(item).every(k=>['id','importRef','scope','text'].includes(k)),'CONTENT_IMPORT_ASSIGNMENT_INVALID','Import assignment has unknown fields.');safeId(item.id);invariant(!seen.has(item.id),'CONTENT_IMPORT_ASSIGNMENT_INVALID','Assignment ID is duplicated.');seen.add(item.id);const ref=item.importRef,scope=item.scope;
  invariant(ref&&Object.keys(ref).every(k=>['operationId','resultHash','index'].includes(k))&&digest(ref.resultHash)&&Number.isSafeInteger(ref.index)&&ref.index>=0&&ref.index<100,'CONTENT_IMPORT_ASSIGNMENT_INVALID','Assignment requires an exact import result and index.');safeId(ref.operationId);
  invariant(!versions.has(ref.operationId)||versions.get(ref.operationId)===ref.resultHash,'CONTENT_IMPORT_ASSIGNMENT_INVALID','One import cannot refer to two different whole results.');versions.set(ref.operationId,ref.resultHash);
  invariant(scope&&['task','material','group','new'].includes(scope.kind),'CONTENT_IMPORT_ASSIGNMENT_INVALID','Assignment target is unsupported.');const key={material:'materialId',group:'groupId',new:'instructionId'}[scope.kind];invariant(Object.keys(scope).every(k=>k==='kind'||k===key),'CONTENT_IMPORT_ASSIGNMENT_INVALID','Assignment target does not accept file paths or broad permissions.');if(key)safeId(scope[key]);
  invariant(item.text===undefined||typeof item.text==='string'&&item.text.length<=2048,'CONTENT_IMPORT_ASSIGNMENT_INVALID','Assignment description must be bounded text.');
 }
 return clone(value);
}
function assignmentRefs(assignments){return [...new Map(importAssignments(assignments).map(item=>[item.importRef.operationId,item.importRef])).values()].sort((a,b)=>a.operationId.localeCompare(b.operationId)).map(({operationId,resultHash})=>({operationId,resultHash}));}
function importReadClaims(root,refs,{materials=false}={}){
 return refs.flatMap(ref=>{safeId(ref.operationId);invariant(digest(ref.resultHash),'CONTENT_IMPORT_ASSIGNMENT_INVALID','Import reference needs its exact result hash.');const claims=['operations','inputs'].map(kind=>({resourceRoot:physicalPath(recordPath(root,kind,ref.operationId)),domain:'documents',namespace:'project-content-documents',mode:'read',confidence:'exact'}));claims.push({resourceRoot:physicalPath(path.join(root,'artifacts','operations',ref.operationId)),domain:'documents',namespace:'project-content-artifacts',mode:'read',confidence:'exact'});if(materials)claims.push(require('./owned-material-cache').cacheClaim(path.join(root,'artifacts','operations',ref.operationId,'cache','materials'),'read'));return claims;});
}
async function captureImportAssignments({records,store,projectId,task,assignments=task.importAssignments||[],assertArtifactRead=null}){
 const values=importAssignments(assignments),proofs=new Map(),captured=[];
 for(const value of values){
  if(value.scope.kind==='group')invariant(task.groups.some(group=>group.id===value.scope.groupId),'CONTENT_IMPORT_ASSIGNMENT_TARGET_MISSING','Assigned group no longer belongs to this task.');
  if(value.scope.kind==='material')invariant(task.selectedMaterialIds.includes(value.scope.materialId)||task.groups.some(group=>group.materialIds?.includes(value.scope.materialId)),'CONTENT_IMPORT_ASSIGNMENT_TARGET_MISSING','Select the destination material before assigning its import.');
  if(value.scope.kind==='new'){invariant(task.instructionIds.includes(value.scope.instructionId),'CONTENT_IMPORT_ASSIGNMENT_TARGET_MISSING','New destination instruction belongs to another task.');const instruction=await records.read('instructions',value.scope.instructionId);invariant(instruction?.taskId===task.id&&instruction.scope?.kind==='new','CONTENT_IMPORT_ASSIGNMENT_TARGET_MISSING','Assignment needs its existing new-content instruction.');}
  const key=value.importRef.operationId;let proof=proofs.get(key);
  if(!proof){const operation=await records.read('operations',key),input=await records.read('inputs',key);
   invariant(operation?.projectId===projectId&&operation.taskId===task.id&&['import','receive'].includes(operation.type)&&['completed','cancelled'].includes(operation.status)&&operation.resultRef?.hash===value.importRef.resultHash&&input&&operation.inputHash===fingerprint(input)&&input.request?.projectId===projectId&&input.request.taskId===task.id&&input.request.commandId===operation.commandId&&input.request.type===operation.type&&input.requestHash===operation.requestHash,'CONTENT_IMPORT_ASSIGNMENT_CHANGED','Assignment does not match its native whole import identity.');
   await assertArtifactRead?.(key);const file=await store.operationArtifactPath(projectId,key,operation.resultRef.fileId,{section:'receipts'}),whole=await new AtomicJsonStore({filePath:file}).read(null);
   const ref={projectId,ownerType:'project-content',ownerId:key,nativeRef:{taskId:task.id,operationId:key}},saved=operation.type==='receive'?await require('./receiving-plan').resolveReceivingSaved(store,ref,{operation,input},{historical:true,allowIncomplete:true}):{operation,input};
   require('./receive-results').receiveResultsClass(operation.type).prototype.validate.call(null,ref,saved,whole);
   if(operation.type==='receive')await require('./receive-results').readReceiveAssignmentAck(store,ref,saved,whole);
   if(operation.type==='receive'&&saved.receiving.method==='link')await require('./receive-results').readReceiveLinkEvidence(store,ref,saved,whole.items);
   proof={operation,whole};proofs.set(key,proof);
  }
  invariant(proof.operation.resultRef.hash===value.importRef.resultHash,'CONTENT_IMPORT_ASSIGNMENT_CHANGED','Mixed versions of one import are not interchangeable.');const material=proof.whole.items[value.importRef.index];invariant(material&&material.index===value.importRef.index,'CONTENT_IMPORT_ASSIGNMENT_CHANGED','Cancelled/missing import item is not available.');captured.push({...value,material:clone(material)});
 }
 return captured;
}
function appliesToJob(assignment,job,groups){const scope=assignment.scope;return scope.kind==='task'||scope.kind==='material'&&scope.materialId===job.materialId||scope.kind==='group'&&groups.some(group=>group.id===scope.groupId&&group.materialIds?.includes(job.materialId))||scope.kind==='new'&&job.instructions.some(i=>i.id===scope.instructionId);}
module.exports={importAssignments,assignmentRefs,importReadClaims,captureImportAssignments,appliesToJob};
