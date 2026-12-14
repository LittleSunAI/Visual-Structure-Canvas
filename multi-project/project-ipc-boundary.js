"use strict";

const PROJECT_PREFIXES = [
  "ai-safety:", "canvas-trash:", "capsule-documents:", "capsules:", "code-map:",
  "codex:", "control-center:", "documents:", "experimental-testing:", "git:", "idea-architect:",
  "idea-exchange:", "implementation-map:v1:", "implementation-map:v2:", "implementation-projection:v1:", "materials:", "project-autotests:", "project-center:", "project-checks:", "project-cleanup:", "project-logging:", "recovery:",
  "tasks:", "workflow:", "ui-design:", "project-content:", "project:", "file:", "files:"
];

const GLOBAL_CHANNELS = new Set([
  "codex:account-limits-readonly", "codex:get-status", "codex:test-connection", "codex:start-login", "codex:stop",
  "codex:load-models", "codex:update-settings", "tasks:open-center",
  "tasks:choose-project", "tasks:connect-project",
  "project:open", "project:current", "project:create", "ui-design:close-working-preview"
]);

const EXECUTION_CHANNELS = new Set([
  "project-content:command",
  "codex:send-chat-message", "codex:queue-chat-message", "codex:release-queued-message",
  "codex:send-managed-message", "workflow:start", "workflow:continue", "workflow:reanalyze",
  "workflow:task-action", "project-autotests:run", "project-autotests:advisor-message", "project-center:send-message", "project-center:command",
  "project-checks:command", "project-cleanup:command", "project-logging:start", "project-logging:control", "project-logging:advisor-message", "experimental-testing:execute", "idea-architect:send", "idea-architect:check-stage",
  "idea-architect:create-technical", "idea-architect:create-plan", "idea-architect:continue-plan",
  "idea-architect:continue-phase-operation", "code-map:description-job-start"
]);
for(const channel of ["project-cleanup:create","project-logging:remove","project-logging:repair-bindings","project-logging:reconcile","idea-architect:launch-foundation","idea-architect:restart-phase-operation"])EXECUTION_CHANNELS.add(channel);

// Control-plane messages must be able to stop or pause work which already owns
// execution capacity and project resources. They are still project-authorized
// above, but must never queue behind the operation they control.
const OUT_OF_BAND_CONTROL_CHANNELS = new Set([
  "project-center:stop-reply", "project-center:send-message",
  // Managed lifecycle/metadata commits own no provider slot or source write.
  // Native dispatch retains its full resource parent and admits each turn itself.
  "workflow:start", "workflow:continue", "workflow:reanalyze", "workflow:task-action", "workflow:update-settings",
  "project-content:control", "project-content:execution-command", "project-center:execution-control", "project-cleanup:execution-command", "project-logging:execution-command", "ui-design:execution-command", "project-autotests:execution-command", "project-checks:execution-command", "experimental-testing:execution-command", "idea-architect:execution-command",
  // These commands only persist/release an outbox item. The later native
  // drain acquires admission immediately before the actual provider turn.
  "codex:queue-chat-message", "codex:release-queued-message",
  // Authored map commands acknowledge a durable job; each model turn owns
  // capacity internally. A second IPC lease would block controls at capacity=1.
  "implementation-map:v2:start", "implementation-map:v2:resume", "implementation-map:v2:pause",
  "implementation-map:v2:cancel", "implementation-map:v2:set-settings",
  "idea-architect:stop-foundation-launch",
  // Autotests persists a queue/native ACK itself. Its Advisor phases acquire
  // model and write leases internally; an enclosing IPC slot would self-block
  // at capacity=1 and would make a local saved run depend on provider quota.
  "project-autotests:run", "project-autotests:advisor-message",
  // PLAN is a durable chain; capacity belongs to each role turn internally.
  "idea-architect:create-plan", "idea-architect:continue-plan", "idea-architect:plan-control",
  "control-center:command", "ui-design:command", "idea-exchange:cancel", "code-map:description-job-pause", "code-map:description-job-stop", "workflow:pause-after-turn", "workflow:interrupt",
  "workflow:restart", "workflow:resolve-restart", "workflow:close",
  // Approval consumes a short-lived in-memory capability. It remains bound to
  // the selected project by the guard, but it must not acquire and persist a
  // project-wide execution lease before the actual message can be dispatched.
  "ai-safety:approve", "experimental-testing:control", "project-autotests:control", "project-cleanup:command", "project-logging:control", "project-logging:remove", "project-logging:reconcile", "project-logging:repair-bindings", "idea-architect:stop-phase-operation"
]);

function isProjectChannel(channel) {
  const value = String(channel || "");
  return !GLOBAL_CHANNELS.has(value) && PROJECT_PREFIXES.some(prefix => value.startsWith(prefix));
}

function isExecutionChannel(channel) { return EXECUTION_CHANNELS.has(String(channel || "")); }
function isOutOfBandControlChannel(channel) { return OUT_OF_BAND_CONTROL_CHANNELS.has(String(channel || "")); }
function isOutOfBandProjectCommand(channel,envelope) {
  if(!["project-center:command","project-checks:command"].includes(channel))return false;
  const args=envelope?.payload?.args;
  const request=Array.isArray(args)?args[channel==="project-checks:command"?0:1]:null;
  return request&&typeof request==="object"&&!Array.isArray(request)
    &&(channel==="project-checks:command"?["pause","stop","resume"]:["PAUSE_RUN","STOP_RUN","RESUME_RUN","DELETE_TASK","RESTORE_TASK","SEND_TO_THINKER"]).includes(request.type);
}

const MUTATING_PATTERN = /(?:save|set-|update|patch|delete|remove|create|add|write|move|restore|start|continue|send|command|archive|interrupt|reanalyze|collect|configure|approve|resolve|trash|export|prepare|commit|undo|discard|mutate|place-|reconcile|ensure|repair|rescan|scan|exclude|retry)/;
function isMutatingChannel(channel) { return channel!=="project-center:startup-ready"&&MUTATING_PATTERN.test(String(channel || "")); }

function completedTarget(target, result, lease) {
  const source = result && typeof result === "object" ? result : {};
  const nested = source.result && typeof source.result === "object" ? source.result : {};
  const pick = key => source[key] || nested[key] || source.response?.[key] || source.lastTurn?.[key] || source.ideaArchitectTurn?.[key] || source.smartMemoryTaskConversation?.[key] || null;
  const next = {...target};
  for (const key of ["taskId", "runId", "threadId", "turnId", "operationId", "jobId", "sessionId", "workspaceId", "workItemId"]) if (!next[key] && pick(key)) next[key] = String(pick(key));
  if (next.ownerType === "ordinary-chat" && !next.threadId && source.activeThreadId) next.threadId = String(source.activeThreadId);
  if (next.ownerType === "smart-memory" && !next.taskId) next.taskId = next.ownerId;
  if (next.ownerType === "project-workflow" && !next.runId && !next.workItemId) next.workItemId = next.ownerId;
  if (next.ownerType === "idea-architect" && !next.workspaceId) next.workspaceId = next.ownerId;
  if (next.ownerType === "project-check" && !next.sessionId) next.sessionId = next.ownerId;
  if (next.ownerType === "project-cleanup" && !next.sessionId) next.sessionId = next.ownerId;
  if (next.ownerType === "ordinary-chat" && !next.turnId && !next.operationId) next.operationId = lease.leaseId;
  if (next.ownerType === "smart-memory" && !next.runId) next.runId = lease.leaseId;
  if (next.ownerType === "project-check" && !next.runId && !next.operationId) next.operationId = lease.leaseId;
  if (next.ownerType === "project-cleanup" && !next.operationId) next.operationId = lease.leaseId;
  if (next.ownerType === "project-logging" && !next.operationId) next.operationId = next.ownerId || lease.leaseId;
  if (next.ownerType === "project-autotests" && !next.runId && !next.operationId) next.operationId = lease.leaseId;
  if (next.ownerType === "idea-architect" && !next.operationId) next.operationId = lease.leaseId;
  if (next.ownerType === "auxiliary" && !next.jobId && !next.operationId) next.operationId = lease.leaseId;
  return next;
}

function installProjectIpcBoundary({ipcMain, guard, context, executionContext = null, admission = null, resolveTarget = null, resolveClaims = null, resolveAdmission = null, assertNativeContext = null, replayMutation = null, fingerprintCommand = null, nativeExecution = null, confirmNativeEffect = undefined, heartbeatMs = 10000, onEvent = () => {}}) {
  if(confirmNativeEffect!==undefined&&typeof confirmNativeEffect!=='function')throw new TypeError('Native completion proof must be a trusted host callback.');
  const nativeHandle = ipcMain.handle.bind(ipcMain);
  const activeCommands=new Map();
  const authorize=async(channel,envelope,options)=>{const value=await guard.authorize(envelope,options);if(assertNativeContext)await assertNativeContext({channel,envelope:value.envelope,runtime:value.runtime,args:Array.isArray(value.envelope.payload?.args)?value.envelope.payload.args:[]});return value;};
  ipcMain.handle = (channel, listener) => {
    if (!isProjectChannel(channel)) return nativeHandle(channel, listener);
    return nativeHandle(channel, async (event, envelope, ...legacyArgs) => {
      if (!envelope || envelope.__vscProjectEnvelope !== true) {
        const error = new Error(`Project binding is required for ${channel}.`);
        error.code = "PROJECT_BINDING_REQUIRED";
        throw error;
      }
      const execution = isExecutionChannel(channel);
      const mutating = isMutatingChannel(channel);
      const directMutation = mutating && !execution && !isOutOfBandControlChannel(channel);
      const incomingTarget=envelope.target||{ownerType:"auxiliary",ownerId:envelope.commandId};
      const arrivalKey=JSON.stringify([envelope.projectId,incomingTarget.ownerType,incomingTarget.ownerId,envelope.commandId]);
      // Retain the operation that was in flight at arrival even if native work
      // finishes while this caller's authorization is awaiting persistence.
      const arrivalCommand=activeCommands.get(arrivalKey);
      let authorized;
      try { authorized = await authorize(channel,envelope, {
        execution,
        allowPendingAttempt: execution,
        claims: Array.isArray(envelope.claims) ? envelope.claims : [],
        ...(typeof resolveTarget === "function" ? {resolveTarget} : {})
      }); } catch(error) {
        // This reply is emitted only before the listener/admission is reached.
        // Electron strips custom Error fields, so keep this retry typed.
        if(error?.code==="ACCOUNT_GENERATION_CHANGED")return {__vscProjectRejection:true,code:error.code,accountGeneration:error.details?.actual,projectId:envelope.projectId,contextEpoch:envelope.contextEpoch,commandId:envelope.commandId};
        throw error;
      }
      const args = Array.isArray(authorized.envelope.payload?.args)
        ? authorized.envelope.payload.args
        : legacyArgs;
      // Testing registers its writer before awaiting admission and owns the
      // lifetime lease in its service. A second IPC lease would delay a busy
      // rejection until the first probe finishes, then start unwanted work.
      // Project/owner/generation authorization above still applies.
      if(channel==="project-content:command"||channel==="experimental-testing:execute"||channel==="project-cleanup:create"||channel==="project-cleanup:command"&&["continue","resume","advisor-message"].includes(args[0]?.type)||["project-logging:start","project-logging:advisor-message","project-logging:remove","project-logging:repair-bindings","project-logging:reconcile"].includes(channel)||channel==="project-logging:control"&&["apply","verify","resume"].includes(args[0]?.type)){
        const invoke=async()=>{await authorize(channel,envelope,{execution,allowPendingAttempt:execution,...(typeof resolveTarget==="function"?{resolveTarget}:{})});return context.run(authorized.runtime,()=>listener(event,...args));};
        return nativeExecution?nativeExecution({channel,envelope:authorized.envelope,runtime:authorized.runtime,args,invoke}):context.run(authorized.runtime,()=>listener(event,...args));
      }
      // Only the backend listener carrying the native review guard can move
      // its restore/cancel controls around the old cycle's own resource.
      if(channel==="project-checks:command"&&listener.nativeSourceReviewAdmission===true&&["restore-baseline","cancel-session"].includes(args[0]?.type))return context.run(authorized.runtime,()=>listener(event,...args));
      // Only the native phase owner can identify a queued cycle. Renderer flags
      // cannot bypass admission; ordinary WORK/readiness keeps its outer slot.
      if(['idea-architect:create-technical','idea-architect:continue-phase-operation','idea-architect:cancel-phase-operation','idea-architect:restart-phase-operation'].includes(channel)&&typeof listener.nativePhaseQueueAdmission==='function'&&await context.run(authorized.runtime,()=>listener.nativePhaseQueueAdmission(...args))===true){
        await authorize(channel,envelope,{execution,allowPendingAttempt:execution,...(typeof resolveTarget==='function'?{resolveTarget}:{})});
        return context.run(authorized.runtime,()=>listener(event,...args));
      }
      if(channel==='project-center:send-message'){
        const result=await context.run(authorized.runtime,()=>listener(event,...args));
        let target=completedTarget(authorized.envelope.target,result,null);
        // A native task has independent Advisor/Thinker conversations, and a
        // replacement conversation may have another thread. Bind the result to
        // its backend-confirmed thread; do not overwrite the task/run binding.
        if(['advisor','thinker'].includes(result?.channel)&&result.response?.threadId){
          target={ownerType:'project-workflow',ownerId:'project-dialogue:'+String(result.response.threadId),
            taskId:String(args[1]),workItemId:String(args[1]),threadId:String(result.response.threadId),
            ...(result.response.turnId?{turnId:String(result.response.turnId)}:{}),
            ...(result.response.runId?{runId:String(result.response.runId)}:{})};
        }
        const eventEnvelope=require('./project-envelope').projectEvent({eventId:authorized.envelope.commandId+':result',projectId:authorized.envelope.projectId,contextEpoch:authorized.envelope.contextEpoch,...target,accountGeneration:authorized.envelope.accountGeneration,revision:result?.revision??null,outcome:'completed'});
        await onEvent(eventEnvelope);return {...result,projectEvent:eventEnvelope};
      }
      if (!admission || isOutOfBandControlChannel(channel) || isOutOfBandProjectCommand(channel,authorized.envelope) || (!execution && !directMutation)) return context.run(authorized.runtime, () => listener(event, ...args));
      const target = authorized.envelope.target || {ownerType:"auxiliary", ownerId:authorized.envelope.commandId, operationId:authorized.envelope.commandId};
      const scope={channel,envelope:authorized.envelope,runtime:authorized.runtime,target,directMutation};
      const commandKey=JSON.stringify([authorized.envelope.projectId,target.ownerType,target.ownerId,authorized.envelope.commandId]);
      const commandFingerprint=fingerprintCommand?fingerprintCommand({channel,args}):require("node:crypto").createHash("sha256").update(JSON.stringify([channel,args])).digest("hex");
      const pendingCommand=(arrivalKey===commandKey?arrivalCommand:null)||activeCommands.get(commandKey);
      if(pendingCommand){
        if(pendingCommand.fingerprint!==commandFingerprint)throw Object.assign(new Error("Повтор команды содержит другое поручение."),{code:"ADMISSION_IDEMPOTENCY_CONFLICT"});
        return pendingCommand.promise;
      }
      const executeAdmitted=async()=>{
      const descriptor=typeof resolveAdmission === "function"?await resolveAdmission(scope):null;
      // A renderer cannot narrow or replace the native operation's resources.
      const suppliedClaims = !descriptor && !resolveClaims && Array.isArray(envelope.claims) && envelope.claims.length ? envelope.claims : null;
      const trustedClaims = descriptor?.claims ?? (typeof resolveClaims === "function"?await resolveClaims(scope):null);
      const claims = suppliedClaims || (Array.isArray(trustedClaims) ? trustedClaims : null) || (directMutation ? [{namespace:"project-baseline", mode:"write", confidence:"fallback"}] : []);
      let lease;
      try {
        lease = await admission.acquire({
          projectId:authorized.envelope.projectId, ownerType:target.ownerType, ownerId:target.ownerId,
          class:target.ownerType === "ordinary-chat" ? "interactive" : "background",
          idempotencyKey:authorized.envelope.commandId,commandFingerprint, accountGeneration:authorized.envelope.accountGeneration,
          requiresModel:descriptor?descriptor.requiresModel===true:execution,
          resourceClaims:claims
        });
      } catch (error) {
        // A trusted native reader may acknowledge its own completed local
        // command. Admission already compared the full original fingerprint;
        // never reinvoke the writer or treat an unknown/model effect as ACK.
        if(error?.code==='ADMISSION_ALREADY_TERMINAL'&&error.request?.status==='completed'&&error.request.requiresModel===false&&typeof listener.nativeCommandReplay==='function'){
          await authorize(channel,envelope,{execution,...(typeof resolveTarget==='function'?{resolveTarget}:{})});
          return context.run(authorized.runtime,()=>listener.nativeCommandReplay({...scope,args,request:error.request}));
        }
        // Only an explicitly registered native receipt reader may replay a
        // terminal command. Reinvoking an arbitrary writer is another effect.
        if (directMutation && error?.code === "ADMISSION_ALREADY_TERMINAL" && typeof replayMutation === "function") {
          await authorize(channel,envelope,{execution,...(typeof resolveTarget==="function"?{resolveTarget}:{})});
          return context.run(authorized.runtime, () => replayMutation({...scope,request:error.request,args,error}));
        }
        throw error;
      }
      const executionKey=`ipc:${lease.leaseId}`;
      const heartbeat = setInterval(() => admission.heartbeat(lease.leaseId).catch(() => {}), Math.max(1000, heartbeatMs));
      heartbeat.unref?.();
      let confirmation=null;
      const finish=(result,error=null)=>require('./model-turn-admission').completeNativeModelEffect({lease,result,error,outcome:error?.nativeEffectUnknown?'unconfirmed':error?'error':result?.executionConfirmation?.state==='unconfirmed'?'unconfirmed':'completed',evidence:error?.nativeEffectUnknown?{threadId:error.nativeThreadId||null,turnId:error.nativeTurnId||null,reasonCode:error.code||'NATIVE_OUTCOME_UNKNOWN'}:result?.executionConfirmation||null,confirmNativeEffect:confirmNativeEffect?observation=>confirmNativeEffect({...scope,...observation}):undefined});
      try {
        // Waiting may outlive selection, project close/reopen or generation.
        // Re-authorize the original envelope before touching its native store.
        await authorize(channel,envelope,{execution,allowPendingAttempt:execution,...(typeof resolveTarget==="function"?{resolveTarget}:{})});
        admission.validateLease(lease.leaseId,{projectId:authorized.envelope.projectId,ownerType:target.ownerType,ownerId:target.ownerId});
        authorized.runtime.activeExecutions.set(executionKey,Object.freeze({...target,admissionLeaseId:lease.leaseId}));
        const invoke=()=>context.run(authorized.runtime, () => listener(event, ...args));
        let result = await (executionContext?.run?executionContext.run({admission,lease,projectId:authorized.envelope.projectId,ownerType:target.ownerType,ownerId:target.ownerId,nativeTarget:target},invoke):invoke());
        confirmation=await finish(result);if(confirmation.failure)throw confirmation.failure;result=confirmation.result;
        const eventEnvelope = require("./project-envelope").projectEvent({
          eventId:`${authorized.envelope.commandId}:result`, projectId:authorized.envelope.projectId,
          contextEpoch:authorized.envelope.contextEpoch, ...completedTarget(target, result, lease),
          accountGeneration:lease.accountGeneration, revision:result?.revision ?? null,
          admissionLeaseId:lease.leaseId, resourceLeaseId:lease.resourceLease?.leaseId || null, outcome:confirmation.outcome
        });
        await onEvent(eventEnvelope);
        await admission.release(lease.leaseId, {outcome:confirmation.outcome,evidence:confirmation.evidence});
        return result && typeof result === "object" ? {...result, projectEvent:eventEnvelope} : result;
      } catch (error) {
        const failed=confirmation?.failure===error?confirmation:await finish(undefined,error);
        await admission.release(lease.leaseId,{outcome:failed.outcome,evidence:failed.evidence}).catch(()=>{});
        throw failed.failure||error;
      } finally {
        clearInterval(heartbeat);
        authorized.runtime.activeExecutions.delete(executionKey);
      }
      };
      const pending=executeAdmitted();activeCommands.set(commandKey,{fingerprint:commandFingerprint,promise:pending});
      try{return await pending;}finally{if(activeCommands.get(commandKey)?.promise===pending)activeCommands.delete(commandKey);}
    });
  };
  return () => { ipcMain.handle = nativeHandle; };
}

module.exports = {PROJECT_PREFIXES, GLOBAL_CHANNELS, EXECUTION_CHANNELS, OUT_OF_BAND_CONTROL_CHANNELS, isProjectChannel, isExecutionChannel, isOutOfBandControlChannel, isOutOfBandProjectCommand, isMutatingChannel, installProjectIpcBoundary};
