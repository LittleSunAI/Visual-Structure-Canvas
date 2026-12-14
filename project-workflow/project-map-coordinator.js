"use strict";

const crypto=require("crypto");

function mapError(message,code="PROJECT_MAP_INVALID"){const error=new Error(message);error.code=code;return error;}

class ProjectMapCoordinator {
  constructor({store,runner,canvasStoreKeyProvider=projectId=>projectId,onStateChanged=null,now=()=>new Date().toISOString(),createId=()=>`map-${crypto.randomUUID()}`}={}) {
    if(!store||typeof store.readProject!=="function"||typeof store.saveProjectMapState!=="function"||typeof store.listRuns!=="function")throw mapError("Project map coordinator requires ProjectWorkflowStore.","PROJECT_MAP_CONFIGURATION_INVALID");
    if(typeof runner!=="function")throw mapError("Project map coordinator requires a mapBuilder runner.","PROJECT_MAP_CONFIGURATION_INVALID");
    if(typeof canvasStoreKeyProvider!=="function")throw mapError("Project map coordinator requires a Canvas store identity provider.","PROJECT_MAP_CONFIGURATION_INVALID");
    this.store=store;this.runner=runner;this.canvasStoreKeyProvider=canvasStoreKeyProvider;this.onStateChanged=typeof onStateChanged==="function"?onStateChanged:null;this.now=now;this.createId=createId;this.operations=new Map();this.storeTails=new Map();this.admissionOpen=true;
  }

  async start({projectId,taskId=null,automatic=false}={}) {
    if(!this.admissionOpen)throw mapError("Project map admission is closed for shutdown.","PROJECT_MAP_ADMISSION_CLOSED");
    const project=await this.store.readProject(projectId);
    if(!project)throw mapError(`Project ${projectId} does not exist.`,"PROJECT_MAP_NOT_FOUND");
    if(!project.projectMapSettings.enabled)throw mapError("Project map is disabled.","PROJECT_MAP_DISABLED");
    if(automatic&&!project.projectMapSettings.runAfterComplete)throw mapError("Automatic project map refresh is disabled.","PROJECT_MAP_DISABLED");
    const runs=await this.store.listRuns(projectId,{taskId});
    const activeIds=new Set((await this.store.listTasks(projectId)).filter(task=>task.recordStatus==="ACTIVE").map(task=>task.taskId));
    const completed=[...runs].reverse().find(run=>activeIds.has(run.taskId)&&run.status==="COMPLETED"&&run.stage==="COMPLETE");
    if(!completed)throw mapError("Project map refresh requires a completed run.","PROJECT_MAP_NOT_READY");
    if(automatic&&["COMPLETE","NEEDS_ATTENTION"].includes(project.projectMapState?.status)&&project.projectMapState.sourceFingerprint===completed.candidateRef?.fingerprint)return project.projectMapState;
    if(this.operations.has(projectId))return this.operations.get(projectId).summary;
    const canvasStoreKey=String(await this.canvasStoreKeyProvider(projectId)||"").trim();
    if(!canvasStoreKey)throw mapError("Canvas store identity is unavailable.","PROJECT_MAP_CONFIGURATION_INVALID");
    if(!this.admissionOpen)throw mapError("Project map admission is closed for shutdown.","PROJECT_MAP_ADMISSION_CLOSED");
    const operationId=this.createId(),pending=await this.#state(project,{status:"PENDING",operationId,updatedAt:this.now()});
    const summary={operationId,status:"PENDING",projectId};
    const prior=this.storeTails.get(canvasStoreKey)||Promise.resolve();
    const promise=prior.catch(()=>{}).then(()=>this.#run(pending,completed,operationId,canvasStoreKey)).finally(()=>this.operations.delete(projectId));
    const tail=promise.catch(()=>{}).finally(()=>{if(this.storeTails.get(canvasStoreKey)===tail)this.storeTails.delete(canvasStoreKey);});
    this.storeTails.set(canvasStoreKey,tail);this.operations.set(projectId,{promise,summary,canvasStoreKey});
    return summary;
  }

  async wait(projectId){const active=this.operations.get(projectId);if(active)await active.promise;return (await this.store.readProject(projectId))?.projectMapState||null;}
  async recoverPending({resumePending=true,projectIds=null}={}){
    const recovered=[];
    if(typeof this.store.listProjects!=="function")return recovered;
    const projects=projectIds?await Promise.all(projectIds.map(id=>this.store.readProject(id))):await this.store.listProjects();
    for(const project of projects.filter(Boolean)){
      if(!project.projectMapSettings?.enabled||this.operations.has(project.projectId))continue;
      if(project.projectMapState?.status==="PENDING"){if(resumePending){await this.start({projectId:project.projectId,automatic:false});recovered.push({projectId:project.projectId,action:"MAP_PENDING_RESUMED"});}else recovered.push({projectId:project.projectId,action:"MAP_PENDING_AWAITS_USER"});}
      else if(project.projectMapState?.status==="RUNNING"){
        const previous=project.projectMapState,current=await this.#state(project,{...previous,status:"NEEDS_ATTENTION",failureCode:"PROJECT_MAP_RECOVERY_UNKNOWN_EFFECT",failureReason:"Map refresh was interrupted after its mutating boundary; reconcile confirmed Canvas receipts before retry.",resumeData:previous.resumeData||{operationId:previous.operationId},updatedAt:this.now()});
        recovered.push({projectId:current.projectId,action:"MAP_UNKNOWN_EFFECT_REQUIRES_ATTENTION"});
      }
    }
    return recovered;
  }
  closeAdmission(){this.admissionOpen=false;}
  async waitAll(){await Promise.allSettled([...this.operations.values()].map(item=>item.promise));}

  async #run(project,run,operationId,canvasStoreKey) {
    if(!this.admissionOpen)return project;
    const task=await this.store.readTask(project.projectId,run.taskId);
    if(task?.recordStatus!=="ACTIVE")return this.#state(project,{status:"IDLE",updatedAt:this.now()});
    let current=await this.#state(project,{status:"RUNNING",operationId,updatedAt:this.now()});
    let confirmedReceipts=[],canvasRevision=null,sourceFingerprint=run.candidateRef?.fingerprint||"unknown";
    try {
      const result=await this.runner({project:current,run,operationId,canvasStoreKey});
      confirmedReceipts=Array.isArray(result?.receipts)?[...new Set(result.receipts.filter(Boolean))]:[];
      canvasRevision=Number.isSafeInteger(result?.canvasRevision)?result.canvasRevision:null;
      sourceFingerprint=result?.sourceFingerprint||sourceFingerprint;
      if(!result||result.outcome!=="complete"||!result.receipts?.length)throw mapError(result?.reason||"MapBuilder did not provide confirmed Canvas receipts.","PROJECT_MAP_NEEDS_ATTENTION");
      if(!run.candidateRef?.fingerprint||result.sourceFingerprint!==run.candidateRef.fingerprint)throw mapError("MapBuilder result is not bound to the completed candidate.","PROJECT_MAP_NEEDS_ATTENTION");
      const latestTask=await this.store.readTask(project.projectId,run.taskId);
      if(latestTask?.recordStatus!=="ACTIVE")return this.#state(current,{status:"IDLE",operationId,updatedAt:this.now()});
      await this.#state(current,{status:"COMPLETE",operationId,canvasRevision:result.canvasRevision,sourceFingerprint:result.sourceFingerprint,receiptRefs:confirmedReceipts,updatedAt:this.now()});
    } catch(error) {
      current=await this.store.readProject(current.projectId)||current;
      const latestTask=await this.store.readTask(project.projectId,run.taskId);
      if(latestTask?.recordStatus!=="ACTIVE")return this.#state(current,{status:"IDLE",operationId,updatedAt:this.now()});
      const errorReceipts=Array.isArray(error?.receiptRefs)?error.receiptRefs:[];
      confirmedReceipts=[...new Set([...confirmedReceipts,...errorReceipts].filter(Boolean))];
      await this.#state(current,{status:"NEEDS_ATTENTION",operationId,...(canvasRevision===null?{}:{canvasRevision}),sourceFingerprint,failureReason:String(error?.message||error||"Unknown map refresh failure"),failureCode:String(error?.code||"PROJECT_MAP_NEEDS_ATTENTION"),receiptRefs:confirmedReceipts,resumeData:{runId:run.runId,canvasStoreKey,sourceFingerprint},updatedAt:this.now()});
    }
  }

  async #state(project,projectMapState) {
    const saved=await this.store.saveProjectMapState(project.projectId,{projectMapState,expectedLineageRevision:project.lineageRevision,updatedAt:this.now()});
    if(this.onStateChanged){try{Promise.resolve(this.onStateChanged({projectId:project.projectId,taskId:null,projectMapState:saved.projectMapState,at:saved.updatedAt})).catch(()=>{});}catch(_){}}
    return saved;
  }
}

module.exports={ProjectMapCoordinator};
