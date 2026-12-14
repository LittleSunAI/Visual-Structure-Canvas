"use strict";

const {validateSpaceIndex} = require("./spaces");
const {withSessionProgress} = require("./session-progress");
const {canonicalJson} = require("./canonical");

class ImplementationMapReadFacade {
  constructor({projectId, repository, resultStore, viewPreferencesStore, startLedger = null,
    recoveryStore = null, readLegacyCanvas = null, sourceDriftStore = null, statusInvalidationStore = null, jobService = null,
    canStart = async () => true} = {}) {
    if (typeof projectId !== "string" || !repository?.loadIndex || !resultStore?.getState || !resultStore?.listOutcomes || !viewPreferencesStore?.getState ||
      resultStore.projectId !== projectId || viewPreferencesStore.projectId !== projectId ||
      startLedger !== null && (startLedger.projectId !== projectId || typeof startLedger.latestTerminalSummary !== "function") ||
      recoveryStore !== null && (recoveryStore.projectId !== projectId || typeof recoveryStore.read !== "function" ||
        typeof recoveryStore.hasPending !== "function" || typeof startLedger?.read !== "function") ||
      readLegacyCanvas !== null && typeof readLegacyCanvas !== "function" ||
      sourceDriftStore !== null && (sourceDriftStore.projectId !== projectId || typeof sourceDriftStore.read !== "function") ||
      typeof canStart !== "function" ||
      jobService !== null && (jobService.projectId !== projectId || typeof jobService.start !== "function" ||
        typeof jobService.cancel !== "function" || typeof jobService.reconcile !== "function" ||
        typeof jobService.summary !== "function"))
      throw new TypeError("Invalid implementation-map read facade.");
    this.projectId = projectId;
    this.repository = repository;
    this.resultStore = resultStore;
    this.viewPreferencesStore = viewPreferencesStore;
    this.startLedger = startLedger;
    this.recoveryStore = recoveryStore;
    this.readLegacyCanvas = readLegacyCanvas;
    this.sourceDriftStore = sourceDriftStore;
    this.statusInvalidationStore = statusInvalidationStore;
    this.jobService = jobService;
    this.canStart = canStart;
  }

  async legacySpaces() {
    const legacy = await this.readLegacyCanvas();
    const canvas = legacy?.canvas;
    if (!Array.isArray(legacy?.nodes) || !canvas || ![canvas.panX, canvas.panY, canvas.zoom].every(Number.isFinite) || canvas.zoom < 0.05 || canvas.zoom > 8) {
      const invalid = new Error("Legacy Canvas viewport is invalid."); invalid.code = "UNSUPPORTED_SCHEMA"; throw invalid;
    }
    return {ideas: {viewport: {x: canvas.panX, y: canvas.panY, zoom: canvas.zoom}},
      implementation: {lifecycle: "absent", certificate: null, viewport: {x: 0, y: 0, zoom: 1}}};
  }

  async getState() {
    const readOnce = async () => {
      let spaces, index;
      try {
        index = await this.repository.loadIndex();
        if (index.project.projectId !== this.projectId) { const error = new Error("Project mismatch."); error.code = "PROJECT_MISMATCH"; throw error; }
        spaces = validateSpaceIndex(index);
      } catch (error) {
        if (error.code !== "canonical_store_missing" || !this.readLegacyCanvas) throw error;
        spaces = await this.legacySpaces();
      }
      const recoveryPending = this.recoveryStore?.hasPending() || false;
      const [retained, viewPreferences, lastAttempt, pinned, knownSourceChangedAt] = await Promise.all([
        this.resultStore.getState(), this.viewPreferencesStore.getState(index), this.startLedger?.latestTerminalSummary() || null,
        recoveryPending ? this.recoveryStore.read() : null, this.sourceDriftStore?.read() || null
      ]);
      for (const result of [retained.lastAttempt, retained.lastSuccessfulResult]) {
        if (!result || result.sessionId !== lastAttempt?.sessionId) continue;
        if (!lastAttempt.result || canonicalJson(result.result) !== canonicalJson(lastAttempt.result)) {
          const error = new Error("Implementation result disagrees with its terminal session.");
          error.code = "RECOVERY_REQUIRED"; throw error;
        }
      }
      if (recoveryPending && !pinned) {
        const error = new Error("Implementation recovery changed while reading state.");
        error.code = "CONFLICT"; throw error;
      }
      let activeSession = null;
      if (this.jobService?.active) activeSession = this.jobService.summary(this.jobService.active);
      if (pinned) {
        const durable = await this.startLedger.read(pinned.requestId);
        if (!durable || durable.sessionId !== pinned.sessionId || durable.requestDigest !== pinned.requestDigest ||
          durable.applyCommandId !== pinned.closure?.execution?.applyCommandId ||
          pinned.startedAt && pinned.startedAt !== durable.summary.startedAt) {
          const error = new Error("Implementation recovery identity disagrees with the start journal.");
          error.code = "RECOVERY_REQUIRED"; throw error;
        }
        activeSession = withSessionProgress({...durable.summary, phase: "RECONCILING", runStatus: "RECOVERY_REQUIRED",
          error: {code: "RECOVERY_REQUIRED", message: "RECOVERY_REQUIRED", retryable: false}});
      }
      let invalidation = null, invalidationCorrupt = false;
      if (this.statusInvalidationStore) {
        try { invalidation = await this.statusInvalidationStore.read(); }
        catch { invalidationCorrupt = true; }
      }
      const certificate = spaces.implementation.certificate;
      const matching = candidate => candidate && certificate &&
        candidate.implementationSemanticRevision === certificate.implementationSemanticRevision &&
        candidate.implementationDigest === certificate.implementationDigest;
      const retainedResult = retained.lastSuccessfulResult?.result;
      const verified = matching(retainedResult) ? retainedResult : matching(certificate) ? certificate : null;
      if (invalidation && (!matching(invalidation) ||
        retained.lastSuccessfulResult?.sessionId !== invalidation.lastVerifiedSessionId &&
          verified && Date.parse(verified.checkedAt) > Date.parse(invalidation.observedAt))) invalidation = null;
      const sourceChanged = verified && knownSourceChangedAt &&
        Date.parse(knownSourceChangedAt) >= Date.parse(verified.checkedAt);
      const analysisFailed = lastAttempt && ["FAILED", "EXPIRED", "RECOVERY_REQUIRED"].includes(lastAttempt.runStatus) &&
        lastAttempt.phase !== "CREATED" && verified &&
        Date.parse(lastAttempt.startedAt) >= Date.parse(verified.checkedAt);
      const effectiveMapStatus = {status: spaces.implementation.lifecycle === "absent" ? null :
        invalidation || invalidationCorrupt || sourceChanged || analysisFailed ? "NOT_CONFIRMED" :
          verified?.status || "NOT_CONFIRMED", invalidation};
      return {
        projectId: this.projectId,
        updateAvailable: Boolean(this.jobService) && await this.canStart(false) === true,
        lifecycle: spaces.implementation.lifecycle,
        certificate: spaces.implementation.certificate,
        activeSession,
        lastAttempt: withSessionProgress(lastAttempt),
        lastSuccessfulResult: retained.lastSuccessfulResult,
        knownSourceChangedAt,
        effectiveMapStatus,
        viewPreferences,
        viewport: {ideas: spaces.ideas.viewport, implementation: spaces.implementation.viewport}
      };
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try { return await readOnce(); }
      catch (error) { if (error.code !== "CONFLICT" || attempt === 2) throw error; }
    }
  }

  async listOutcomes({sessionId, kind, cursor, limit} = {}) {
    let index;
    try { index = await this.repository.loadIndex(); }
    catch (error) {
      if (error.code !== "canonical_store_missing" || !this.readLegacyCanvas) throw error;
      await this.legacySpaces();
    }
    if (index && index.project?.projectId !== this.projectId) {
      const error = new Error("Project mismatch."); error.code = "PROJECT_MISMATCH"; throw error;
    }
    return this.resultStore.listOutcomes({sessionId, kind, cursor, limit});
  }

  async getProjectionPage(request) {
    let index;
    try {
      index = await this.repository.loadIndex();
    } catch (error) {
      if (error.code !== "canonical_store_missing" || !this.readLegacyCanvas) throw error;
      await this.legacySpaces();
      // An unopened legacy store has no technical entities. Reading it must not materialize Canvas.
      return {spaceId: "implementation", lifecycle: "absent", projectRevision: null, implementationDigest: null,
        semanticRevision: 0, layoutRevision: 0, kind: request.kind, items: [], total: 0, nextOffset: null};
    }
    if (index.project.projectId !== this.projectId) { const error = new Error("Project mismatch."); error.code = "PROJECT_MISMATCH"; throw error; }
    if (typeof this.repository.implementationProjectionPage !== "function") throw new TypeError("Technical projection reader is unavailable.");
    try { return await this.repository.implementationProjectionPage({...request, expectedProjectId: this.projectId}); }
    catch (error) { if (error.code === "project_mismatch") error.code = "PROJECT_MISMATCH"; throw error; }
  }

  async start(request) {
    if (this.jobService && await this.canStart(true) === true) return this.jobService.start(request);
    const error = new Error("No approved implementation-map model adapter is available."); error.code = "MODEL_CAPABILITY"; throw error;
  }
  cancel(sessionId) {
    if (this.jobService) return this.jobService.cancel(sessionId);
    const error = new Error("No implementation-map job is available."); error.code = "CONFLICT"; throw error;
  }
  async arrange({requestId, layout, expectedLayoutRevision} = {}) {
    const index = await this.repository.loadIndex();
    if (index.project.projectId !== this.projectId) { const error = new Error("Project mismatch."); error.code = "PROJECT_MISMATCH"; throw error; }
    if (typeof this.repository.arrangeImplementation !== "function") throw new TypeError("Technical layout writer is unavailable.");
    try {
      const receipt = await this.repository.arrangeImplementation({commandId: requestId,
        baseRevision: index.project.revision, authorization: {mode: "workspaceWrite"}},
      {layout, expectedLayoutRevision, expectedProjectId: this.projectId});
      const published = await this.repository.loadIndex();
      if (published.project.projectId !== this.projectId) { const error = new Error("Project mismatch."); error.code = "PROJECT_MISMATCH"; throw error; }
      return {projectRevision: receipt.revision, layoutRevision: receipt.layoutRevision};
    } catch (error) {
      if (error.code === "revision_conflict" || error.code === "entity_unavailable") error.code = "CONFLICT";
      if (error.code === "project_mismatch") error.code = "PROJECT_MISMATCH";
      throw error;
    }
  }
  async move({requestId, capsuleId, position, expectedLayoutRevision} = {}) {
    const index = await this.repository.loadIndex();
    if (index.project.projectId !== this.projectId) { const error = new Error("Project mismatch."); error.code = "PROJECT_MISMATCH"; throw error; }
    if (typeof this.repository.moveImplementationCapsule !== "function") throw new TypeError("Technical placement writer is unavailable.");
    try {
      const receipt = await this.repository.moveImplementationCapsule({commandId: requestId,
        baseRevision: index.project.revision, authorization: {mode: "workspaceWrite"}}, capsuleId,
      position, {expectedLayoutRevision, expectedProjectId: this.projectId});
      const published = await this.repository.loadIndex();
      if (published.project.projectId !== this.projectId) { const error = new Error("Project mismatch."); error.code = "PROJECT_MISMATCH"; throw error; }
      return {projectRevision: receipt.revision, layoutRevision: receipt.layoutRevision};
    } catch (error) {
      if (error.code === "revision_conflict" || error.code === "entity_unavailable" || error.code === "entity_not_found") error.code = "CONFLICT";
      if (error.code === "ownership_violation") error.code = "OWNERSHIP_VIOLATION";
      if (error.code === "project_mismatch") error.code = "PROJECT_MISMATCH";
      throw error;
    }
  }
  async setViewPreferences({patch, expectedPreferencesRevision} = {}) {
    const current = await this.getState(); // Verify the facade still belongs to this project before writing UI state.
    if (current.lifecycle === "absent" &&
      (patch?.viewport?.spaceId === "implementation" || patch?.selectedCapsule?.implementation != null)) {
      const error = new Error("Technical view target needs a materialized Canvas.");
      error.code = "INVALID_REQUEST"; throw error;
    }
    let preferences;
    try { preferences = await this.viewPreferencesStore.set(patch, expectedPreferencesRevision); }
    catch (error) {
      if (error.code === "validation_failed") error.code = "INVALID_REQUEST";
      if (error.code === "ownership_violation") error.code = "OWNERSHIP_VIOLATION";
      if (error.code === "entity_unavailable") error.code = "CONFLICT";
      if (error.code === "project_mismatch") error.code = "PROJECT_MISMATCH";
      throw error;
    }
    return {preferences, viewport: (await this.getState()).viewport};
  }
  reconcile(sessionId) {
    if (this.jobService) return this.jobService.reconcile(sessionId);
    const error = new Error("No implementation-map job is available."); error.code = "CONFLICT"; throw error;
  }
}

module.exports = {ImplementationMapReadFacade};
