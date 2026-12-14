"use strict";
const fs=require("node:fs/promises"),{constants}=require("node:fs"),path=require("node:path"),{randomBytes}=require("node:crypto");
const {invariant}=require("../multi-project/errors"),{physicalPath}=require("../multi-project/model-source-permissions");
const {fingerprint,serialize}=require("./contracts"),{ContentSourceInventory}=require("./source-inventory"),{publishAnalysisSnapshot}=require("./analysis-snapshot");

// Only the existing native owner invokes this preparation helper. No queue,
// model, catalog write, reviewer verdict or per-tool execution engine is added.
class ContentAnalysisCache {
  constructor({adapter,codeMapService,ownedRoots=[],validateRuntime=()=>{}}){Object.assign(this,{adapter,codeMapService,ownedRoots,validateRuntime});this.store=adapter.service.store;this.pending=new Map();}
  ensure(ref,permit,{signal=null}={}){
    const key=`${ref.projectId}/${ref.ownerId}`;
    const prior=this.pending.get(key);
    if(prior){invariant(prior.permit===permit&&prior.signal===signal,"CONTENT_ANALYSIS_BUSY","A different native permit cannot adopt unfinished local snapshot IO.");return prior.pending;}
    const entry={permit,signal};entry.pending=this.prepare(ref,permit,{signal}).finally(()=>{if(this.pending.get(key)===entry)this.pending.delete(key);});this.pending.set(key,entry);return entry.pending;
  }
  async prepare(ref,permit,{signal}){
    const saved=await this.adapter.read(ref),{input,operation,binding}=saved;
    const preparation=["prepare","prepare-and-apply"].includes(operation.type);
    invariant(["discover","evaluate","prepare","prepare-and-apply"].includes(operation.type)&&operation.status==="running"&&(preparation?input.preparation?.jobs.length&&input.roleAssignments?.editor&&input.roleAssignments?.["material-reviewer"]:input.roleAssignments?.analyst),"CONTENT_ANALYSIS_INPUT_REQUIRED","Snapshot needs its admitted native operation, explicit work and pinned roles.");
    if(operation.type==="evaluate")require("./evaluation-request").evaluationRequest(input.request.payload);
    invariant((await this.store.read(ref.projectId,"tasks",operation.taskId))?.currentOperationRef===operation.id,"CONTENT_ROLE_NOT_RUNNING","Analysis is not the task's current native operation.");
    let runtimeIdentity,runtimeEpoch,runtimeCaptured=false;
    const guard=()=>{
      invariant(!signal?.aborted,"OPERATION_STOPPED","Native analysis input was stopped.");
      const result=this.validateRuntime(ref,binding);if(result&&typeof result.then==="function"){Promise.resolve(result).catch(()=>{});invariant(false,"CONTENT_ANALYSIS_GUARD_ASYNC","Analysis runtime validation must be synchronous.");}
      invariant(!runtimeCaptured||result===runtimeIdentity&&result?.contextEpoch===runtimeEpoch,"STALE_PROJECT_CONTEXT","Analysis input cannot adopt another runtime while native IO is pending.");runtimeIdentity=result;runtimeEpoch=result?.contextEpoch;runtimeCaptured=true;
      const owner=permit.validate(binding.claims,{requiresModel:false});
      invariant(owner?.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,"TARGET_MISMATCH","Analysis permit belongs to another native full-cycle owner.");
    };
    guard();
    const sources=binding.claims.filter(claim=>claim.domain==="source"&&(claim.mode==="read"||preparation&&claim.mode==="write")&&claim.confidence==="exact");
    invariant(sources.some(claim=>physicalPath(claim.resourceRoot)===binding.sourceRoot),"CONTENT_ROLE_SCOPE_INVALID","Analysis input has no exact read-only source claim.");
    for(const [root,namespace]of [[binding.operationRoot,"project-content-runtime"],[binding.artifactRoot,"project-content-artifacts"]])invariant(binding.claims.some(claim=>claim.domain==="documents"&&claim.namespace===namespace&&claim.mode==="write"&&claim.confidence==="exact"&&physicalPath(claim.resourceRoot)===root),"CONTENT_BINDING_MISSING","Snapshot preparation needs this native operation's exact private and artifact writers.");
    if(preparation&&!input.preparation.selection){
      invariant(input.preparation.jobs.every(job=>job.kind==="new"),"CONTENT_PREPARATION_SELECTION_CHANGED","Existing text cannot lose its source selection.");
      const sourceFingerprint=fingerprint({inputHash:operation.inputHash,newContentOnly:true}).slice(7),index={schemaVersion:"ContentMechanicalIndex.v1",scopeKey:fingerprint(binding.sourceRoot),sourceFingerprint,analysisTypes:[],inventory:[],resources:[],storageCandidates:[],diagnostics:[],denied:[],changes:{added:[],modified:[],deleted:[],unchanged:[]},coverage:{scope:"new-content",sourceBaselineCaptured:false,semanticComplete:false,binaryHashesVerified:false,selectedMaterialCount:0,blockingScopes:[]}},capture=await require("./import-reference-snapshot").withImportReferences(require("./preparation-message").withPreparationContext({index,snapshot:{inventory:[],readInputs:[],redactedTexts:new Map()},verify:async()=>{guard();return sourceFingerprint;}},input),{input,store:this.store,permit,validate:guard,signal});
      const publication=await publishAnalysisSnapshot({parentRoot:binding.artifactRoot,inputHash:operation.inputHash,capture,validate:guard,signal}),current=await this.adapter.read(ref);
      invariant(current.operation.status==="running"&&current.operation.inputHash===operation.inputHash&&(await this.store.read(ref.projectId,"tasks",operation.taskId))?.currentOperationRef===operation.id,"CONTENT_ROLE_NOT_RUNNING","New-content snapshot lost its current native input before ACK.");guard();return {publication,capture,privateStatePath:null};
    }
    const file=await this.store.operationRuntimePath(ref.projectId,operation.id,"analysis-session"),identity={schemaVersion:"ContentAnalysisSession.v1",projectId:ref.projectId,operationId:operation.id,inputHash:operation.inputHash,scopeKey:fingerprint(binding.sourceRoot)};
    invariant(physicalPath(path.dirname(path.dirname(file)))===binding.operationRoot,"CONTENT_BINDING_MISSING","Private scanner state is outside this operation's captured runtime writer.");
    await fs.mkdir(path.dirname(file),{recursive:true});guard();await this.store.operationRuntimePath(ref.projectId,operation.id,"analysis-session");
    const readSession=async()=>{
      await this.store.operationRuntimePath(ref.projectId,operation.id,"analysis-session");guard();const before=await fs.lstat(file);
      invariant(before.isFile()&&!before.isSymbolicLink()&&before.size<=2048,"CONTENT_ANALYSIS_SESSION_CHANGED","Private session file was redirected or exceeds its native bound.");
      const handle=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));let bytes;
      try{const opened=await handle.stat();invariant(opened.dev===before.dev&&opened.ino===before.ino&&opened.size===before.size,"CONTENT_ANALYSIS_SESSION_CHANGED","Private session changed before reading.");guard();bytes=await handle.readFile();const after=await handle.stat();invariant(bytes.length===opened.size&&after.size===opened.size&&after.mtimeMs===opened.mtimeMs,"CONTENT_ANALYSIS_SESSION_CHANGED","Private session changed during reading.");}finally{await handle.close();}
      const current=await fs.lstat(file);guard();invariant(!current.isSymbolicLink()&&current.dev===before.dev&&current.ino===before.ino,"CONTENT_ANALYSIS_SESSION_CHANGED","Private session identity changed.");
      try{return JSON.parse(bytes.toString("utf8"));}catch(cause){throw Object.assign(Error("Private analysis session is corrupt; preserve it for recovery."),{code:"CONTENT_ANALYSIS_SESSION_CHANGED",cause});}
    };
    let keyState;
    try{keyState=await readSession();}catch(error){
      if(error.code!=="ENOENT")throw Object.assign(Error("Private analysis session is corrupt; preserve it for recovery."),{code:"CONTENT_ANALYSIS_SESSION_CHANGED",cause:error});
      const value={...identity,sessionKey:randomBytes(32).toString("base64")};
      try{guard();await fs.writeFile(file,serialize(value),{flag:"wx",mode:0o600});}catch(writeError){if(writeError.code!=="EEXIST")throw writeError;}
      // Lost write ACK/crash reuses the existing key, never regenerates it.
      keyState=await readSession();
    }
    invariant(keyState&&Object.keys(keyState).length===Object.keys(identity).length+1&&fingerprint(Object.fromEntries(Object.entries(keyState).filter(([key])=>key!=="sessionKey")))===fingerprint(identity)&&typeof keyState.sessionKey==="string"&&/^[A-Za-z0-9+/]{43}=$/u.test(keyState.sessionKey),"CONTENT_ANALYSIS_SESSION_CHANGED","Private analysis session belongs to another native input or is incomplete.");
    const sessionKey=Buffer.from(keyState.sessionKey,"base64");invariant(sessionKey.length===32&&sessionKey.toString("base64")===keyState.sessionKey,"CONTENT_ANALYSIS_SESSION_CHANGED","Private scanner key is invalid.");guard();
    const scanner=new ContentSourceInventory({codeMapService:this.codeMapService,ownedRoots:[...this.ownedRoots,binding.canvasRoot,binding.owned.root]});
    const baseline=operation.type==='discover'?input.analysisBaseline:null;
    const baselineGuard=()=>{guard();if(baseline){const owner=permit.validate([...binding.claims,require('./analysis-baseline').baselineClaim(baseline)],{requiresModel:false});invariant(owner?.projectId===ref.projectId&&owner.ownerId===ref.ownerId&&owner.ownerType===ref.ownerType,'TARGET_MISMATCH','Previous snapshot needs this exact admitted reader.');}};
    const previous=await require('./analysis-baseline').readAnalysisBaseline({store:this.store,projectId:ref.projectId,baseline,binding,validate:baselineGuard});
    let capture=await scanner.capture({sourceRoot:binding.sourceRoot,analysisTypes:preparation?require('./preparation-selection').preparationSelectionTypes(input.preparation.selection):input.taskSnapshot.settings.analysisTypes,sessionKey,previous,signal,validate:guard});
    if(operation.type==="evaluate"&&input.request.payload.scope==="materials")capture=await require("./evaluation-selection").projectEvaluationSelection({capture,input,sourceRoot:binding.sourceRoot,validate:guard,signal});
    if(preparation){capture=await require('./preparation-selection').projectPreparationSelection({capture,input,sourceRoot:binding.sourceRoot,validate:guard,signal});capture=await require('./source-image-references').withSourceImageReferences(capture,{input,sourceRoot:binding.sourceRoot,validate:guard,signal});capture=await require('./source-media-references').withSourceMediaReferences(capture,{input,sourceRoot:binding.sourceRoot,validate:guard,signal});}
    if(preparation)capture=await require("./import-reference-snapshot").withImportReferences(require("./preparation-message").withPreparationContext(capture,input),{input,store:this.store,permit,validate:guard,signal});
    const publication=await publishAnalysisSnapshot({parentRoot:binding.artifactRoot,inputHash:operation.inputHash,capture,validate:guard,signal});
    invariant(fingerprint(await readSession())===fingerprint(keyState),"CONTENT_ANALYSIS_SESSION_CHANGED","Private scanner identity changed before the snapshot ACK.");
    const current=await this.adapter.read(ref);
    invariant(current.operation.status==="running"&&current.operation.inputHash===operation.inputHash&&(await this.store.read(ref.projectId,"tasks",operation.taskId))?.currentOperationRef===operation.id,"CONTENT_ROLE_NOT_RUNNING","Analysis lost its current native input before publication ACK.");
    guard();return {publication,capture,privateStatePath:file};
  }
}
module.exports={ContentAnalysisCache};
