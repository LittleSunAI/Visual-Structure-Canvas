"use strict";
const {invariant}=require("./errors");
const {validateExecutionParent}=require("../project-workflow/execution-parent");
const BLOCKED=new Set(["CYCLE_LEASE_REQUIRED","GLOBAL_PAUSE","PROJECT_PAUSE","TASK_PAUSE","PAUSE_PENDING","STARTUP_NOT_READY","PROVIDER_ACCESS_BLOCKED","RESOURCE_RECONCILIATION_REQUIRED","NATIVE_PARENT_PAUSED","NATIVE_CONTROL_RECONCILIATION_REQUIRED","ACCOUNT_GENERATION_CHANGED"]);

// The scheduler asks for admission of its existing run. A role/step does not
// enqueue another operation, and settling a step only reconciles native truth.
class WorkflowQueueBoundary{
 constructor({queue,coordinator,resolveParent=null,readRun=null}){
  invariant(resolveParent===null||typeof resolveParent==="function","INVALID_WORKFLOW_BOUNDARY","Trusted parent resolver must be a backend function.");
  Object.assign(this,{queue,coordinator,resolveParent,readRun});
 }
 reference(run){return {projectId:run.projectId,ownerType:"project-workflow",ownerId:run.runId,commandId:"workflow-run:"+run.runId,nativeRef:{runId:run.runId,taskId:run.taskId}};}
 find(run){const ref=this.reference(run);return this.queue.snapshot().jobs.find(job=>job.projectId===ref.projectId&&job.ownerType===ref.ownerType&&job.ownerId===ref.ownerId&&job.commandId===ref.commandId);}
 async adopt(run){
  if(run.executionParent!==undefined)return this.#parentJob(run);
  const existing=this.find(run),job=existing||await this.coordinator.accept(this.reference(run));
  invariant(job.nativeRef.runId===run.runId&&job.nativeRef.taskId===run.taskId,"TARGET_MISMATCH","Saved queue reference belongs to another native task.");
  // Import a pre-queue USER pause once. Thereafter the queue's three persisted
  // scopes are authoritative; a saved resume must not be undone by reimport.
  if(!existing&&run.controlIntent?.source==="USER"&&job.state!=="completed"&&job.state!=="cancelled")await this.queue.pause({scope:"task",jobId:job.jobId,paused:true});
  return this.queue.job(job.jobId);
 }
 async admit(run){
  try{
   const job=run.executionParent!==undefined?await this.#parentJob(run,{forDispatch:true}):await this.adopt(run);if(job.state!=="active")return false;
   if(run.executionParent!==undefined&&this.#childBlocked(run))return false;
   this.coordinator.validateCycle(job.jobId);return true;
  }catch(error){if(BLOCKED.has(error.code))return false;throw error;}
 }
 async validate(run){
  const linked=run.executionParent!==undefined,job=linked?await this.#parentJob(run,{forDispatch:true}):this.find(run);
  invariant(job&&(linked||job.nativeRef.runId===run.runId&&job.nativeRef.taskId===run.taskId),"CYCLE_LEASE_REQUIRED","Native dispatch requires its saved full-run reference.");
  invariant(!linked||!this.#childBlocked(run),"NATIVE_CHILD_PAUSED","A parent resume cannot remove the child's own native control intent.");
  const lease=this.coordinator.validateCycle(job.jobId);
  return {resourceParent:{leaseId:lease.leaseId,generation:lease.generation,parentOwnerType:job.ownerType,parentOwnerId:job.ownerId}};
 }
 async settled({projectId,runId}){
  const run=this.readRun?await this.readRun(projectId,runId):null;
  if(run?.executionParent!==undefined){const parent=await this.#parentJob(run);await this.coordinator.refresh(parent.jobId);return;}
  const jobs=this.queue.snapshot().jobs.filter(job=>job.projectId===projectId&&job.ownerType==="project-workflow"&&job.ownerId===runId);
  for(const job of jobs)await this.coordinator.refresh(job.jobId);
 }
 #childBlocked(run){return Boolean(run.controlIntent||run.admissionClosed||run.pauseRequested||run.interruptRequested||["COMPLETED","STOPPED"].includes(run.status));}
 async #parentJob(run,{forDispatch=false}={}){
  const parent=validateExecutionParent(run.executionParent);
  invariant(this.resolveParent,"EXECUTION_PARENT_RESOLVER_REQUIRED","Linked native work requires its trusted durable parent resolver.");
  // The resolver verifies both native stores/immutable transfer provenance;
  // finding the parent's queue ID alone is not authority to delegate resources.
  const binding=await this.resolveParent(run);
  const job=binding&&this.queue.job(binding.jobId);
  invariant(job&&job.projectId===run.projectId&&job.ownerType===parent.ownerType&&job.ownerId===parent.ownerId&&job.nativeRef.operationId===parent.ownerId,
    "EXECUTION_PARENT_UNCONFIRMED","Linked native run does not match its confirmed full-cycle owner.");
  invariant(!forDispatch||binding.admissionBlocked!==true,"NATIVE_PARENT_PAUSED","The native parent still holds or stops its linked execution.");
  return job;
 }
}
module.exports={WorkflowQueueBoundary};
