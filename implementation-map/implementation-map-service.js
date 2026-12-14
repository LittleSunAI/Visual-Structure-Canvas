"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const {performance} = require("node:perf_hooks");
const {canonicalDigest, canonicalJson} = require("./canonical");
const {requireCapability, selectImplementationModel} = require("./model-capability");
const {InputSnapshotService, RESOURCE_PROFILES} = require("./input-snapshot");
const {buildInputManifest} = require("./input-manifest");
const {OutlineRunner} = require("./outline-runner");
const {MatchRunner} = require("./match-runner");
const {prepareMatchCandidates, resolveMatchDecisions} = require("./matcher");
const {PresenceRunner} = require("./presence-runner");
const {assessAbsentMechanism} = require("./remove-proof");
const {retainStructuralCandidates} = require("./transition-retention");
const {prepareStructuralCandidates} = require("./transition-candidates");
const {TransitionRunner} = require("./transition-runner");
const {assessTransitionCandidates} = require("./transition-assessment");
const {selectStructuralTransitions, buildStructuralIntent, structuralComponents} = require("./transition-selection");
const {planStructuralLinks} = require("./transition-link-policy");
const {buildStructuralPlan} = require("./structural-planner");
const {supportedGroupedTransitionShape, supportedGroupedTransitionIntents} = require("./transition-group-policy");
const {buildInitialPlan} = require("./initial-planner");
const {buildExistingPlan, closeAmbiguousRelations} = require("./existing-planner");
const {applyVerifiedPlan, reconcilePublishedPlan} = require("./verified-apply");
const {RecoveryStore} = require("./recovery-store");
const {StartLedger} = require("./start-ledger");
const {HistoryStore} = require("./history-store");
const {sessionProgress, withSessionProgress} = require("./session-progress");
const {createMemoryGuard} = require("./memory-guard");

const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const REQUEST = /^imc_[A-Za-z0-9._:-]{1,124}$/u;
const COMMANDS = new Set(["full-update", "add-missing", "rebuild"]);
const RUN_LIMITS = Object.freeze({
  small: {calls: 12, inputTokens: 250000, outputTokens: 60000, presenceReserve: 2, transitionReserve: 1, wallMs: 20 * 60 * 1000},
  medium: {calls: 48, inputTokens: 1500000, outputTokens: 300000, presenceReserve: 6, transitionReserve: 4, wallMs: 90 * 60 * 1000},
  large: {calls: 128, inputTokens: 4000000, outputTokens: 800000, presenceReserve: 20, transitionReserve: 8, wallMs: 240 * 60 * 1000}
});
const ERRORS = new Set(["BUSY", "CANCELLED", "CONFLICT", "INVALID_MODEL_OUTPUT", "INVALID_REQUEST", "MODEL_CAPABILITY", "OWNERSHIP_VIOLATION", "PLAN_REJECTED", "PRIVACY_BLOCKED", "PROJECT_MISMATCH", "PROJECT_NOT_FOUND", "RECOVERY_REQUIRED", "RESOURCE_LIMIT", "SNAPSHOT_STALE", "UNSUPPORTED_SCHEMA"]);
const CANVAS_ERRORS = Object.freeze({revision_conflict: "SNAPSHOT_STALE", ownership_violation: "OWNERSHIP_VIOLATION",
  resource_limit_exceeded: "RESOURCE_LIMIT", store_read_only: "RECOVERY_REQUIRED", command_conflict: "CONFLICT",
  validation_failed: "PLAN_REJECTED", entity_unavailable: "CONFLICT", project_mismatch: "PROJECT_MISMATCH",
  OUTLINE_BLOCKED: "INVALID_MODEL_OUTPUT"});
const activeProjects = new Map();
const recoveryProjects = new Map();
const admissionQueues = new Map();

function serializeAdmission(projectId, action) {
  const prior = admissionQueues.get(projectId) || Promise.resolve();
  const current = prior.then(action);
  const tail = current.catch(() => {});
  admissionQueues.set(projectId, tail);
  tail.then(() => { if (admissionQueues.get(projectId) === tail) admissionQueues.delete(projectId); });
  return current;
}

function fail(code) { const error = new Error(code); error.code = code; throw error; }
function assertRunBudget(limits, ...phases) {
  const used = phases.reduce((total, phase) => ({calls: total.calls + phase.calls,
    input: total.input + phase.input, output: total.output + phase.output}), {calls: 0, input: 0, output: 0});
  if (used.calls > limits.calls || used.input >= limits.inputTokens || used.output >= limits.outputTokens)
    fail("RESOURCE_LIMIT");
}
function safeError(error) {
  const mapped = CANVAS_ERRORS[error?.code] || error?.code;
  const code = ERRORS.has(mapped) ? mapped : "INTERNAL";
  return {code, message: code, retryable: false};
}
function noOpClosure(closure) {
  return !closure?.certificate && closure?.input?.preconditions?.implementationSemanticRevision > 0 &&
    Array.isArray(closure?.plan?.operations) &&
    closure.plan.operations.every(operation => operation.writeAllowed === false);
}

function supportedTransitionShape({clusters, outline, technicalSnapshot} = {}) {
  const space = technicalSnapshot?.semanticProjection?.spaces?.implementation;
  if (!Array.isArray(clusters) || !clusters.length || !space ||
    !Array.isArray(outline?.relations) ||
    outline.globalDiagnostics?.length ||
    technicalSnapshot.semanticProjection.groupConnections?.length) return false;
  const old = new Set(), current = new Set();
  for (const cluster of clusters) {
    if (cluster.oldCapsuleIds?.some(id => old.has(id)) ||
      cluster.newLocalMechanismIds?.some(id => current.has(id))) return false;
    for (const id of cluster.oldCapsuleIds || []) old.add(id);
    for (const id of cluster.newLocalMechanismIds || []) current.add(id);
  }
  return supportedGroupedTransitionShape({clusters, outline,
    graph: technicalSnapshot.semanticProjection});
}

function selectPublishableStructuralTransitions({clusters, assessments, decisions, outline,
  graph, prepared, sessionId, codeFingerprint} = {}) {
  const blocked = new Set();
  for (const cluster of clusters) {
    const ids = new Set(cluster.oldCapsuleIds);
    for (const id of cluster.oldCapsuleIds)
      for (const groupId of graph.capsules[id]?.groupIds || []) ids.add(groupId);
    if (!supportedGroupedTransitionShape({clusters: [cluster], outline, graph}) ||
      graph.groupConnections.some(link => ids.has(link.from?.id) || ids.has(link.to?.id)))
      blocked.add(cluster.candidateKey);
  }
  const components = structuralComponents(clusters, outline, graph);
  let selection;
  for (;;) {
    const filtered = assessments.map(item => blocked.has(item.candidateKey)
      ? {...item, status: "ATTENTION", continuing: null} : item);
    selection = selectStructuralTransitions({clusters, assessments: filtered, decisions, outline, graph});
    const selected = new Set(selection.selected.map(item => item.candidateKey));
    let newlyBlocked = false;
    for (const component of components) {
      if (!component.every(id => selected.has(id))) continue;
      const intentSelection = {selected: selection.selected.filter(item => component.includes(item.candidateKey))};
      const intents = buildStructuralIntent({selection: intentSelection, assessments: filtered, prepared});
      let valid = supportedGroupedTransitionIntents({intents, outline, graph});
      if (valid) try {
        planStructuralLinks({intents, outline, graph, matchDecisions: decisions, prepared,
          sessionId, codeFingerprint});
      } catch (error) {
        if (!String(error.message).startsWith("Structural links rejected:")) throw error;
        valid = false;
      }
      if (!valid) {
        for (const id of component) blocked.add(id);
        newlyBlocked = true;
      }
    }
    if (!newlyBlocked) return selection;
  }
}

class ImplementationMapService {
  constructor({projectId, projectRoot, repository, snapshotService, resultStore, recoveryStore, startLedger, historyStore, adapter, capability, projectApproved = false, modelCandidates = null,
    authorizeProject = () => true, statusInvalidationStore = null,
    scannerVersion = "code-map-v1", analyzerVersions = {javascript: "typescript-v1", python: "python-v1", csharp: "csharp-v1"},
    analysisPolicyRevision = 1, clock = () => new Date().toISOString(),
    monotonicNow = () => performance.now(), onEvent = () => {}} = {}) {
    if (!PROJECT.test(projectId) || typeof projectRoot !== "string" || !path.isAbsolute(projectRoot) ||
      !repository || !(snapshotService instanceof InputSnapshotService) || !resultStore || resultStore.projectId !== projectId ||
      !(recoveryStore instanceof RecoveryStore) || recoveryStore.projectId !== projectId ||
      !(startLedger instanceof StartLedger) || startLedger.projectId !== projectId ||
      !(historyStore instanceof HistoryStore) || historyStore.projectId !== projectId ||
      !adapter || typeof adapter.invoke !== "function" || projectApproved !== true ||
      modelCandidates !== null && typeof modelCandidates !== "function" ||
      typeof authorizeProject !== "function" ||
      !Number.isSafeInteger(analysisPolicyRevision) || analysisPolicyRevision < 0 ||
      typeof clock !== "function" || typeof monotonicNow !== "function") fail("MODEL_CAPABILITY");
    const checked = requireCapability(capability);
    this.projectId = projectId;
    this.projectRoot = projectRoot;
    this.repository = repository;
    this.snapshotService = snapshotService;
    this.resultStore = resultStore;
    this.statusInvalidationStore = statusInvalidationStore;
    this.recoveryStore = recoveryStore;
    this.startLedger = startLedger;
    this.historyStore = historyStore;
    this.adapter = adapter;
    this.modelCandidates = modelCandidates || (() => [{adapter: this.adapter,
      capability: this.capability, projectApproved: this.authorizeProject(this.projectId,
        this.projectRoot, this.capability.modelId, this.capability.providerId,
        this.capabilityDigest) === true}]);
    this.authorizeProject = authorizeProject;
    this.capability = checked.capability;
    this.capabilityDigest = checked.capabilityDigest;
    this.scannerVersion = scannerVersion;
    this.analyzerVersions = analyzerVersions;
    this.analysisPolicyRevision = analysisPolicyRevision;
    this.clock = clock;
    this.monotonicNow = monotonicNow;
    this.onEvent = onEvent;
    this.starts = new Map();
    this.active = null;
    this.lastAttempt = null;
    this.recovery = null;
    this.startupReconcile = null;
    this.startupReconcileSessionId = null;
  }

  summary(session) {
    return {projectId: this.projectId, sessionId: session.sessionId, command: session.command,
      phase: session.phase, runStatus: session.runStatus, startedAt: session.startedAt,
      updatedAt: session.updatedAt, progress: sessionProgress(session), result: session.result, error: session.error};
  }

  async invalidateCurrentMap(reason, session = null) {
    if (!this.statusInvalidationStore) return;
    const index = await this.repository.loadIndex().catch(() => null);
    const certificate = index?.spaces?.implementation?.certificate;
    if (index?.spaces?.implementation?.lifecycle !== "ready" || !certificate) return;
    const retained = await this.resultStore.getState();
    const latest = retained.lastSuccessfulResult;
    if (session && latest?.result?.checkedAt &&
      Date.parse(latest.result.checkedAt) > Date.parse(session.startedAt)) return;
    await this.statusInvalidationStore.write(reason, {
      implementationSemanticRevision: certificate.implementationSemanticRevision,
      implementationDigest: certificate.implementationDigest,
      lastVerifiedSessionId: latest?.sessionId || null,
      observedAt: this.clock()
    });
  }

  async recordHistory(session) {
    // A provider call without exact usage cannot produce a truthful HistoryPayload.
    if (session.usageComplete === false) return null;
    const usage = session.tokenUsage || {input: 0, output: 0, calls: 0};
    const model = usage.calls ? session.effectiveModel || {providerId: this.capability.providerId, modelId: this.capability.modelId,
      modelVersion: this.capability.modelVersion, adapterVersion: this.capability.adapterVersion,
      capabilityDigest: this.capabilityDigest} : null;
    const payload = {commandId: session.applyCommandId, sessionId: session.sessionId,
      command: session.command, startedAt: session.startedAt, finishedAt: session.updatedAt,
      model, result: session.runStatus === "SUCCEEDED" ? session.result : null,
      error: session.runStatus === "SUCCEEDED" ? null : {...session.error, phase: session.phase},
      tokenUsage: usage};
    const prior = (await this.historyStore.list()).find(item => item.sessionId === session.sessionId);
    if (prior) {
      const {finishedAt: priorFinishedAt, ...priorStable} = prior.payload;
      const {finishedAt: nextFinishedAt, ...nextStable} = payload;
      if (session.runStatus === "SUCCEEDED" && canonicalJson(priorStable) === canonicalJson(nextStable)) return prior;
      fail("CONFLICT");
    }
    return this.historyStore.append(payload);
  }

  phase(session, phase) {
    session.phase = phase;
    session.updatedAt = this.clock();
    try { this.onEvent(this.summary(session)); } catch { /* UI observers have no execution authority. */ }
  }

  selectModel(choice, profile = null) {
    let candidates;
    try { candidates = this.modelCandidates(); }
    catch { fail("MODEL_CAPABILITY"); }
    const requiredInputTokens = profile === "large" ? 120000 : profile === "medium" ? 60000 : 1;
    let selected;
    try { selected = selectImplementationModel(candidates, choice,
      {requiredInputTokens, requiredOutputTokens: 1}); }
    catch { fail("MODEL_CAPABILITY"); }
    if (!selected.adapter || typeof selected.adapter.invoke !== "function" ||
      typeof selected.adapter.describeCapability !== "function") fail("MODEL_CAPABILITY");
    this.adapter = selected.adapter;
    this.capability = selected.capability;
    this.capabilityDigest = selected.capabilityDigest;
    return selected;
  }

  start(request = {}) { return serializeAdmission(this.projectId, () => this.admitStart(request)); }

  async admitStart({requestId, command, modelChoice = {kind: "auto"}} = {}) {
    if (!REQUEST.test(requestId) || !COMMANDS.has(command) || !modelChoice ||
      (modelChoice.kind !== "auto" || Object.keys(modelChoice).length !== 1) &&
      (modelChoice.kind !== "explicit" || Object.keys(modelChoice).length !== 2 ||
        typeof modelChoice.modelId !== "string" || !PROJECT.test(modelChoice.modelId))) fail("MODEL_CAPABILITY");
    const index = await this.repository.loadIndex();
    if (index.project?.projectId !== this.projectId) fail("PROJECT_MISMATCH");
    const digest = canonicalDigest({requestId, command, modelChoice});
    const repeated = this.starts.get(requestId);
    if (repeated) {
      if (repeated.digest !== digest) fail("CONFLICT");
      return this.summary(repeated.session);
    }
    const otherActive = activeProjects.get(this.projectId);
    if (otherActive?.requestId === requestId) {
      if (canonicalDigest({requestId, command: otherActive.command, modelChoice: otherActive.modelChoice}) !== digest) fail("CONFLICT");
      return this.summary(otherActive);
    }
    const durable = await this.startLedger.read(requestId);
    if (durable) {
      if (durable.requestDigest !== digest) fail("CONFLICT");
      let summary = durable.summary;
      const pinned = this.recoveryStore.hasPending() ? await this.recoveryStore.read() : null;
      if (summary.runStatus === "RUNNING") {
        summary = {...summary, phase: pinned?.sessionId === durable.sessionId ? "RECONCILING" : summary.phase,
          runStatus: pinned?.sessionId === durable.sessionId ? "RECOVERY_REQUIRED" : "EXPIRED",
          updatedAt: this.clock(), error: pinned?.sessionId === durable.sessionId
            ? {code: "RECOVERY_REQUIRED", message: "RECOVERY_REQUIRED", retryable: false}
            : {code: "CANCELLED", message: "Abandoned session expired.", retryable: false}};
        await this.startLedger.finish(requestId, durable.sessionId, summary);
      } else if (pinned?.sessionId === durable.sessionId && summary.runStatus === "SUCCEEDED") {
        summary = {...summary, phase: "RECONCILING", runStatus: "RECOVERY_REQUIRED",
          updatedAt: this.clock(), error: safeError({code: "RECOVERY_REQUIRED"})};
      }
      const session = {...summary, requestId, applyCommandId: durable.applyCommandId, promise: Promise.resolve()};
      this.starts.set(requestId, {digest, session});
      return withSessionProgress(summary);
    }
    if (this.recovery || recoveryProjects.has(this.projectId) || this.recoveryStore.hasPending()) fail("RECOVERY_REQUIRED");
    if (this.active || activeProjects.has(this.projectId)) fail("BUSY");
    this.selectModel(modelChoice);
    const session = {sessionId: `ims_${crypto.randomUUID()}`, applyCommandId: `imc_${crypto.randomUUID()}`,
      requestId, command, modelChoice, phase: "CREATED", runStatus: "RUNNING", startedAt: this.clock(), updatedAt: this.clock(),
      result: null, error: null, tokenUsage: {input: 0, output: 0, calls: 0}, usageComplete: true,
      controller: new AbortController(), recoveryInputs: null};
    const reserved = await this.startLedger.reserve({requestId, requestDigest: digest, sessionId: session.sessionId,
      applyCommandId: session.applyCommandId, command, modelChoice, summary: this.summary(session)});
    if (!reserved.created) {
      const previous = {...reserved.entry.summary, requestId, applyCommandId: reserved.entry.applyCommandId, promise: Promise.resolve()};
      this.starts.set(requestId, {digest, session: previous});
      return this.summary(previous);
    }
    this.starts.set(requestId, {digest, session});
    this.active = session;
    activeProjects.set(this.projectId, session);
    session.promise = Promise.resolve().then(() => this.run(session)).finally(() => {
      if (this.active === session) this.active = null;
      if (activeProjects.get(this.projectId) === session) activeProjects.delete(this.projectId);
      this.lastAttempt = session;
    });
    return this.summary(session);
  }

  async wait(sessionId) {
    const session = [...this.starts.values()].map(item => item.session).find(item => item.sessionId === sessionId);
    if (!session) fail("CONFLICT");
    await session.promise;
    return this.summary(session);
  }

  cancel(sessionId) {
    const session = this.active;
    if (!session || session.sessionId !== sessionId || ["APPLYING", "RECONCILING", "APPLIED"].includes(session.phase))
      return {accepted: false, phase: session?.phase || null};
    session.controller.abort();
    return {accepted: true, phase: session.phase};
  }

  async run(session) {
    let codeSnapshot = null;
    try {
      const resourceGuard = createMemoryGuard();
      const wallStarted = this.monotonicNow();
      let wallLimitMs = null, runLimits = null, sourcePressure = 0;
      const executionGuard = () => {
        const memoryPressure = resourceGuard();
        const elapsed = this.monotonicNow() - wallStarted;
        if (wallLimitMs !== null && elapsed >= wallLimitMs) fail("RESOURCE_LIMIT");
        const usage = session.tokenUsage;
        if (runLimits && (usage.calls > runLimits.calls ||
          usage.input >= runLimits.inputTokens || usage.output >= runLimits.outputTokens))
          fail("RESOURCE_LIMIT");
        if (!session.resourceWarning && [memoryPressure, sourcePressure,
          wallLimitMs === null ? 0 : elapsed / wallLimitMs,
          runLimits ? usage.calls / runLimits.calls : 0,
          runLimits ? usage.input / runLimits.inputTokens : 0,
          runLimits ? usage.output / runLimits.outputTokens : 0].some(value => value >= 0.9)) {
          session.resourceWarning = true;
          this.phase(session, session.phase);
        }
      };
      let provider = this.adapter;
      const assertLiveCapability = async () => {
        let approved = false;
        try { approved = this.authorizeProject(this.projectId, this.projectRoot,
          this.capability.modelId, this.capability.providerId, this.capabilityDigest) === true; }
        catch { /* Revoked or unreadable project permission. */ }
        if (!approved) fail("MODEL_CAPABILITY");
        if (typeof provider.describeCapability !== "function") fail("MODEL_CAPABILITY");
        let reported;
        try { reported = await provider.describeCapability(); }
        catch { fail("MODEL_CAPABILITY"); }
        if (!reported || Object.getPrototypeOf(reported) !== Object.prototype ||
          Object.keys(reported).length !== 2 || !Object.hasOwn(reported, "capability") ||
          !Object.hasOwn(reported, "capabilityDigest")) fail("MODEL_CAPABILITY");
        let liveCapability;
        try { liveCapability = requireCapability(reported.capability); }
        catch { fail("MODEL_CAPABILITY"); }
        if (reported.capabilityDigest !== liveCapability.capabilityDigest ||
          liveCapability.capabilityDigest !== this.capabilityDigest) fail("MODEL_CAPABILITY");
      };
      // Pin one provider for the run; recheck its identity on both sides of every call.
      const adapter = {invoke: async request => {
        executionGuard();
        if (runLimits && session.tokenUsage.calls >= runLimits.calls) fail("RESOURCE_LIMIT");
        await assertLiveCapability();
        let response, callError;
        try { response = await provider.invoke({...request, projectId: this.projectId, projectRoot: this.projectRoot}); }
        catch (error) { callError = error; }
        session.tokenUsage.calls += 1;
        const reportedUsage = (callError || response)?.usage;
        if (!Number.isSafeInteger(reportedUsage?.inputTokens) || reportedUsage.inputTokens < 0 ||
          !Number.isSafeInteger(reportedUsage?.outputTokens) || reportedUsage.outputTokens < 0) {
          session.usageComplete = false;
          fail("MODEL_CAPABILITY");
        }
        session.tokenUsage.input += reportedUsage.inputTokens;
        session.tokenUsage.output += reportedUsage.outputTokens;
        executionGuard();
        await assertLiveCapability();
        if (callError) throw callError;
        // The adapter must bind this particular answer to the pinned provider,
        // model and adapter versions; a stable catalog entry alone is insufficient.
        if (!response || Object.getPrototypeOf(response) !== Object.prototype ||
          response.modelCapabilityDigest !== this.capabilityDigest) fail("MODEL_CAPABILITY");
        return response;
      }};
      // Refuse a changed or unverifiable model before the first code read.
      await assertLiveCapability();
      if (session.controller.signal.aborted) fail("CANCELLED");
      this.phase(session, "SNAPSHOTTING");
      const technicalSnapshot = await this.snapshotService.captureImplementation(this.repository,
        {expectedProjectId: this.projectId, resourceGuard: executionGuard});
      if (session.controller.signal.aborted) fail("CANCELLED");
      const sessionKey = crypto.randomBytes(32);
      codeSnapshot = await this.snapshotService.capture({projectRoot: this.projectRoot, sessionKey,
        priorTargets: technicalSnapshot.capsules.length, resourceGuard: executionGuard});
      if (session.controller.signal.aborted) fail("CANCELLED");
      runLimits = RUN_LIMITS[codeSnapshot.profile];
      if (!runLimits) fail("RESOURCE_LIMIT");
      this.selectModel(session.modelChoice, codeSnapshot.profile);
      provider = this.adapter;
      await assertLiveCapability();
      session.effectiveModel = {providerId: this.capability.providerId,
        modelId: this.capability.modelId, modelVersion: this.capability.modelVersion,
        adapterVersion: this.capability.adapterVersion, capabilityDigest: this.capabilityDigest};
      wallLimitMs = runLimits.wallMs;
      sourcePressure = codeSnapshot.inventory.reduce((sum, item) => sum + item.byteLength, 0) /
        RESOURCE_PROFILES[codeSnapshot.profile].sourceBytes;
      executionGuard();
      const commandSettingsDigest = canonicalDigest({command: session.command, modelChoice: session.modelChoice,
        modelCapabilityDigest: this.capabilityDigest, resourceProfile: codeSnapshot.profile, resourceProfileVersion: 1,
        templateVersion: 1, matchingPolicyVersion: 1});
      const input = buildInputManifest({projectId: this.projectId, codeSnapshot, technicalSnapshot,
        commandSettingsDigest, analysisPolicyRevision: this.analysisPolicyRevision,
        scannerVersion: this.scannerVersion, analyzerVersions: this.analyzerVersions});
      this.phase(session, "OUTLINE_BUILDING");
      const outlineResult = await new OutlineRunner({adapter, capability: this.capability, projectApproved: true})
        .run({snapshot: codeSnapshot, profile: codeSnapshot.profile, signal: session.controller.signal});
      executionGuard();
      assertRunBudget(runLimits, outlineResult.usage);
      this.phase(session, "OUTLINE_READY");
      this.phase(session, "MATCHING");
      let matchAnswers = [], matchUsage = {input: 0, output: 0, calls: 0};
      let presenceUsage = {input: 0, output: 0, calls: 0};
      let transitionUsage = {input: 0, output: 0, calls: 0}, structural = null;
      const presencePassesByCapsuleId = new Map();
      if (technicalSnapshot.capsules.length) {
        const prepared = prepareMatchCandidates({sessionId: session.sessionId, outline: outlineResult.outline,
          technicalSnapshot, codeSnapshot});
        const matched = await new MatchRunner({adapter, capability: this.capability, projectApproved: true})
          .run({prepared, codeSnapshot, profile: codeSnapshot.profile, signal: session.controller.signal});
        matchAnswers = matched.answers;
        matchUsage = matched.usage;
        assertRunBudget(runLimits, outlineResult.usage, matchUsage);
        const matchDecisions = resolveMatchDecisions(prepared, matchAnswers,
          {codeSnapshot, profile: codeSnapshot.profile}).decisions;
        if (session.command !== "add-missing") {
          const clusters = prepareStructuralCandidates({sessionId: session.sessionId,
            command: session.command, prepared, outline: outlineResult.outline});
          if (clusters.length && !outlineResult.outline.globalDiagnostics.length &&
            outlineResult.usage.calls + matchUsage.calls <= runLimits.calls - runLimits.transitionReserve - runLimits.presenceReserve) {
            const transition = await new TransitionRunner({adapter,
              capability: this.capability, projectApproved: true}).run({clusters, codeSnapshot,
              profile: codeSnapshot.profile, signal: session.controller.signal});
            transitionUsage = transition.usage;
            assertRunBudget(runLimits, outlineResult.usage, matchUsage, transitionUsage);
            const assessments = assessTransitionCandidates({clusters, prepared, codeSnapshot,
              outline: outlineResult.outline, answers: transition.answers,
              unresolvedCandidateKeys: transition.unresolvedCandidateKeys});
            const selection = selectPublishableStructuralTransitions({clusters, assessments,
              decisions: matchDecisions, outline: outlineResult.outline,
              graph: technicalSnapshot.semanticProjection, prepared,
              sessionId: session.sessionId, codeFingerprint: codeSnapshot.fingerprint});
            if (selection.selected.length) {
              structural = {prepared, selection, assessments, answers: transition.answers,
                unresolvedCandidateKeys: transition.unresolvedCandidateKeys, matchDecisions};
            }
          }
        }
        if (session.command !== "add-missing") {
          const resolved = closeAmbiguousRelations(
            retainStructuralCandidates({sessionId: session.sessionId, command: session.command,
              prepared, outline: outlineResult.outline,
              matched: resolveMatchDecisions(prepared, matchAnswers,
                {codeSnapshot, profile: codeSnapshot.profile})}),
            outlineResult.outline, technicalSnapshot);
          const candidates = resolved.unmatchedPrior.map(capsuleId => {
            if (resolved.retainPriorIds?.has(capsuleId)) return null;
            const prior = prepared.prior.find(item => item.capsuleId === capsuleId);
            const candidateKey = `presence_${crypto.createHash("sha256").update(`${session.sessionId}\0${capsuleId}`).digest("hex").slice(0, 24)}`;
            const proof = assessAbsentMechanism({command: session.command, prior, outline: outlineResult.outline,
              codeSnapshot, candidateKey, presencePasses: [], profile: codeSnapshot.profile});
            return proof.reason === "presence-incomplete" ? {candidateKey, prior} : null;
          }).filter(Boolean);
          if (candidates.length && outlineResult.usage.calls + matchUsage.calls + transitionUsage.calls <=
            runLimits.calls - runLimits.presenceReserve) {
            const presence = await new PresenceRunner({adapter, capability: this.capability, projectApproved: true})
              .run({candidates, codeSnapshot, profile: codeSnapshot.profile, signal: session.controller.signal});
            presenceUsage = presence.usage;
            for (const {candidateKey, prior} of candidates) {
              const passes = presence.passes.get(candidateKey);
              if (passes) presencePassesByCapsuleId.set(prior.capsuleId, passes);
            }
          }
        }
      }
      assertRunBudget(runLimits, outlineResult.usage, matchUsage, transitionUsage, presenceUsage);
      executionGuard();
      if (session.controller.signal.aborted) fail("CANCELLED");
      this.phase(session, "PLAN_READY");
      const common = {sessionId: session.sessionId, applyCommandId: session.applyCommandId, command: session.command,
        outline: outlineResult.outline, input, checkedAt: this.clock(), modelCapabilityDigest: this.capabilityDigest};
      const ordinary = technicalSnapshot.lifecycle === "absent"
        ? buildInitialPlan(common)
        : buildExistingPlan({...common, codeSnapshot, technicalSnapshot, matchAnswers,
          presencePassesByCapsuleId, profile: codeSnapshot.profile});
      const closure = structural
        ? buildStructuralPlan({...common, codeSnapshot, technicalSnapshot, ...structural,
          baseClosure: ordinary}) : ordinary;
      executionGuard();
      this.phase(session, "DRAFTING");
      this.phase(session, "READY_TO_COMMIT");
      if (session.controller.signal.aborted) fail("CANCELLED");
      session.recoveryInputs = {closure, codeSnapshot, sessionKey};
      const applied = await applyVerifiedPlan({repository: this.repository, snapshotService: this.snapshotService,
        resultStore: this.resultStore, closure, codeSnapshot, projectRoot: this.projectRoot, sessionKey,
        checkedAt: common.checkedAt, clock: this.clock, resourceGuard: executionGuard,
        verifyAdmission: assertLiveCapability,
        onApplying: async () => {
          await this.recoveryStore.pin({sessionId: session.sessionId, requestId: session.requestId,
            requestDigest: this.starts.get(session.requestId).digest, command: session.command,
            checkedAt: common.checkedAt, codeSnapshot, closure, sessionKey, tokenUsage: session.tokenUsage,
            startedAt: session.startedAt, effectiveModel: {providerId: this.capability.providerId,
              modelId: this.capability.modelId, modelVersion: this.capability.modelVersion,
              adapterVersion: this.capability.adapterVersion, capabilityDigest: this.capabilityDigest}});
          this.phase(session, "APPLYING");
        },
        signal: session.controller.signal});
      session.result = applied.result;
      session.runStatus = "SUCCEEDED";
      session.phase = applied.receipt.noOp ? "READY_TO_COMMIT" : "APPLIED";
      session.updatedAt = this.clock();
      await this.startLedger.finish(session.requestId, session.sessionId, this.summary(session));
      await this.recordHistory(session);
      await this.recoveryStore.clear(session.sessionId);
      session.recoveryInputs = null;
      if (applied.result.postCheckPassed) await this.statusInvalidationStore?.clearVerified(session, applied.result);
      this.phase(session, session.phase);
    } catch (error) {
      const analysisStarted = session.phase !== "CREATED";
      let published = false;
      if (["APPLYING", "APPLIED"].includes(session.phase) && session.recoveryInputs) {
        const rejectedNoOp = noOpClosure(session.recoveryInputs.closure) &&
          (CANVAS_ERRORS[error?.code] || error?.code) === "SNAPSHOT_STALE";
        if (rejectedNoOp) {
          try { await this.recoveryStore.clear(session.sessionId); }
          catch { published = true; }
        } else {
          try { published = noOpClosure(session.recoveryInputs.closure) && this.recoveryStore.hasPending() ||
            Boolean(await this.repository.readImplementationMapReceipt(session.recoveryInputs.closure)); }
          catch { published = true; }
          if (!published) {
            try { await this.recoveryStore.clear(session.sessionId); }
            catch { published = true; }
          }
        }
      }
      session.runStatus = published ? "RECOVERY_REQUIRED" : error?.code === "CANCELLED" ? "CANCELLED" : "FAILED";
      session.error = safeError(published ? {code: "RECOVERY_REQUIRED"} : error);
      if (published) { this.recovery = session; recoveryProjects.set(this.projectId, session); this.phase(session, "RECONCILING"); }
      else session.recoveryInputs = null;
      try {
        await this.startLedger.finish(session.requestId, session.sessionId, this.summary(session));
        if (!published) await this.recordHistory(session);
      }
      catch {
        if (published || this.recoveryStore.hasPending()) {
          session.runStatus = "RECOVERY_REQUIRED";
          session.error = safeError({code: "RECOVERY_REQUIRED"});
          this.recovery = session;
          recoveryProjects.set(this.projectId, session);
        } else {
          session.runStatus = "FAILED";
          session.error = safeError({code: "INTERNAL"});
        }
      }
      // The durable pin is sufficient for reconciliation. Release the full
      // draft bodies and analysis closure while this session is unresolved.
      if (session.runStatus === "RECOVERY_REQUIRED" && this.recoveryStore.hasPending())
        session.recoveryInputs = null;
      if (analysisStarted && session.runStatus !== "CANCELLED") {
        const reason = session.runStatus === "RECOVERY_REQUIRED" ? "RECOVERY_REQUIRED" :
          error?.code === "SNAPSHOT_STALE" ? "CODE_DRIFT" : "ANALYSIS_FAILED";
        try { await this.invalidateCurrentMap(reason, session); }
        catch { session.runStatus = "RECOVERY_REQUIRED"; session.error = safeError({code: "RECOVERY_REQUIRED"}); }
      }
    } finally {
      codeSnapshot?.redactedTexts?.clear();
      try { this.onEvent(this.summary(session)); } catch { /* Observer failure is isolated. */ }
    }
  }

  async reconcile(sessionId) {
    const index = await this.repository.loadIndex();
    if (index.project?.projectId !== this.projectId) fail("PROJECT_MISMATCH");
    if (this.active?.sessionId === sessionId) await this.active.promise;
    const session = this.recovery;
    if (!session || session.sessionId !== sessionId || !session.recoveryInputs) {
      const completed = [...this.starts.values()].map(item => item.session).find(item => item.sessionId === sessionId);
      if (completed?.runStatus === "SUCCEEDED") return Promise.resolve(this.summary(completed));
      if (this.recoveryStore.hasPending()) return this.reconcilePersisted(sessionId);
      fail("CONFLICT");
    }
    if (session.reconcilePromise) return session.reconcilePromise;
    session.reconcilePromise = this.reconcileOne(session).finally(() => { session.reconcilePromise = null; });
    return session.reconcilePromise;
  }

  async reconcileOne(session) {
    const {closure, codeSnapshot, sessionKey} = session.recoveryInputs;
    const receipt = await this.repository.readImplementationMapReceipt(closure);
    if (!receipt && !noOpClosure(closure)) fail("RECOVERY_REQUIRED");
    const applied = await applyVerifiedPlan({repository: this.repository, snapshotService: this.snapshotService,
      resultStore: this.resultStore, closure, codeSnapshot, projectRoot: this.projectRoot, sessionKey,
      checkedAt: closure.certificate?.checkedAt || this.clock(), clock: this.clock,
      resourceGuard: createMemoryGuard()});
    session.result = applied.result;
    session.error = null;
    session.runStatus = "SUCCEEDED";
    session.phase = applied.receipt.noOp ? "READY_TO_COMMIT" : "APPLIED";
    session.updatedAt = this.clock();
    await this.startLedger.finish(session.requestId, session.sessionId, this.summary(session));
    await this.recordHistory(session);
    await this.recoveryStore.clear(session.sessionId);
    if (applied.result.postCheckPassed) await this.statusInvalidationStore?.clearVerified(session, applied.result);
    session.recoveryInputs = null;
    this.recovery = null;
    if (recoveryProjects.get(this.projectId) === session) recoveryProjects.delete(this.projectId);
    this.phase(session, session.phase);
    return this.summary(session);
  }

  reconcilePersisted(sessionId) {
    if (this.startupReconcile) {
      if (this.startupReconcileSessionId !== sessionId) fail("CONFLICT");
      return this.startupReconcile;
    }
    this.startupReconcileSessionId = sessionId;
    this.startupReconcile = this.reconcileStoredOne(sessionId).finally(() => {
      this.startupReconcile = null;
      this.startupReconcileSessionId = null;
    });
    return this.startupReconcile;
  }

  async reconcileStoredOne(sessionId) {
    const pinned = await this.recoveryStore.read();
    if (!pinned || pinned.sessionId !== sessionId) fail("CONFLICT");
    const durable = await this.startLedger.read(pinned.requestId);
    if (!durable || durable.sessionId !== sessionId || durable.requestDigest !== pinned.requestDigest ||
      durable.applyCommandId !== pinned.closure.execution.applyCommandId ||
      pinned.startedAt && pinned.startedAt !== durable.summary.startedAt) fail("RECOVERY_REQUIRED");
    const receipt = await this.repository.readImplementationMapReceipt(pinned.closure,
      {recoveryRemoveEvidenceDigest: pinned.removeEvidenceDigest || null,
        recoveryTransitionEvidenceDigest: pinned.transitionEvidenceDigest || null});
    if (!receipt && !noOpClosure(pinned.closure)) fail("RECOVERY_REQUIRED");
    const session = {sessionId, requestId: pinned.requestId, command: pinned.command,
      applyCommandId: pinned.closure.execution.applyCommandId, tokenUsage: pinned.tokenUsage,
      effectiveModel: pinned.effectiveModel,
      phase: "RECONCILING", runStatus: "RECOVERY_REQUIRED", startedAt: durable.summary.startedAt,
      updatedAt: this.clock(), result: null, error: null};
    // The recovery pin keeps only compact status; the immutable input manifest
    // carries the excerpt digests needed to confirm the original model input.
    const codeSnapshot = {...pinned.codeSnapshot, inventory: pinned.closure.input.code.inventory,
      readInputs: pinned.closure.input.code.readInputs};
    const context = {snapshotService: this.snapshotService, resultStore: this.resultStore,
      closure: pinned.closure, codeSnapshot, projectRoot: this.projectRoot,
      sessionKey: await this.recoveryStore.readKey(sessionId, pinned.closure.execution.applyCommandId),
      clock: this.clock, resourceGuard: createMemoryGuard()};
    const applied = receipt
      ? await reconcilePublishedPlan({...context, receipt})
      : await applyVerifiedPlan({...context, repository: this.repository, checkedAt: pinned.checkedAt});
    session.result = applied.result;
    session.runStatus = "SUCCEEDED";
    session.phase = applied.receipt.noOp ? "READY_TO_COMMIT" : "APPLIED";
    session.updatedAt = this.clock();
    await this.startLedger.finish(pinned.requestId, sessionId, this.summary(session));
    if (pinned.tokenUsage) await this.recordHistory(session);
    await this.recoveryStore.clear(sessionId);
    if (applied.result.postCheckPassed) await this.statusInvalidationStore?.clearVerified(session, applied.result);
    this.phase(session, session.phase);
    this.lastAttempt = session;
    this.starts.set(pinned.requestId, {digest: pinned.requestDigest, session});
    recoveryProjects.delete(this.projectId);
    return this.summary(session);
  }
}

module.exports = {ImplementationMapService, supportedTransitionShape,
  selectPublishableStructuralTransitions};
