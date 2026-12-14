"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const {runAuthoredMapPipeline} = require("./authored-map-pipeline");
const authoringInstructions=require('./authoring-instructions');
const {AuthoredSettingsStore, validateAuthoredSettings, ROLES} = require("./authored-settings");
const {CodexMapTurnTransport, resolveCodexProfile} = require("./codex-turn-transport");
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');

const COMMANDS = new Set(["full-update", "add-missing", "rebuild", "selected-update"]);
const TARGET_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
function fail(code) { const error = new Error(code); error.code = code; throw error; }
function validateSavedRun(value,projectId){
  if(value?.format!=="vsc.implementation.authored-run"||value.schemaVersion!==1||value.projectId!==projectId||!value.session?.sessionId)fail('RECOVERY_REQUIRED');return value.session;
}

/** A durable, project-bound run controller. The model never writes the Canvas store. */
class AuthoredMapJob {
  constructor({projectId, projectRoot, storeRoot, repository, snapshotService,
    chatService, catalogProvider, onEvent = () => {}, pipeline = runAuthoredMapPipeline,
    onRunStarted = () => {}, onRunFinished = () => {}, runInContext = operation => operation(), withTurn = null,
    refreshCatalog = async () => {}, instructionLocale = ()=>'ru'} = {}) {
    if (!TARGET_ID.test(projectId || "") || !path.isAbsolute(projectRoot || "") ||
        !path.isAbsolute(storeRoot || "") || !repository?.publishAuthoredImplementationMap ||
        !snapshotService?.capture || !chatService?.sendTaskMessage ||
        typeof catalogProvider !== "function") throw new TypeError("Invalid authored map job.");
    Object.assign(this, {projectId, projectRoot, storeRoot, repository, snapshotService,
      chatService, catalogProvider, onEvent, pipeline, onRunStarted, onRunFinished, runInContext, withTurn, refreshCatalog, instructionLocale});
    this.settingsStore = new AuthoredSettingsStore({storeRoot, projectId});
    this.stateFile = path.join(storeRoot, "implementation-map", "authored-run.json");
    this.workspaceParent = path.join(storeRoot, "implementation-map", "authoring-workspaces");
    this.responses = new (require("./authored-response-store").AuthoredResponseStore)(path.join(storeRoot,"implementation-map","authoring-responses"));
    this.active = null;
    this.queueAdapter = null;
    this.pending = Promise.resolve();
    this.retryTimer = null;
    this.retryGeneration = 0;
    this.pendingFinalState = null;
    this.cleanupInFlight = false;
    this.lastCleanupSweepAt = 0;
  }

  serialize(action) {
    const next = this.pending.then(action);
    this.pending = next.catch(() => {});
    return next;
  }
  async read({hydrate = true} = {}) {
    try {
      const value = JSON.parse(await fs.readFile(this.stateFile, "utf8"));
      const session=validateSavedRun(value,this.projectId);
      return hydrate ? this.responses.transform(session, false) : session;
    } catch (error) { if (error?.code === "ENOENT") return null; throw error; }
  }
  static async readReadonly({projectId,storeRoot,signal,maxBytes=8*1024*1024}={}){
    if(!TARGET_ID.test(projectId||'')||!path.isAbsolute(storeRoot||''))throw new TypeError('Invalid authored map read binding.');
    const filename=path.join(storeRoot,'implementation-map','authored-run.json'),check=async()=>{for(const file of [storeRoot,path.dirname(filename),filename]){try{if((await fs.lstat(file)).isSymbolicLink())fail('RECOVERY_REQUIRED');}catch(error){if(error.code!=='ENOENT')throw error;}}};
    await check();const value=await new AtomicJsonStore({filePath:filename}).readBounded(null,{signal,maxBytes});await check();return value===null?null:validateSavedRun(value,projectId);
  }
  async getStateReadonly(options={}){
    const session=await AuthoredMapJob.readReadonly({...options,projectId:this.projectId,storeRoot:this.storeRoot});
    return {projectId:this.projectId,session:this.publicSession(session),coverage:{durableOnly:true}};
  }
  async write(session) {
    const stored = await this.responses.transform(session, true);
    await new AtomicJsonStore({filePath:this.stateFile}).write({format: "vsc.implementation.authored-run",
      schemaVersion: 1, projectId: this.projectId, session: stored});
    try { this.onEvent(this.publicSession(session)); } catch { /* View observers have no authority. */ }
  }
  publicSession(session) {
    if (!session) return null;
    const {runState: _private, cleanupRoot: _cleanup, queueInvocation:_queue, ...publicState} = session;
    // Terminal answer refs serve the addressed owner reader. Keep them out of
    // the existing public progress/model payload and never hydrate on getState.
    if(publicState.result){const {roleResponses:_responses,...result}=publicState.result;publicState.result=result;}
    const threads = {...session.result?.threadIds, ...session.runState?.authoringJournal?.threads};
    const matcher = session.runState?.matcherClarificationReply || session.runState?.matcherRepairReply || session.runState?.matcherReply;
    if (matcher?.threadId) threads["identity-matcher"] = matcher.threadId;
    return structuredClone({...publicState, threadIds: threads,
      canResume: Boolean(session.runState) && ["WAITING", "PAUSED", "STOPPED", "RECOVERY_REQUIRED", "FAILED"].includes(session.status)});
  }
  async flushFinalState() {
    if (!this.pendingFinalState) return;
    const current = await this.read();
    if (current?.sessionId === this.pendingFinalState.sessionId)
      await this.write(this.pendingFinalState);
    this.pendingFinalState = null;
  }
  async getState() {
    await this.refreshCatalog().catch(() => {});
    const session = await this.serialize(async () => {
      await this.flushFinalState();
      return this.read({hydrate:false});
    });
    if (!this.active && !this.retryTimer && session &&
        ["RUNNING", "WAITING"].includes(session.status)) this.scheduleResume(session);
    if (!this.active && (session?.status === "SUCCEEDED" ||
        session?.status === "FAILED" && !session.runState) && !this.cleanupInFlight &&
        Date.now() - this.lastCleanupSweepAt >= 60_000) {
      this.cleanupInFlight = true;
      this.lastCleanupSweepAt = Date.now();
      void this.sweepCompletedWorkspace(session).catch(() => {}).finally(() => {
        this.cleanupInFlight = false;
      });
    }
    const index = await this.repository.loadIndex();
    const technical = index.spaces?.implementation;
    const recorded = technical?.lastCommittedSessionId?.startsWith("ims_")
      ? await this.repository.readImplementationVerification(index) : null;
    const verification = recorded && recorded.sessionId === technical?.lastCommittedSessionId
      ? {sessionId: recorded.sessionId, scope: recorded.scope,
        semanticRevision: technical.semanticRevision,
        checkedCapsuleIds: recorded.checkedCapsuleIds} : null;
    const queued = session && this.queueAdapter?.find(this, session);
    const awaitingFirstStart = queued && ["waiting", "active"].includes(queued.state) &&
      !session.queueInvocation?.nativeStartAcknowledged;
    const futureSettings = await this.settingsStore.readState();
    return {projectId: this.projectId, ...futureSettings,
      session: this.publicSession(session && !this.active && session.status === "RUNNING"
        ? {...session, status: "WAITING", error: awaitingFirstStart
          ? queued.reason || null : "PROCESS_RESTARTED"} : session),
      models: this.catalogProvider(), verification};
  }
  async restore() {
    return this.serialize(async () => {
      await this.flushFinalState();
      const session = await this.read();
      if (!this.active && !this.retryTimer && ["RUNNING", "WAITING"].includes(session?.status))
        this.scheduleResume(session);
      return this.publicSession(session);
    });
  }
  async sweepCompletedWorkspace(session) {
    const root = session?.cleanupRoot;
    if (!root || path.dirname(root) !== this.workspaceParent ||
        !path.basename(root).startsWith("source-")) return;
    try { await fs.rm(root, {recursive: true, force: true, maxRetries: 2, retryDelay: 100}); }
    catch (error) { if (!["EBUSY", "EPERM"].includes(error?.code)) throw error; }
  }
  async setSettings(settings, {expectedSettingsRevision} = {}) {
    const checked = validateAuthoredSettings(settings);
    return this.serialize(async () => {
      const session = await this.read();
      if (this.active || ["RUNNING", "WAITING", "PAUSED", "RECOVERY_REQUIRED"].includes(session?.status)) fail("BUSY");
      const value = await this.settingsStore.write(checked, {expectedSettingsRevision});
      return expectedSettingsRevision === undefined ? value : {settings: value, settingsRevision: expectedSettingsRevision + 1};
    });
  }
  async start({command, selectedIds = [], requestId} = {}) {
    if (!COMMANDS.has(command) || !Array.isArray(selectedIds) ||
        selectedIds.some(id => !TARGET_ID.test(id)) ||
        new Set(selectedIds).size !== selectedIds.length ||
        !/^imr_[A-Za-z0-9._:-]{1,124}$/u.test(requestId || "") ||
        command === "selected-update" && !selectedIds.length ||
        command !== "selected-update" && selectedIds.length) fail("INVALID_REQUEST");
    const locale=this.instructionLocale();
    return this.serialize(async () => {
      await this.flushFinalState();
      const prior = await this.read();
      if (prior?.requestId === requestId) {
        if (prior.command !== command ||
            JSON.stringify(prior.selectedIds) !== JSON.stringify(selectedIds)) fail("CONFLICT");
        return this.publicSession(prior);
      }
      if (this.active || this.queueAdapter?.hasPending(this) || prior && ["RUNNING", "WAITING", "PAUSED", "RECOVERY_REQUIRED"].includes(prior.status)) fail("BUSY");
      await this.refreshCatalog({force: true});
      const settings = validateAuthoredSettings(await this.settingsStore.read());
      const catalog = this.catalogProvider();
      const effectiveSettings = structuredClone(settings);
      for (const role of ROLES) {
        if (role === "technicalAuditor" && !settings.audits.technical ||
            role === "editorialAuditor" && !settings.audits.editorial) continue;
        effectiveSettings.profiles[role] = resolveCodexProfile(settings.profiles[role], catalog);
      }
      const now = new Date().toISOString();
      const instructionSet=authoringInstructions.capture(locale);
      const session = {sessionId: `ims_${crypto.randomUUID()}`, commandId: `imc_${crypto.randomUUID()}`,
        requestId,
        command, selectedIds, settings: effectiveSettings, status: "RUNNING", stage: "starting",
        startedAt: now, updatedAt: now, error: null, result: null,
        ...(instructionSet?{instructionLocale:locale,instructionSetHash:instructionSet.hash}:{}),
        runState:instructionSet?{instructionSet}:{}};
      await this.write(session);
      this.clearRetry();
      await this.launch(session)?.accepted;
      // Abandon the former draft only after the explicit new run is durable.
      if (prior?.runState?.snapshotRoot)
        void this.sweepCompletedWorkspace({cleanupRoot: prior.runState.snapshotRoot}).catch(() => {});
      return this.publicSession(session);
    });
  }
  launch(session) {
    if(this.queueAdapter&&!this.queueAdapter.isNative()){
      const scheduled=this.queueAdapter.schedule(this,session,(_permit,saved)=>{this.launchNative(saved);return this.completion;});
      this.completion=scheduled;return scheduled;
    }
    this.launchNative(session);return this.completion;
  }
  executionActivityReadonly(){const active=this.active;if(!active?.callbackActive||active.modelPending>0)return [];return [{projectId:this.projectId,ownerType:'implementation-map',ownerId:'implementation-map:'+active.sessionId,status:active.controller.signal.aborted||active.stopStatus?'pausing':'running'}];}
  async observeTurn(active,operation,options){active.modelPending=(active.modelPending||0)+1;try{return await (this.withTurn?this.withTurn(operation,options):operation());}finally{active.modelPending--;}}
  launchNative(session) {
    const controller = new AbortController();
    this.onRunStarted(session);
    const active={sessionId:session.sessionId,controller,session,callbackActive:false,modelPending:0};this.active=active;
    this.completion = this.runInContext(async () => {
      active.callbackActive=true;
      try {
        const selection=session.runState?.instructionSet??null;
        if((session.instructionSetHash??null)!==(selection?.hash??null)||(session.instructionLocale??'ru')!==(selection?.locale??'ru')){
          fail('MAP_AUTHORING_INSTRUCTION_CHANGED');
        }
        const part=authoringInstructions.resolve(selection);
        const result = await this.pipeline({projectId: this.projectId,
          projectRoot: this.projectRoot, repository: this.repository,
          snapshotService: this.snapshotService, workspaceParent: this.workspaceParent,
          transportFactory: (snapshotRoot, sessionId) => new CodexMapTurnTransport({
            chatService: this.chatService, catalogProvider: this.catalogProvider,
            snapshotRoot, projectRoot: this.projectRoot, sessionId, part, withTurn:(operation,options)=>this.observeTurn(active,operation,options)}),
          settings: session.settings, command: session.command, selectedIds: session.selectedIds, part,
          sessionId: session.sessionId, commandId: session.commandId,
          signal: controller.signal, runState: session.runState,
          onProgress: async event => {
            session.stage = event.stage || session.stage;
            const progress = session.progress || (session.progress = {});
            for (const field of ["role", "key", "title", "completed", "total"]) if (event[field] !== undefined) progress[field] = event[field];
            if (event.review?.attempts !== undefined) progress.attempt = event.review.attempts;
            session.updatedAt = new Date().toISOString();
            await this.serialize(() => this.write(session));
          }});
        if (controller.signal.aborted) fail("CANCELLED");
        session.status = "SUCCEEDED";
        session.stage = "complete";
        const roleTurns = {};
        for (const call of Object.values(session.runState?.authoringJournal?.calls || {})) {
          if (call?.status === "complete" && typeof call.role === "string")
            roleTurns[call.role] = (roleTurns[call.role] || 0) + 1 + (call.priorCompletedTurns || 0);
        }
        session.result = {noOp: result.noOp === true, receipt: result.receipt || null,
          threadIds: result.threads || {}, roleTurns};
        const roleResponses=[];
        for(const [id,call]of Object.entries(session.runState?.authoringJournal?.calls||{})){
          const saved={id};for(const key of ['role','status','dispatchState','threadId','turnId','invalidOutput','priorCompletedTurns'])if(call?.[key]!==undefined)saved[key]=call[key];
          for(const field of ['response','previousResponse']){const ref=this.responses.referenceIfSaved(call?.[field]);if(ref)saved[field]=ref;}
          roleResponses.push(saved);
        }
        if(roleResponses.length)session.result.roleResponses=roleResponses;
        session.cleanupRoot = session.runState?.snapshotRoot || null;
        session.runState = null;
        session.error = null;
      } catch (error) {
        const code = error?.code || "INTERNAL";
        // A manual stop may still be persisting when admission rejects the
        // next turn. Preserve that intent instead of overwriting it as WAITING.
        session.status = this.active?.stopStatus || (controller.signal.aborted ? "STOPPED" :
          ["TURN_IN_PROGRESS", "account_switch_interrupted", "connection_closed", "ADMISSION_CLOSED", "ADMISSION_GENERATION_CHANGED", "PROVIDER_ACCESS_BLOCKED", "TASK_PAUSE", "PROJECT_PAUSE", "GLOBAL_PAUSE", "PAUSE_PENDING",
            "app_server_stopped", "authentication_required", "usage_limit_exceeded", "server_overloaded"].includes(code) ? "WAITING" :
            error.nativeEffectUnknown||["RECOVERY_REQUIRED", "thread_start_unconfirmed", "thread_not_found",
              "MODEL_UNAVAILABLE", "REASONING_UNAVAILABLE", "THREAD_MISMATCH"].includes(code)
              ? "RECOVERY_REQUIRED" : "FAILED");
        session.error = code;
        // Optional diagnostic facts do not alter the native failure/status/receipt.
        try {
          const retained = value => typeof value === "string" ? value.slice(0, 2048) : null;
          session.lastFailure = {code: retained(code), message: retained(error?.message),
            syscall: retained(error?.syscall), path: retained(error?.path), destination: retained(error?.dest),
            recordedAt: new Date().toISOString(), stage: retained(session.stage), role: retained(session.progress?.role)};
        } catch { /* A diagnostic capture failure cannot replace the native failure. */ }
        // Failed formats and storage calls retain already completed turns and
        // their snapshot. Only explicit new work or committed completion cleans it.
      } finally {
        session.updatedAt = new Date().toISOString();
        try {
          await this.serialize(() => this.write(session));
        } catch (error) {
          this.pendingFinalState = session;
          try { this.onEvent({...this.publicSession(session), status: "RECOVERY_REQUIRED",
            error: "STATE_WRITE_FAILED"}); } catch { /* Views cannot own recovery. */ }
        } finally {
          active.callbackActive=false;
          if (this.active?.sessionId === session.sessionId) this.active = null;
          this.onRunFinished(session);
        }
        if (!this.queueAdapter&&!this.pendingFinalState && session.status === "WAITING") this.scheduleResume(session);
      }
    });
    this.completion.catch(() => {});
  }
  scheduleResume(session) {
    if(this.queueAdapter)return;
    this.clearRetry();
    const generation = this.retryGeneration;
    this.retryTimer = setTimeout(() => {
      if (generation !== this.retryGeneration) return;
      this.retryTimer = null;
      if (!this.active) void this.resume(session.sessionId,
        {automatic: true, generation}).catch(() => {});
    }, ["usage_limit_exceeded", "server_overloaded"].includes(session.error) ? 60_000 : 5000);
    this.retryTimer.unref?.();
  }
  clearRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryGeneration += 1;
  }
  async resume(sessionId, {automatic = false, generation = null} = {}) {
    const controlled=await this.queueAdapter?.controlJob(this,sessionId,"resume");if(controlled)return this.publicSession(await this.read());
    if (!automatic) this.clearRetry();
    return this.serialize(async () => {
      if (automatic && generation !== this.retryGeneration) fail("CONFLICT");
      if (this.active) fail("BUSY");
      await this.flushFinalState();
      const session = await this.read();
      if (!session || session.sessionId !== sessionId ||
          !(automatic ? ["WAITING", "RUNNING"] :
            ["WAITING", "RUNNING", "PAUSED", "STOPPED", "RECOVERY_REQUIRED", "FAILED"]).includes(session.status) ||
          session.status === "FAILED" && !session.runState) fail("CONFLICT");
      if (session.status === "RECOVERY_REQUIRED" && session.error === "thread_start_unconfirmed")
        fail("RECOVERY_REQUIRED");
      session.status = "RUNNING";
      session.error = null;
      session.updatedAt = new Date().toISOString();
      await this.write(session);
      await this.launch(session)?.accepted;
      return this.publicSession(session);
    });
  }
  async cancel(sessionId) {
    return this.stopRun(sessionId, "STOPPED");
  }
  async pause(sessionId) {
    return this.stopRun(sessionId, "PAUSED");
  }
  async stopRun(sessionId, status) {
    const controlled=await this.queueAdapter?.controlJob(this,sessionId,status==="STOPPED"?"cancel":"pause");if(controlled)return controlled;
    return this.serialize(async () => {
      const active = this.active?.sessionId === sessionId ? this.active : null;
      const pending = this.pendingFinalState?.sessionId === sessionId ? this.pendingFinalState : null;
      const session = active?.session || pending || await this.read();
      if (!session || session.sessionId !== sessionId ||
          !["RUNNING", "WAITING", "PAUSED", "STOPPED", "RECOVERY_REQUIRED", "FAILED"].includes(session.status))
        fail("CONFLICT");
      const previous = {status: session.status, error: session.error, updatedAt: session.updatedAt};
      const previousStopStatus = active?.stopStatus;
      if (active) active.stopStatus = status;
      session.status = status;
      session.error = null;
      session.updatedAt = new Date().toISOString();
      try { await this.write(session); }
      catch (error) { if (active) active.stopStatus = previousStopStatus; Object.assign(session, previous); throw error; }
      if (this.pendingFinalState === session) this.pendingFinalState = null;
      this.clearRetry();
      if (active) { active.stopStatus = status; active.controller.abort(); }
      return {accepted: true};
    });
  }
  async conversation(sessionId, threadId) {
    const session = this.active?.session || await this.read({hydrate:false});
    if (!session || session.sessionId !== sessionId ||
        !Object.values(this.publicSession(session).threadIds).includes(threadId)) fail("CONFLICT");
    const read = await this.chatService.readThreadForRestore(threadId);
    const messages = read?.messages || [];
    let remaining = 512*1024, truncated = messages.length > 80;
    const visible = [];
    for (const message of messages.slice(-80).reverse()) {
      if (!remaining) {truncated=true;break;}
      const original = String(message.text || "");
      let text = original.slice(0,8000);
      const budgetCut = Buffer.byteLength(text,"utf8")>remaining;
      if (budgetCut) text=text.slice(0,Math.floor(remaining/4));
      truncated ||= text.length<original.length;
      remaining -= Buffer.byteLength(text,"utf8");
      visible.unshift({role:message.role,text});
      if (budgetCut) {truncated=true;break;}
    }
    return {sessionId, threadId, truncated, messages:visible};
  }
}

module.exports = {AuthoredMapJob};
