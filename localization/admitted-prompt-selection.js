'use strict';
const {PromptSelectionCapture}=require('./prompt-selection-capture');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {isFrozenPromptSnapshot}=require('./prompt-snapshot-contract');
const {assertLocale}=require('./locale-contract');
function changed(){throw Object.assign(new Error('The native instruction owner changed before capture.'),{code:'STALE_PROJECT_CONTEXT'});}

// Uses the existing short metadata broker. No model slot, worker or queue is
// created here. Native workflow IDs are explicitly mapped to catalog owners.
class AdmittedPromptSelection{
 constructor({promptStore,metadataAccess,catalogProjectIdFor,catalog,captureWorkflowParts=false}={}){
  if(!promptStore?.ensureRecordedForLaunch||!metadataAccess?.captureContext||!metadataAccess?.run||typeof catalogProjectIdFor!=='function')throw new TypeError('Exact native prompt storage, metadata admission and owner mapping are required.');
  Object.assign(this,{promptStore,metadataAccess,catalogProjectIdFor});this.capture=new PromptSelectionCapture({promptStore,catalog,captureWorkflowParts});
 }
 async select({projectId,sourceRevision,sourcePolicy,locale,beforeCommit,signal}={}){
  assertLocale(locale);
  if(!['recorded','current-defaults'].includes(sourcePolicy))throw Object.assign(new Error('Native source policy must be explicit.'),{code:'INSTRUCTION_CAPTURE_INVALID'});
  const owner=this.catalogProjectIdFor(projectId);if(!owner)changed();
  const context=await this.metadataAccess.captureContext(owner),sourceFile=physicalPath(this.promptStore.snapshotPath(projectId,sourceRevision));
  const claim=(file,mode)=>({resourceRoot:file,domain:'documents',namespace:'project-conversation-documents',mode,confidence:'exact'});
  const guard=async validate=>{await beforeCommit?.();await validate();if(this.catalogProjectIdFor(projectId)!==owner||physicalPath(this.promptStore.snapshotPath(projectId,sourceRevision))!==sourceFile)changed();};
  const prepared=await this.metadataAccess.run(context,[claim(sourceFile,sourceRevision===1?'write':'read')],async validate=>{
   await guard(validate);
   const source=await this.promptStore.ensureRecordedForLaunch(projectId,sourceRevision,{beforeCommit:()=>guard(validate)});
   if(isFrozenPromptSnapshot(source))return {recordedRevision:source.revision};
   const plan=await this.capture.plan(projectId,{sourceRevision,sourcePolicy,locale});await guard(validate);return {plan};
  },null,{signal});
  if(prepared.recordedRevision)return prepared.recordedRevision;
  const {plan}=prepared,claims=[claim(sourceFile,'read')];
  if(plan.snapshot)claims.push(claim(physicalPath(this.promptStore.snapshotPath(projectId,plan.reference.revision)),'write'));
  return this.metadataAccess.run(context,claims,async validate=>(await this.capture.commit(plan,{beforeCommit:()=>guard(validate)})).revision,null,{signal});
 }
}
module.exports={AdmittedPromptSelection};
