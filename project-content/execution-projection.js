"use strict";
const {invariant}=require("../multi-project/errors");
const {safeId,clone}=require("./contracts");
const {activityTexts,completedToolCaption}=require("../codex/activity-progress");
// Read-only projection of native ownership; never starts or reconciles work.
class ContentExecutionProjection {
  constructor({service,adapter,coordinator,conversations,importedReader=null,liveReader=()=>null}) {Object.assign(this,{service,adapter,coordinator,conversations,importedReader,liveReader});this.nativeExecution=null;}
  async conversation(projectId,taskId,options){
    if(options.role!=='executor')return this.conversations.read(projectId,taskId,options);
    invariant(this.nativeExecution,'CONTENT_EXECUTOR_NATIVE_CHANNEL','Linked native channel is not connected.');
    return this.nativeExecution.conversation(projectId,taskId,options);
  }
  async preparationPage(projectId,{taskId,operationId,offset=0,limit=50,jobId=null}){
    safeId(projectId);safeId(taskId);safeId(operationId);
    invariant(Number.isSafeInteger(offset)&&offset>=0&&Number.isSafeInteger(limit)&&limit>=1&&limit<=50,'CONTENT_INVALID_CURSOR','Preparation pages are bounded native offsets.');
    const operation=await this.service.store.read(projectId,'operations',operationId);
    invariant(operation?.taskId===taskId&&['prepare','prepare-and-apply'].includes(operation.type),'CONTENT_TARGET_MISMATCH','Prepared materials belong to another task or operation.');
    const paired=operation.type==='prepare-and-apply',resultLink=paired?operation.preparationBoundaryRef:operation.resultRef;
    invariant((paired?operation.status!=='cancelled'&&operation.status!=='failed':operation.status==='completed')&&resultLink,'CONTENT_PREPARATION_INCOMPLETE','Only a completed independent whole review can be presented for acceptance.');
    const runner=this.adapter.runner;invariant(runner?.preparationResults,'CONTENT_RUNTIME_NOT_READY','Preparation reader is not connected.');
    const ref=require('./queue-adapter').contentReference(operation),readProof=()=>paired?runner.pairedBoundary.read(ref,{required:true}):runner.preparationResults.read(ref,{required:true}),result=await readProof();
    const binding=(await this.adapter.read(ref,{verifyRuntime:false})).binding,held=paired&&this.coordinator?.resources.activeForProject(projectId).some(owner=>owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId),permit=held?runner.pairedAcceptance.nativePermit(ref):null;
    invariant(result.state===(paired?'reviewed':'completed')&&result.materialsReviewed===true,'CONTENT_PREPARATION_INCOMPLETE','Prepared view needs its whole independent verdict.');
    const {items}=await require('./preparation-review-snapshot').readPreparedMaterials({adapter:this.adapter,ref,validate:()=>permit?.validate(binding.claims,{requiresModel:false}),verifyImage:params=>require('./prepared-image-access').verifyPreparedImageAccess({...params,adapter:this.adapter,receipts:runner.receipts,ref,permit}),verifyLink:params=>require('./prepared-link-access').verifyPreparedLinkAccess({...params,adapter:this.adapter,receipts:runner.receipts,ref,permit}),verifyFile:params=>require('./prepared-file-access').verifyPreparedFileAccess({...params,adapter:this.adapter,receipts:runner.receipts,ref,permit})});
    if(jobId!==null){
      safeId(jobId);const item=items.find(item=>item.job.id===jobId);invariant(item,'CONTENT_TARGET_MISMATCH','Preview job is not in this reviewed version.');let preview={kind:'text',markdown:true,content:item.value.content};
      if(item.value.schemaVersion==='ContentPreparedImage.v1'){
        invariant(this.importedReader,'CONTENT_RUNTIME_NOT_READY','Prepared image preview needs the existing owned-material reader.');const image=item.value.image,source=image.importRef;
        const read=await this.importedReader.page(projectId,{type:'imported-page',taskId,operationId:source.operationId,resultHash:source.resultHash,index:source.index});preview=read.preview;
        invariant(preview?.kind==='image'&&preview.hash===item.value.contentHash.slice(7)&&preview.container===image.container&&preview.width===image.width&&preview.height===image.height,'CONTENT_PREPARED_ARTIFACT_CHANGED','Prepared preview differs from its exact reviewed image.');
      }
      if(item.value.schemaVersion==='ContentPreparedLink.v1'){
        const {material,description}=item.value.link,evidence=material.link.evidence;
        preview={kind:'external-link',resourceType:material.file.type,url:material.source.url,finalUrl:evidence.finalUrl,description,availability:{status:evidence.status,checkedAt:evidence.checkedAt},downloaded:false,formatValidated:false,remoteMediaReviewed:false,actualDisplayChecked:false};
      }
      if(item.value.schemaVersion==='ContentPreparedFile.v1'){
        const {material,description}=item.value.file;preview={kind:'owned-media-file',resourceType:material.file.type,hash:material.asset.hash,byteLength:material.asset.byteLength,description,binaryHashesVerified:true,mediaDecoded:false,formatValidated:false,semanticReviewed:false,actualDisplayChecked:false};
      }
      invariant((await this.service.store.read(projectId,'operations',operationId))?.[paired?'preparationBoundaryRef':'resultRef']?.hash===resultLink.hash,'CONTENT_PREPARATION_INCOMPLETE','Prepared result changed while reading its preview.');await readProof();
      return clone({projectId,taskId,operationId,operationType:operation.type,resultHash:resultLink.hash,job:item.job,preparedRef:item.link,preview,checks:item.value.checks,applied:false});
    }
    return clone({projectId,taskId,operationId,operationType:operation.type,resultHash:resultLink.hash,inputHash:operation.inputHash,total:items.length,offset,nextOffset:offset+limit<items.length?offset+limit:null,items:items.slice(offset,offset+limit).map(({job,link,value})=>({jobId:job.id,title:job.destination?.usage||job.material?.title||job.id,scope:job.scope?.kind||job.kind,contentHash:link.contentHash,checks:value.checks})),materialsReviewed:true,applied:false});
  }
  async evaluationReport(projectId,{taskId,operationId}){
    safeId(projectId);safeId(taskId);safeId(operationId);
    const operation=await this.service.store.read(projectId,"operations",operationId);
    invariant(operation?.taskId===taskId&&operation.type==="evaluate","CONTENT_TARGET_MISMATCH","Report belongs to another task or operation.");
    const runner=this.adapter.runner;
    invariant(runner?.evaluationPublication&&runner?.evaluationResults,"CONTENT_RUNTIME_NOT_READY","Native evaluation report reader is not connected.");
    const ref=require("./queue-adapter").contentReference(operation),report=await runner.evaluationPublication.read(ref);
    invariant(report,"CONTENT_EVALUATION_REPORT_PENDING","Evaluation report is not committed yet.");
    const result=operation.resultRef?await runner.evaluationResults.read(ref,{required:true}):null;
    return clone({projectId,taskId,operationId,report,wholeConfirmed:operation.status==="completed"&&result?.state==="completed",state:operation.status});
  }
  async read(projectId,taskId) {
    safeId(projectId);safeId(taskId);
    const detail=await this.service.task(projectId,taskId),op=detail.operation;
    const jobs=this.coordinator.queue.snapshot().jobs.filter(job=>job.projectId===projectId && job.ownerType==="project-content" && job.nativeRef.taskId===taskId);
    const job=op ? jobs.find(value=>value.ownerId===op.id && value.nativeRef.operationId===op.id && value.commandId===op.commandId) : null;
    invariant(!job || job.nativeRef.taskId===taskId,"CONTENT_TARGET_MISMATCH","Execution projection belongs to another task.");
    const channels=await Promise.all(require("./roles").ROLES.filter(role=>role!=="executor").map(async role=>{
      const history=await this.conversations.describe(projectId,taskId,{role});
      return {role,total:history.total,threadId:history.threadId,revision:history.channelRevision,sendSupported:this.adapter.runner?.supports("discuss")===true};
    }));
    let receipt=null,receiptError=null;
    if(op?.turn?.receiptRef && this.adapter.runner?.receipts)try{receipt=await this.adapter.runner.receipts.readReceipt({projectId,ownerType:"project-content",ownerId:op.id,commandId:op.commandId,nativeRef:{taskId,operationId:op.id}},op);}
    catch(error){receiptError={code:error.code||"CONTENT_RECEIPT_UNAVAILABLE",message:String(error.message)};}
    let live=null,liveError=null;
    if(op?.turn?.threadId && op.turn.turnId && !op.turn.receiptRef)try{live=await this.liveReader(projectId,taskId,op);}
    catch(error){liveError={code:error.code||"CONTENT_LIVE_UNAVAILABLE",message:String(error.message)};}
    let presentation=null,presentationError=null;if(receipt)try{const messageId=require('./conversations').messageIdFor(taskId,receipt.role,'assistant',receipt.id),message=await this.service.store.readReadonly(projectId,'chat-messages',messageId);presentation=require('./turn-presentation').contentMessagePresentation(receipt,message);}catch(error){presentationError={code:error.code||'CONTENT_MESSAGE_UNAVAILABLE',message:String(error.message)};}
    const commentary=typeof receipt?.result?.turnCommentary==="string"?receipt.result.turnCommentary:"",activities=receipt?.result?.activities||[];
    const publicMessages=commentary?[{id:`${receipt.id}:commentary`,kind:"commentary",text:commentary}]:[];
    for(const [index,activity]of activities.entries()){
      const text=activityTexts(activity,"completed").detailedText;
      if(!text)continue;
      const toolCaption=completedToolCaption(activity);
      publicMessages.push({id:`${receipt.id}:activity:${index}`,kind:"activity",text,...(toolCaption?{toolCaption}:{})});
    }
    let executor={available:false,reason:'Дочернее Внедрение ещё не подключено.'};
    if(this.nativeExecution)try{executor=await this.nativeExecution.read(projectId,taskId,op);}
    catch(error){executor={available:false,reason:String(error.message),error:{code:error.code||'CONTENT_NATIVE_PROJECTION_UNAVAILABLE',message:String(error.message)}};}
    if(this.nativeExecution)channels.push({role:'executor',total:executor.total||0,threadId:executor.threadId||null,revision:executor.channelRevision||0,sendSupported:false,readOnly:true,available:executor.available});
    return clone({projectId,taskId,taskRevision:detail.task.revision,operation:op,job:job||null,channels,operations:{receive:{file:this.adapter.runner?.supports("receive",{receiving:{method:"file"}})===true,link:this.adapter.runner?.supports("receive",{receiving:{method:"link"}})===true,search:{file:this.adapter.runner?.supports('receive',{receiving:{method:'file',searches:[]}})===true,link:this.adapter.runner?.supports('receive',{receiving:{method:'link',searches:[]}})===true}},import:this.adapter.runner?.supports("import")===true,discover:this.adapter.runner?.supports("discover")===true,evaluate:this.adapter.runner?.supports("evaluate")===true,prepare:this.adapter.runner?.supports("prepare")===true,"prepare-and-apply":this.adapter.runner?.supports("prepare-and-apply")===true,apply:this.adapter.runner?.supports("apply")===true},
      evidence:receipt?{id:receipt.id,native:receipt.native,presentation,presentationError,modelId:receipt.result?.modelId??null,reasoningEffort:receipt.result?.reasoningEffort??null,partial:publicMessages.length>60||publicMessages.some(m=>m.text.length>2000),publicMessages:publicMessages.slice(-60).map(m=>({...m,text:m.text.slice(0,2000)}))}:null,
      receiptError,live,liveError,executor});
  }
}
module.exports={ContentExecutionProjection};
