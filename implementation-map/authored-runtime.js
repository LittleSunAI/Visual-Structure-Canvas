"use strict";

/** Runtime lifetime and per-turn admission are separate: no outer capacity lease. */
class AuthoredMapRuntime {
  constructor({runtimes, context, executionContext = null, admission, accountGeneration, keyFor, makeJob,
    prepareResume = async () => {}, onError = () => {}, queueBoundary=null}) {
    Object.assign(this, {runtimes, context, executionContext, admission, accountGeneration, keyFor, makeJob, prepareResume, onError,queueBoundary});
    this.jobs = new Map();
    runtimes.on("closed", ({projectId}) => {
      for (const [key, job] of this.jobs) if (job.projectId === projectId) {
        job.clearRetry(); this.jobs.delete(key);
      }
    });
  }
  ownerId(sessionId) { return `implementation-map:${sessionId}`; }
  get(runtime) {
    const key = this.keyFor(runtime);
    if (!this.jobs.has(key)) {
      const job = this.makeJob(runtime, {
        runInContext: operation => this.context.run(runtime, operation),
        onRunStarted: session => this.runtimes.bindExecution(runtime.projectId, {
          ownerType: "auxiliary", ownerId: this.ownerId(session.sessionId), sessionId: session.sessionId,
          jobId: session.sessionId, kind: "implementation-map"}),
        onRunFinished: session => this.runtimes.releaseExecution(runtime.projectId, this.ownerId(session.sessionId)),
        withTurn: async (operation, {sessionId, role, signal}) => {
          const ownerId = this.ownerId(sessionId);
          const storeRoot = job.storeRoot;
          const lease = await this.admission.acquire({projectId: runtime.projectId,
            ownerType: "auxiliary", ownerId, class: "background", accountGeneration: this.accountGeneration(),
            idempotencyKey: `${ownerId}:${role}:${require("node:crypto").randomUUID()}`,
            resourceClaims: [{resourceRoot:storeRoot,namespace:"implementation-map",domain:"canvas",mode:"write",confidence:"exact"}],
            ...(this.queueBoundary?{resourceParent:(()=>{const parent=this.queueBoundary.permit(job,sessionId).validate(null,{requiresModel:true});return {leaseId:parent.leaseId,generation:parent.generation,parentOwnerType:parent.ownerType,parentOwnerId:parent.ownerId};})()}: {})}, {signal,requestScopedCancellation:true});
          const heartbeat = setInterval(() => this.admission.heartbeat(lease.leaseId).catch(() => {}), 10000);
          heartbeat.unref?.();
          let outcome = "completed", failure = null;
          try {
            this.admission.validateLease(lease.leaseId, {projectId: runtime.projectId, ownerId});
            if(this.runtimes.get(runtime.projectId)!==runtime||require("../multi-project/model-source-permissions").physicalPath(runtime.sourceRoot)!==require("../multi-project/model-source-permissions").physicalPath(job.projectRoot))throw Object.assign(Error("Исходный проект капсул изменился."),{code:"TARGET_MISMATCH"});
            const invoke=()=>operation();
            return await (this.executionContext?.run?this.executionContext.run({admission:this.admission,lease,projectId:runtime.projectId,ownerType:"auxiliary",ownerId},invoke):invoke());
          } catch (error) { failure=error; outcome = signal?.aborted ? "paused" : "error"; throw error; }
          finally { clearInterval(heartbeat); await this.admission.release(lease.leaseId, {outcome,error:failure}); }
        }
      });
      if(this.queueBoundary)job.queueAdapter=this.queueBoundary;
      this.jobs.set(key, job);
    }
    return this.jobs.get(key);
  }
  async restoreProject(runtime) {
    if (runtime.lifecycle !== "open") return;
    try {
      const job = this.get(runtime), session = await job.read({hydrate:false});
      if (["RUNNING", "WAITING"].includes(session?.status)) await this.prepareResume();
      return await job.restore();
    }
    catch (error) { this.onError(runtime.projectId, error); }
  }
  async pauseProject(projectId) {
    for (const job of this.jobs.values()) if (job.projectId === projectId) {
      const session = job.active?.session || await job.read();
      if (["RUNNING", "WAITING"].includes(session?.status) ||
          session?.status === "FAILED" && session.error === "application_closing") await job.pause(session.sessionId);
      else job.clearRetry();
    }
  }
  async records() {
    const records = [];
    for (const job of this.jobs.values()) {
      const session = job.active?.session || await job.read({hydrate:false}).catch(() => null);
      if (!session || !["RUNNING", "WAITING", "PAUSED", "STOPPED", "RECOVERY_REQUIRED", "FAILED"].includes(session.status)) continue;
      const status = session.status === "RUNNING" ? "running" : session.status === "WAITING" ? "queued-capacity"
        : session.status === "PAUSED" ? "paused" : session.status === "STOPPED" ? "stopped" : "unconfirmed";
      records.push({projectId: job.projectId, ownerType: "auxiliary", ownerId: this.ownerId(session.sessionId),
        sessionId: session.sessionId, jobId: session.sessionId, status, rawStatus: status,
        revision: Date.parse(session.updatedAt) || 0, durable: true});
    }
    return records;
  }
  async control(projectId, ownerId, action) {
    for (const job of this.jobs.values()) if (job.projectId === projectId) {
      const session = job.active?.session || await job.read();
      if (session && this.ownerId(session.sessionId) === ownerId)
        return action === "stop" ? job.cancel(session.sessionId) : job.pause(session.sessionId);
    }
    throw Object.assign(new Error("Map execution is unavailable."), {code: "TARGET_MISMATCH"});
  }
}
module.exports = {AuthoredMapRuntime};
