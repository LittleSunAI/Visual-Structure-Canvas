'use strict';
const path=require('node:path');
const {ProjectWorkflowReadonlyReader}=require('../project-workflow/project-readonly-context');
const {UiDesignTaskStore}=require('../ui-design/task-store');
const {UiDesignWorkflowBoundary}=require('../ui-design/workflow-boundary');
const {ContentWorkflowLinks}=require('../project-content/workflow-links');

function createNativeControlCenterLinks({store,layout,contentStoreForContext}){
 const workflow=new ProjectWorkflowReadonlyReader({store,layout});
 return async({records,contexts,queueSnapshot,signal})=>{
  const links=[],issues=[];
  for(const child of records.filter(record=>record.ownerType==='project-workflow'&&record.runId)){
   signal?.throwIfAborted();
   try{
    const context=contexts.get(child.projectId),result=await workflow.run(context,child.nativeProjectId||child.projectId,child.runId,{signal,maxJournalBytes:1024*1024,eventTail:0}),run=result.state;
    if(!run?.executionParent)continue;
    const snapshot=await result.documents.store.readImmutableRevisionReadonly(run.documentRefs.taskSnapshot,{signal});
    let proof;
    if(run.executionParent.ownerType==='ui-design')proof=await UiDesignWorkflowBoundary.verifyReadonlyLink({run,context,store:new UiDesignTaskStore({root:path.join(context.canvasStoreRoot,'ui-design'),projectId:context.projectId}),snapshot,queueSnapshot,signal});
    else proof=await ContentWorkflowLinks.verifyReadonlyLink({run,context,store:await contentStoreForContext(context),snapshot,queueSnapshot,signal});
    const parent=records.find(record=>record.projectId===child.projectId&&record.ownerType===run.executionParent.ownerType&&record.taskId===proof.taskId&&(run.executionParent.ownerType!=='project-content'||record.operationId===proof.operationId));
    if(!parent){issues.push({projectId:child.projectId,taskId:child.taskId,code:'CENTER_PARENT_PAGE_UNAVAILABLE'});continue;}
    links.push({verified:true,parent,child,proof:proof.proof});
   }catch(error){if(signal?.aborted)throw error;issues.push({projectId:child.projectId,taskId:child.taskId,code:'CENTER_PARENT_LINK_UNCONFIRMED'});}
  }
  return {links,issues};
 };
}
module.exports={createNativeControlCenterLinks};
