'use strict';
const {writeAtomic,withLock}=require('../idea-architect/atomic-store'),{assertLocale}=require('./locale-contract'),{InstructionCatalog}=require('./instruction-catalog');
const {listWorkflowInstructionParts}=require('../project-workflow/project-instruction-parts');
const {digest,same,revisionFor,validateLocalizedPromptSnapshot,isFrozenPromptSnapshot,frozenVersions}=require('./prompt-snapshot-contract');
function fail(code,message){throw Object.assign(new Error(message),{code});}
function freeze(value){if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;}
class PromptSelectionCapture{
 #plans=new WeakSet();
 constructor({promptStore,catalog=new InstructionCatalog(),now=()=>new Date().toISOString(),captureWorkflowParts=false}={}){if(!promptStore?.readReadonly||!promptStore.currentSelectionView||!promptStore.snapshotPath)fail('INSTRUCTION_CAPTURE_INVALID','An exact native prompt store is required.');Object.assign(this,{promptStore,catalog,now,captureWorkflowParts});}
 async plan(projectId,{sourceRevision,sourcePolicy,locale}={}){
  assertLocale(locale);if(!['recorded','current-defaults'].includes(sourcePolicy))fail('INSTRUCTION_CAPTURE_INVALID','Native source policy must be explicit.');const {snapshot:recorded}=await this.promptStore.readReadonly(projectId,sourceRevision);if(!recorded)fail('PROJECT_PROMPT_SNAPSHOT_MISSING','The selected native prompt revision is not recorded.');if(isFrozenPromptSnapshot(recorded))fail('INSTRUCTION_CAPTURE_INVALID','A frozen run selection must be resumed directly, not recaptured.');if(Object.keys(recorded).sort().join('\0')!==['schemaVersion','projectId','revision','entries','createdAt'].sort().join('\0'))fail('INSTRUCTION_CAPTURE_INVALID','Unknown native prompt snapshot fields cannot be discarded.');
  const source=sourcePolicy==='recorded'?recorded:this.promptStore.currentSelectionView(recorded),entries=Object.create(null),builtinIds=[];
  for(const [id,entry]of Object.entries(source.entries)){
   if(['__proto__','constructor','prototype'].includes(id))fail('INSTRUCTION_CAPTURE_INVALID','A saved instruction ID is not a valid native record key.');
   if(entry.isDefault!==true){entries[id]=structuredClone(entry);continue;}
   const translated=this.catalog.resolve(entry,{locale});builtinIds.push(id);entries[id]={...entry,isDefault:false,version:`builtin-capture.v1.${locale}.${sourcePolicy}.s${sourceRevision}.t${translated.translationRevision??0}.${encodeURIComponent(translated.sourceVersion)}.${translated.bodyHash.slice(7,19)}`,baseVersion:translated.sourceVersion,baseHash:translated.sourceHash,body:translated.body,hash:translated.bodyHash};
  }
  const version=this.captureWorkflowParts==='complete-context'?6:this.captureWorkflowParts==='context-v5'?5:this.captureWorkflowParts==='extended'?4:this.captureWorkflowParts?3:2;
  const schemaVersion='ProjectPromptSnapshot.v'+version,definition=frozenVersions[schemaVersion],composed=definition.dependencies!==null;
  const dependencies=composed?Object.fromEntries(listWorkflowInstructionParts().filter(part=>definition.dependencies.includes(part.promptId)).map(part=>[part.promptId,this.catalog.resolve(part,{locale})])):null,hasSnapshot=composed||builtinIds.length>0,dependencySelection=composed?{dependencies,dependencyCount:Object.keys(dependencies).length}:{};
  const selectionHash=digest({projectId,sourceRevision,sourcePolicy,locale,entries,promptCount:Object.keys(entries).length,builtinCount:builtinIds.length,...dependencySelection}),revision=hasSnapshot?revisionFor(selectionHash):sourceRevision,reference={schemaVersion:definition.selection,projectId,sourceRevision,sourcePolicy,revision,locale,selectionHash,promptCount:Object.keys(entries).length,builtinCount:builtinIds.length,...(composed?{dependencyCount:Object.keys(dependencies).length}:{})};
  const createdAt=this.now();if(!Number.isFinite(Date.parse(createdAt)))fail('INSTRUCTION_CAPTURE_INVALID','Invalid capture timestamp.');const result=freeze({schemaVersion:'LocalizedPromptSelectionPlan.v1',reference,sourceRecordHash:digest(recorded),snapshot:hasSnapshot?{schemaVersion,projectId,revision,entries,createdAt,selection:reference,...(composed?{dependencies}:{})}:null});if(result.snapshot)validateLocalizedPromptSnapshot(result.snapshot);this.#plans.add(result);return result;
 }
 async commit(plan,{beforeCommit}={}){
  if(!plan||!this.#plans.has(plan)||beforeCommit!==undefined&&typeof beforeCommit!=='function')fail('INSTRUCTION_CAPTURE_INVALID','Commit requires the exact native plan from this capture instance.');const ref=plan.reference;
  const validate=async()=>{await beforeCommit?.();const {snapshot}=await this.promptStore.readReadonly(ref.projectId,ref.sourceRevision);if(!snapshot||digest(snapshot)!==plan.sourceRecordHash)fail('INSTRUCTION_CAPTURE_SOURCE_CHANGED','The source selection changed before capture was committed.');await beforeCommit?.();};
  await validate();if(!plan.snapshot)return plan.reference;
  const file=this.promptStore.snapshotPath(ref.projectId,ref.revision);
  return withLock(file+'.lock',async()=>{await validate();const {snapshot:existing}=await this.promptStore.readReadonly(ref.projectId,ref.revision);if(existing){if(existing.schemaVersion!==plan.snapshot.schemaVersion||!same(existing.entries,plan.snapshot.entries)||!same(existing.dependencies,plan.snapshot.dependencies)||!Number.isFinite(Date.parse(existing.createdAt))||Object.keys(existing).sort().join('\0')!==Object.keys(plan.snapshot).sort().join('\0'))fail('INSTRUCTION_CAPTURE_COLLISION','A different native snapshot already occupies this revision.');return plan.reference;}await writeAtomic(file,JSON.stringify(plan.snapshot,null,2)+'\n',{beforeCommit:validate});const {snapshot:saved}=await this.promptStore.readReadonly(ref.projectId,ref.revision);if(!same(saved,plan.snapshot))fail('INSTRUCTION_CAPTURE_WRITE_FAILED','Recorded instruction capture differs from the prepared snapshot.');return plan.reference;});
 }
}
module.exports={PromptSelectionCapture};
