'use strict';
const {invariant}=require('../multi-project/errors');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {ExperimentalCycleReceiptStore}=require('./cycle-receipt-store');

// An actual preparation is a project operation, never a fabricated task.
// Legacy data without a native operation reference stays unaddressed.
async function readPreparationReadonly({store,context,operationId=null,state=null,execution=null,signal}={}){
 const projectId=String(context.projectId),testingRoot=physicalPath(store.paths(projectId).root);
 state=state||await store.readReadonly(projectId,{signal});if(!state)return null;
 const current=state.preparation,ref=execution?.context?.reference;
 const receipts=new ExperimentalCycleReceiptStore({store}),currentId=current?.operationId||current?.lastOperationId,executionId=execution?.kind==='preparation'&&!ref?.nativeRef?.taskId?ref?.nativeRef?.operationId:null;
 // Continue gives the native service a fresh invocation id under the same
 // durable queue cycle. Follow that exact cycle only when it names this copy.
 let executionReceipt=null;
 if(!operationId&&executionId&&executionId!==currentId){executionReceipt=await receipts.readReadonly(projectId,executionId,{signal});if(executionReceipt?.nativeOperationId!==currentId)executionReceipt=null;}
 const id=operationId||(executionReceipt?executionId:currentId)||(!ref?.nativeRef?.taskId?ref?.nativeRef?.operationId:null);
 if(!id)return null;
 invariant(typeof id==='string'&&id.length<=200&&!/[\r\n\0]/u.test(id)&&state.projectId===projectId&&physicalPath(state.sourceRoot)===physicalPath(context.sourceRoot),'TARGET_MISMATCH','Exact preparation source is unavailable.');
 const receipt=executionReceipt&&id===executionId?executionReceipt:await receipts.readReadonly(projectId,id,{signal});
 invariant(receipt&&receipt.kind==='preparation'&&receipt.continuation?.kind==='preparation'&&receipt.continuation.taskId===null&&receipt.projectId===projectId&&receipt.operationId===id&&receipt.ownerId==='preparation:'+projectId&&receipt.nativeOwnerId===receipt.ownerId&&physicalPath(receipt.sourceRoot)===physicalPath(context.sourceRoot)&&physicalPath(receipt.testingRoot)===testingRoot,'TARGET_MISMATCH','Preparation receipt belongs to another native operation.');
 invariant(testingRoot===physicalPath(store.paths(projectId).root),'CENTER_READ_CHANGED','Preparation storage changed during read.');
 return {state,receipt,operationId:id,projectId,testingRoot,sourceRoot:physicalPath(context.sourceRoot),current:[id,receipt.nativeOperationId].includes(current?.operationId)||[id,receipt.nativeOperationId].includes(current?.lastOperationId)?structuredClone(current):null};
}
function preparationHoldReadonly(execution,{projectId,operationId}){
 const ref=execution?.context?.reference;
 if(execution?.status!=='available'||execution.kind!=='preparation'||execution.taskId!==null||execution.operationId!==operationId||execution.effectUnconfirmed!==false||execution.held!==true||execution.effectStopped!==true||ref?.projectId!==projectId||ref.ownerType!=='experimental-testing'||ref.ownerId!=='preparation:'+projectId||typeof ref.jobId!=='string'||!Number.isSafeInteger(ref.attempt)||ref.attempt<1||!ref.nativeRef||Object.keys(ref.nativeRef).length!==1||ref.nativeRef.operationId!==operationId||!/^sha256:[a-f0-9]{64}$/u.test(execution.revision||''))return null;
 return {schemaVersion:1,projectId,ownerType:'experimental-testing',ownerId:ref.ownerId,operationId,jobId:ref.jobId,attempt:ref.attempt,nativeRef:structuredClone(ref.nativeRef),sourceRevision:execution.revision,held:true,effectStopped:true,stopProofRequired:execution.stopProofRequired===true};
}
module.exports={readPreparationReadonly,preparationHoldReadonly};
