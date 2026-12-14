'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const path=require('node:path');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {invariant}=require('../multi-project/errors');
const {fingerprint,recordData,clone,serialize}=require('./contracts');

const APPLICATION_INSPECTION_TOOLS=[{type:'function',name:'content_inspect_html',description:'Inspect the actual completed local HTML candidate in an isolated Electron DOM. htmlPath must be project-relative (.html/.htm/.md/.markdown), not absolute or a canvas-content URI. Markdown uses Canvas SafeMarkdown and escapes raw HTML. No screenshots, Node, external network or product writes. Return bounded observations/assertions of rendered content, including local iframe content, computed styles and geometry. This is DOM evidence, not an image or proof of subjective beauty.',inputSchema:{type:'object',properties:{jobIds:{type:'array',minItems:1,maxItems:100,uniqueItems:true,items:{type:'string'}},htmlPath:{type:'string'},inspectionScript:{type:'string',minLength:1,maxLength:16000},width:{type:'integer',minimum:320,maximum:3840},height:{type:'integer',minimum:240,maximum:2160}},required:['jobIds','htmlPath','inspectionScript'],additionalProperties:false}}];
const toolsForApplicationInspection=options=>options?.schemaVersion==='ContentApplicationInspectionTools.v1'?APPLICATION_INSPECTION_TOOLS:[];

// Uses the existing sandboxed renderer. A completed local inspection is linked
// before returning to the exact reviewer; no second execution engine or source
// artifact. These immutable observations never complete the parent themselves.
class ContentApplicationInspection {
 constructor({adapter,snapshots,inspectHtml}){invariant(typeof inspectHtml==='function','CONTENT_INSPECTION_UNAVAILABLE','Native DOM inspection provider is required.');Object.assign(this,{adapter,snapshots,inspectHtml});this.store=adapter.service.store;}
 async inspect({ref,prepared,permit,signal,validate,validateCall,args,call}){
  const check=async()=>{await validateCall(call);await validate();invariant(!signal?.aborted,'OPERATION_STOPPED','DOM inspection stopped.');const saved=await this.adapter.read(ref);invariant(isApplicationOperation(saved.operation)&&saved.operation.status==='running'&&!saved.operation.controlRequest&&!saved.operation.resultRef&&saved.operation.turn?.role==='implementation-reviewer'&&!saved.operation.turn.receiptRef&&saved.operation.turn.startRequested&&saved.operation.turn.threadId===call.threadId&&saved.operation.turn.turnId===call.turnId&&fingerprint(saved.operation.turn.reviewInputRef)===fingerprint(prepared.link),'CONTENT_INSPECTION_CHANGED','DOM inspection lost its exact live reviewer.');return saved;};
  const saved=await check(),turn=saved.operation.turn;
  await this.snapshots.read(ref,{permit,signal,link:prepared.link,required:true});
  invariant(args&&Object.keys(args).every(key=>['jobIds','htmlPath','inspectionScript','width','height'].includes(key)),'CONTENT_INSPECTION_INVALID','Unsupported DOM inspection arguments.');
  invariant(Array.isArray(args.jobIds)&&args.jobIds.length>0&&args.jobIds.length<=100&&new Set(args.jobIds).size===args.jobIds.length&&args.jobIds.every(id=>prepared.value.reviewedJobIds.includes(id)),'CONTENT_INSPECTION_INVALID','DOM evidence must address selected jobs.');
  const {jobIds,...renderArgs}=args;
  const result=await this.inspectHtml({...renderArgs,projectRoot:saved.binding.sourceRoot,signal});await check();
  await this.snapshots.read(ref,{permit,signal,link:prepared.link,required:true});
  invariant(result?.screenshots===0&&result.inspection&&typeof result.inspection==='object'&&!Array.isArray(result.inspection)&&Object.keys(result.inspection).length>0,'CONTENT_INSPECTION_INVALID','DOM provider must return actual bounded observations without capture.');
  const value={schemaVersion:'ContentApplicationInspection.v1',projectId:ref.projectId,taskId:saved.operation.taskId,operationId:ref.ownerId,reviewInputRef:clone(prepared.link),reviewerInvocationId:turn.id,threadId:call.threadId,turnId:call.turnId,request:clone(args),result:clone(result)},link={fileId:`application-inspection-${fingerprint(value).slice(7,47)}`,hash:fingerprint(value),reviewInputHash:prepared.link.hash,reviewerInvocationId:turn.id};
  invariant(Buffer.byteLength(serialize(value))<=this.store.maxRecordBytes,'CONTENT_RECORD_TOO_LARGE','DOM observations exceed the native record limit.');
  const file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,link.fileId,{section:'receipts'}),json=new AtomicJsonStore({filePath:file}),prior=await json.read(null);invariant(!prior||fingerprint(prior)===link.hash,'CONTENT_INSPECTION_CHANGED','Immutable DOM observations differ.');await check();if(!prior)await json.write(value);invariant(fingerprint(await json.read(null))===link.hash,'CONTENT_INSPECTION_CHANGED','DOM observations were not read back.');
  await this.store.withProject(ref.projectId,async records=>{permit.validate(saved.binding.claims,{requiresModel:true});const operation=await records.read('operations',ref.ownerId);invariant(operation.status==='running'&&!operation.controlRequest&&!operation.resultRef&&operation.turn?.id===turn.id&&!operation.turn.receiptRef&&fingerprint(operation.turn.reviewInputRef)===fingerprint(prepared.link)&&(await records.read('tasks',operation.taskId)).currentOperationRef===ref.ownerId,'CONTENT_INSPECTION_CHANGED','DOM observations lost their native head before CAS.');if(!operation.applicationInspectionRefs?.some(item=>fingerprint(item)===fingerprint(link)))await records.save('operations',operation.id,{...recordData(operation),applicationInspectionRefs:[...(operation.applicationInspectionRefs||[]),link]},operation.revision);});
  await check();return {ref:link,...result};
 }
 tools({ref,prepared,permit,signal,validate,validateCall,root}){
  const pending=new Set();return {schemaVersion:'ContentApplicationInspectionTools.v1',root:path.resolve(root),taskId:ref.nativeRef.taskId,validateCall,async waitForIdle(){while(pending.size)await Promise.allSettled([...pending]);},handleTool:(name,args,call)=>{const promise=Promise.resolve().then(()=>{invariant(name==='content_inspect_html'&&call?.tool===name,'CONTENT_INSPECTION_INVALID','Only the bound DOM tool is available.');return this.inspect({ref,prepared,permit,signal,validate,validateCall,args,call});}).finally(()=>pending.delete(promise));pending.add(promise);return promise;}};
 }
}
async function readApplicationInspections({store,ref,operation,turn,snapshot}){
 const links=(operation.applicationInspectionRefs||[]).filter(link=>link.reviewerInvocationId===turn.id&&link.reviewInputHash===snapshot.link.hash),observations=[];
 for(const link of links){const file=await store.operationArtifactPath(ref.projectId,ref.ownerId,link.fileId,{section:'receipts'}),value=await new AtomicJsonStore({filePath:file}).read(null);invariant(value&&fingerprint(value)===link.hash&&link.fileId===`application-inspection-${link.hash.slice(7,47)}`&&value.schemaVersion==='ContentApplicationInspection.v1'&&value.projectId===ref.projectId&&value.operationId===ref.ownerId&&value.taskId===operation.taskId&&value.reviewerInvocationId===turn.id&&value.threadId===turn.threadId&&value.turnId===turn.turnId&&fingerprint(value.reviewInputRef)===fingerprint(snapshot.link)&&value.result?.screenshots===0,'CONTENT_INSPECTION_CHANGED','DOM evidence belongs to another candidate, turn or bytes.');observations.push({link:clone(link),value});}
 return observations;
}
module.exports={ContentApplicationInspection,readApplicationInspections,APPLICATION_INSPECTION_TOOLS,toolsForApplicationInspection};
