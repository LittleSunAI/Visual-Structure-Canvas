"use strict";
const {isApplicationOperation}=require('./paired-application-input');
const {randomUUID}=require("node:crypto");
const {invariant}=require("../multi-project/errors");
const {physicalPath}=require("../multi-project/model-source-permissions");
const {withModelTurnAdmission}=require("../multi-project/model-turn-admission");
const {INSTRUCTION_SCOPES}=require("../codex/instruction-scope");
const {ROLES}=require("./roles");
const {resultSchema}=require("./instructions");

function roleScope(binding,type,role) {
  invariant(ROLES.includes(role),"CONTENT_ROLE_INVALID","Unknown Content role.");
  invariant(role!=="executor","CONTENT_EXECUTOR_NATIVE_CHANNEL","Execution is delegated to the linked native Workflow, never an independent Content model turn.");
  const liveSource=!["discuss","receive"].includes(type) && ["analyst","implementation-reviewer"].includes(role);
  const artifact=binding.claims.find(claim=>claim.domain==="documents" && claim.namespace==="project-content-artifacts" && physicalPath(claim.resourceRoot)===binding.artifactRoot);
  const runtime=binding.claims.find(claim=>claim.domain==="documents" && claim.namespace==="project-content-runtime" && physicalPath(claim.resourceRoot)===binding.operationRoot);
  invariant(artifact && runtime,"CONTENT_BINDING_MISSING","Role needs its captured native operation and artifact scopes.");
  const claims=[{...runtime,mode:"write"},{...artifact,mode:type!=="discuss"&&role==="editor"?"write":"read"}];
  if(liveSource) {
    const sources=binding.claims.filter(claim=>claim.domain==="source");
    invariant(sources.length && sources.every(claim=>claim.resourceRoot && claim.confidence==="exact"),"CONTENT_ROLE_SCOPE_INVALID","This operation did not capture live source analysis access.");
    claims.push(...sources.map(claim=>({...claim,mode:"read"})));
  }
  return {claims,modelRoot:liveSource&&!["discover","evaluate"].includes(type)?binding.sourceRoot:binding.artifactRoot};
}

// One admitted provider turn only. The native runner owns durable invocation
// receipts, continuation and controls; this adapter is not a second scheduler.
class ContentRoleTurnAdapter {
  constructor({adapter,promptPins,admission,runtimes,context,executionContext,modelCapabilities=null,advisorMetadata=null}) {
    invariant(adapter && promptPins && admission && runtimes && context && executionContext,"CONTENT_TURN_BOUNDARY_REQUIRED","Role turns need the existing native model and project boundaries.");
    Object.assign(this,{adapter,promptPins,admission,runtimes,context,executionContext,modelCapabilities,advisorMetadata});this.active=new Map();
  }
  run({ref,role,permit,signal=null,prepared=null},operation) {
    invariant(typeof operation==="function" && typeof permit?.validate==="function","CONTENT_TURN_BOUNDARY_REQUIRED","A native full-cycle permit is required.");
    const key=`${ref.projectId}/${ref.nativeRef?.taskId}/${role}`;
    invariant(!this.active.has(key),"CONTENT_ROLE_BUSY","The addressed role already has a provider turn; additional messages belong in its native mailbox.");
    const pending=this.execute({ref,role,permit,signal,prepared},operation).finally(()=>{if(this.active.get(key)===pending)this.active.delete(key);});
    this.active.set(key,pending);return pending;
  }
  async execute({ref,role,permit,signal,prepared},operation) {
    const saved=await this.adapter.read(ref),{input,binding}=saved,scope=roleScope(binding,saved.operation.type,role);
    const applicationReview=isApplicationOperation(saved.operation);
    if(applicationReview){invariant(role==='implementation-reviewer'&&this.applicationSnapshots,'CONTENT_APPLICATION_REVIEW_UNAVAILABLE','Application review requires its native candidate input provider.');require('./application-review-snapshot').validateApplicationReviewContext(saved,prepared);invariant(require('./contracts').fingerprint(saved.operation.turn?.reviewInputRef||null)===require('./contracts').fingerprint(prepared.link),'CONTENT_APPLICATION_REVIEW_CHANGED','Reviewer turn lost its immutable candidate input.');}
    const discovery=["discover","evaluate"].includes(saved.operation.type);
    const search=saved.operation.type==='receive'&&require('./receiving-plan').isSearchReceiving(input.receiving);
    const validateSearch=async current=>{invariant(role==='analyst'&&require('./contracts').fingerprint(await require('./search-context').prepareSearchContext(this.adapter.service.store,ref,current))===require('./contracts').fingerprint(prepared),'CONTENT_SEARCH_CONTEXT_CHANGED','Search context changed before native model dispatch.');};
    if(search)await validateSearch(saved);
    const preparation=!applicationReview&&["prepare","prepare-and-apply"].includes(saved.operation.type)&&saved.input.preparation?.jobs.length>0;
    if(preparation)require('./preparation-capability').assertPreparationInput(input);
    if(preparation){invariant(["editor","material-reviewer"].includes(role),"CONTENT_PREPARATION_ROLE_INVALID","Preparation uses its editor and independent material reviewer.");if(role==="material-reviewer")require("./preparation-review-snapshot").validatePreparedReviewContext(saved,prepared);}
    if(discovery){invariant(role==="analyst","CONTENT_ROLE_SCOPE_INVALID","Discovery uses only its captured analyst.");require("./discovery-tools").validateDiscoveryPublication(saved,prepared);}
    if(saved.operation.type==="discuss")invariant(role===require("./discussion-role").discussionRole(input.request.payload),"CONTENT_ROLE_SCOPE_INVALID","A discussion cannot change its captured role address.");
    const workspace=saved.operation.type==="discuss" || discovery || search || preparation || role==="advisor" ? await this.adapter.roleWorkspace(ref,role) : null;
    if(workspace){scope.modelRoot=workspace.root;if(workspace.root!==binding.artifactRoot)scope.claims.push({resourceRoot:workspace.root,domain:"documents",namespace:"project-content-artifacts",mode:"read",confidence:"exact"});}
    const assignment=input.roleAssignments?.[role];
    invariant(assignment,"CONTENT_ROLE_ASSIGNMENT_MISSING","A model turn requires its immutable captured role assignment.");
    const hasImages=preparation&&(input.preparation.importAssignments?.some(a=>a.material.source?.method!=='link'&&a.material.file.type==='image')||input.preparation.jobs.some(job=>job.kind==='existing'&&job.material?.type==='image'));
    const hasLinks=preparation&&input.preparation.importAssignments?.some(a=>a.material.source?.method==='link');
    const hasFiles=preparation&&input.preparation.importAssignments?.some(a=>a.material.source?.method!=='link'&&['audio','video'].includes(a.material.file.type));
    if(hasImages){const capabilities=this.modelCapabilities?.(assignment.modelId);invariant(capabilities?.id===assignment.modelId&&capabilities.inputModalities?.includes('image'),'CONTENT_IMPORT_MODEL_CAPABILITY_UNAVAILABLE','Exact captured model does not advertise actual image input.');scope.claims.push(...binding.claims.filter(c=>c.namespace==='project-content-materials'&&c.mode==='read'));}
    const pin=await this.promptPins.resolve(ref.projectId,assignment.promptRef,role);
    const runtime=this.runtimes.get(ref.projectId),epoch=runtime.contextEpoch;
    let leaseId=null;
    const validate=async()=>{
      const live=this.runtimes.get(ref.projectId,{epoch});
      invariant(live===runtime && live.contextEpoch===epoch && (!live.lifecycle || live.lifecycle==="open") && physicalPath(live.sourceRoot)===binding.sourceRoot && physicalPath(live.canvasStoreRoot)===binding.canvasRoot,"STALE_PROJECT_CONTEXT","Content role belongs to an obsolete project context.");
      const requests=this.admission.snapshot().requests;
      for(const [key,entry] of runtime.activeExecutions) {
        if(entry.operationId!==ref.ownerId || !entry.admissionLeaseId)continue;
        const request=requests.find(item=>item.leaseId===entry.admissionLeaseId);
        if(request && ["completed","error","stopped","paused"].includes(request.status))runtime.activeExecutions.delete(key);
      }
      const current=await this.adapter.read(ref);
      invariant(current.operation.status==="running" && current.operation.inputHash===saved.operation.inputHash && (await this.adapter.service.task(ref.projectId,ref.nativeRef.taskId)).task.currentOperationRef===ref.ownerId,"CONTENT_ROLE_NOT_RUNNING","Content role has no active native operation/input binding.");
      await this.promptPins.resolve(ref.projectId,assignment.promptRef,role);
      if(discovery)require("./discovery-tools").validateDiscoveryPublication(current,prepared);
      if(applicationReview){require('./application-review-snapshot').validateApplicationReviewContext(current,prepared);const review=await this.applicationSnapshots.readPinned(ref,{permit,signal,link:prepared.link});invariant(require('./contracts').fingerprint(review)===require('./contracts').fingerprint(prepared)&&require('./contracts').fingerprint(current.operation.turn?.reviewInputRef||null)===require('./contracts').fingerprint(prepared.link),'CONTENT_APPLICATION_REVIEW_CHANGED','Reviewer input or delivered paths changed while awaiting admission.');}
      if(search)await validateSearch(current);
      if(preparation&&role==="editor")require("./preparation-tools").validatePreparationPublication(current,prepared);
      if(preparation&&role==="material-reviewer"){
        const {ContentPreparationReviewSnapshot,validatePreparedReviewContext}=require("./preparation-review-snapshot");validatePreparedReviewContext(current,prepared);
        const review=await new ContentPreparationReviewSnapshot({adapter:this.adapter,receipts:new (require("./turn-receipts").ContentTurnReceipts)({adapter:this.adapter,resources:this.admission.resources,admission:this.admission})}).read(ref,{required:true,permit,signal});invariant(review.link.hash===prepared.link.hash,"CONTENT_PREPARATION_REVIEW_CHANGED","Review input changed while awaiting admission.");
      }
      if(workspace){const liveWorkspace=await this.adapter.roleWorkspace(ref,role);invariant(liveWorkspace.root===workspace.root && liveWorkspace.operationId===workspace.operationId,"CONTENT_CHANNEL_WORKSPACE_CHANGED","Native workspace changed while awaiting role admission.");}
      const unsettled=requests.find(request=>request.leaseId!==leaseId && request.projectId===ref.projectId && ["running","pausing","unconfirmed"].includes(request.status) && request.resourceParent?.parentOwnerType===ref.ownerType && request.resourceParent?.parentOwnerId===ref.ownerId);
      invariant(!unsettled,unsettled?.status==="unconfirmed"?"CONTENT_NATIVE_UNCONFIRMED":"CONTENT_ROLE_BUSY","An unsettled role turn cannot start another model in its Content cycle.");
      const cycle=permit.validate(scope.claims,{requiresModel:true});
      invariant(cycle.projectId===ref.projectId && cycle.ownerType===ref.ownerType && cycle.ownerId===ref.ownerId,"TARGET_MISMATCH","Role permit belongs to another full-cycle owner.");
      return cycle;
    };
    if(hasImages&&workspace.root!==binding.artifactRoot){const stage=require('./image-input-staging').imageStage(binding,workspace,saved.operation.id);scope.claims.push({...stage.claim,mode:'read'});}
    const cycle=await validate(),ownerId=`${ref.ownerId}:${role}:${randomUUID()}`,imageJobIds=hasImages&&role==='material-reviewer'?require('./preparation-review-scope').reviewJobIds(input,prepared.value):null,readImageSources=async()=>[...await require('./image-references').imageReferences({input,store:this.adapter.service.store,permit,signal,jobIds:imageJobIds}),...await require('./source-image-references').sourceImageReferences({input,sourceRoot:binding.sourceRoot,signal,jobIds:imageJobIds,validate:()=>permit.validate(binding.claims.filter(claim=>claim.domain==='source').map(claim=>({...claim,mode:'read'})),{requiresModel:false})})],imageSources=hasImages?await readImageSources():[],images=hasImages?await require('./image-input-staging').stageRoleImages({adapter:this.adapter,ref,role,images:imageSources,permit,signal}):[];
    const linkSourceArgs={input,store:this.adapter.service.store,permit,signal,jobIds:hasLinks&&role==='material-reviewer'?require('./preparation-review-scope').reviewJobIds(input,prepared.value):null},linkSources=hasLinks?await require('./link-references').linkReferences(linkSourceArgs):[];
    const fileSourceArgs={input,store:this.adapter.service.store,permit,signal,jobIds:hasFiles&&role==='material-reviewer'?require('./preparation-review-scope').reviewJobIds(input,prepared.value):null},fileSources=hasFiles?await require('./file-references').fileReferences(fileSourceArgs):[];
    const mediaSourceArgs={input,sourceRoot:binding.sourceRoot,signal,jobIds:hasFiles&&role==='material-reviewer'?require('./preparation-review-scope').reviewJobIds(input,prepared.value):null,validate:()=>permit.validate(binding.claims.filter(c=>c.domain==='source').map(c=>({...c,mode:'read'})),{requiresModel:false})},mediaSources=hasFiles?await require('./source-media-references').sourceMediaReferences(mediaSourceArgs):[];
    await validate();
    try {const result=await withModelTurnAdmission({admission:this.admission,executionContext:this.executionContext,projectId:ref.projectId,ownerType:"auxiliary",ownerId,parentLease:{resourceLease:cycle},claims:scope.claims,accountGeneration:Number(this.admission.accountGeneration()),signal},async()=>{
      const admitted=this.executionContext.getStore();leaseId=admitted.lease.leaseId;
      await validate();
      runtime.activeExecutions.set(ownerId,Object.freeze({ownerType:"auxiliary",ownerId,operationId:ref.ownerId,role,admissionLeaseId:leaseId}));
      let applicationSourceChecked=false;
      const onStarting=async()=>{await validate();this.admission.validateLease(leaseId,{projectId:ref.projectId,ownerType:"auxiliary",ownerId,requiresModel:true});if(applicationReview&&!applicationSourceChecked){await this.applicationSnapshots.read(ref,{permit,signal,link:prepared.link,required:true});await validate();applicationSourceChecked=true;}if(hasImages){const current=await readImageSources();invariant(require('./contracts').fingerprint(current)===require('./contracts').fingerprint(imageSources),'CONTENT_IMPORT_IMAGE_CHANGED','Typed image references changed before native dispatch.');await require('./image-input-staging').verifyRoleImages(images,{permit,signal});await validate();}if(hasLinks){const current=await require('./link-references').linkReferences(linkSourceArgs);invariant(require('./contracts').fingerprint(current)===require('./contracts').fingerprint(linkSources),'CONTENT_PREPARED_LINK_SOURCE_INVALID','External connection sources changed before native dispatch.');await validate();}if(hasFiles){const current=await require('./file-references').fileReferences(fileSourceArgs);invariant(require('./contracts').fingerprint(current)===require('./contracts').fingerprint(fileSources),'CONTENT_PREPARED_FILE_SOURCE_INVALID','Owned media source changed before native dispatch.');const baseline=await require('./source-media-references').sourceMediaReferences(mediaSourceArgs);invariant(require('./contracts').fingerprint(baseline)===require('./contracts').fingerprint(mediaSources),'CONTENT_SOURCE_MEDIA_CHANGED','Existing media destination changed before native dispatch.');await validate();}};
      const options={instructionScope:INSTRUCTION_SCOPES.ROLE_ISOLATED,ownerKind:"project-content",userRulesLocale:pin.localization?.locale,ownerId:`${ref.projectId}:${ref.nativeRef.taskId}`,taskId:ref.nativeRef.taskId,role,
        projectRoot:scope.modelRoot,workingDirectory:scope.modelRoot,...(workspace?{contentWorkspaceOperationId:workspace.operationId,contentWorkspaceInvocationId:workspace.invocationId}:{}),conversationProjectRoot:binding.sourceRoot,
        accessMode:"readOnly",permissionProfileMode:"scopedReadOnly",networkAccess:true,agentMode:"off",
        modelId:assignment.modelId,reasoningEffort:assignment.reasoningEffort,developerInstructions:pin.body,outputSchema:resultSchema(role),
        enableCanvasTools:false,enableHtmlInspection:false,attachments:images.map(image=>image.attachment),readablePaths:[],signal,onStarting};
      // Reviewer accesses owned immutable references through the bounded
      // native URI reader. Keep its filesystem profile solely on live source;
      // exposing external artifact paths would invalidate scopedReadOnly.
      const validateCall=async params=>{
        await onStarting();
        const turn=(await this.adapter.read(ref,{verifyRuntime:false})).operation.turn,request=this.admission.snapshot().requests.find(value=>value.leaseId===leaseId),native=request?.nativeDispatch;
        invariant(turn?.role===role && turn.startRequested===true && turn.threadId===params.threadId && params.turnId && (turn.turnId||native?.turnId)===params.turnId && (!native?.threadId||native.threadId===params.threadId),"CONTENT_TURN_TARGET_MISMATCH","Host read belongs to another or unacknowledged native invocation.");
      };
      if(search){
        const tools=require('./search-tools').createContentSearchTools({adapter:this.adapter,ref,permit,workspaceRoot:scope.modelRoot,validate:onStarting,validateCall,signal});
        // Bounded inline queries require no host access to old local snapshots.
        options.projectContent=tools.projectContent;
      }else if(discovery){
        const tools=await require("./discovery-tools").createContentDiscoveryTools({adapter:this.adapter,ref,prepared,permit,workspaceRoot:scope.modelRoot,validate:onStarting,validateCall,signal});
        options.snapshotReader=tools.snapshotReader;options.projectContent=tools.projectContent;
      }else if(preparation&&role==="editor"){
        const tools=await require("./preparation-tools").createContentPreparationTools({adapter:this.adapter,ref,prepared,permit,workspaceRoot:scope.modelRoot,validate:onStarting,validateCall,signal});options.snapshotReader=tools.snapshotReader;options.projectContent=tools.projectContent;
      }else if(preparation&&role==="material-reviewer"){
        options.snapshotReader=new (require("./preparation-review-snapshot").ContentPreparationReviewSnapshot)({adapter:this.adapter}).reader(prepared,{workspaceRoot:scope.modelRoot,validate:onStarting,validateCall,signal});
      }else if(saved.operation.type==='discuss'&&role==='advisor'&&this.advisorMetadata){
        const tools=require('./advisor-tools').createContentAdvisorTools({adapter:this.adapter,ref,permit,metadata:this.advisorMetadata,metadataAccess:this.adapter.metadataAccess,workspaceRoot:scope.modelRoot,validate:onStarting,validateCall,signal});options.snapshotReader=tools.snapshotReader;options.projectContent=tools.projectContent;
      }else if(applicationReview){options.snapshotReader=require('./application-review-reader').createApplicationReviewReader({adapter:this.adapter,ref,prepared,snapshots:this.applicationSnapshots,permit,root:scope.modelRoot,validate:onStarting,validateCall,signal});
        if(this.applicationInspection)options.projectContent=this.applicationInspection.tools({ref,prepared,permit,signal,validate:onStarting,validateCall,root:scope.modelRoot});
      }
      else if(saved.operation.type==="discuss" || role==="advisor")options.snapshotReader=require("./scoped-reader").createContentScopedReader({root:scope.modelRoot,validate:onStarting,signal,validateCall});
      // SDK host calls arrive on the connection listener's async chain. Bind
      // them to this already admitted turn and its original project; the
      // reader still revalidates its exact live owner, claims and stop signal.
      // No second admission or same-owner resource exemption is introduced.
      for(const tools of [options.snapshotReader,options.projectContent])if(tools){
        for(const name of ['validateCall','handleTool'])if(typeof tools[name]==='function'){
          const callback=tools[name];tools[name]=(...args)=>this.context.run(runtime,()=>this.executionContext.run(admitted,()=>callback.apply(tools,args)));
        }
      }
      return this.context.run(runtime,async()=>{
        try{return await operation({options,input,assignment,pin,claims:scope.claims,validate:onStarting,admitted});}
        finally{
          // Remote turn terminal/interrupt ACK is not local filesystem IO
          // quiescence. Keep the admitted model/parent until every guarded
          // host read has actually returned or failed; no new scheduler.
          if(options.snapshotReader?.waitForIdle)await options.snapshotReader.waitForIdle();
          if(options.projectContent?.waitForIdle)await options.projectContent.waitForIdle();
        }
      });
    });
      const receipt=this.admission.snapshot().requests.find(value=>value.leaseId===leaseId);
      if(!receipt || !["completed","error","stopped","paused"].includes(receipt.status))throw Object.assign(Error("Native model admission has not durably settled; the Content owner must remain held."),{code:"CONTENT_TURN_RELEASE_UNCONFIRMED",nativeEffectUnknown:true,nativeThreadId:result?.threadId||receipt?.nativeEffect?.threadId||receipt?.nativeDispatch?.threadId||null,nativeTurnId:result?.turnId||receipt?.nativeEffect?.turnId||receipt?.nativeDispatch?.turnId||null});
      return result;
    } finally {
      // Inspect after the shared helper has persisted release. Unknown or a
      // failed release keeps its native owner visible for recovery/Stop.
      const request=leaseId && this.admission.snapshot().requests.find(value=>value.leaseId===leaseId);
      if(request && ["completed","error","stopped","paused"].includes(request.status))runtime.activeExecutions.delete(ownerId);
    }
  }
}
module.exports={ContentRoleTurnAdapter,roleScope};
