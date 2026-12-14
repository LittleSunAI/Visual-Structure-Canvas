"use strict";

const SAFE_OPERATION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u;

function commitError(message, code = "PROJECT_CROSS_STORE_INVALID_ARGUMENT", cause = null) {
  const error = new Error(message, cause ? {cause} : undefined);
  error.code = code;
  return error;
}

function operationId(value) {
  const normalized = String(value || "").trim();
  if (!SAFE_OPERATION_ID.test(normalized)) throw commitError("A stable operationId is required.");
  return normalized;
}

function receiptFor(value, expectedOperationId) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw commitError("Document commit did not return an immutable revision receipt.", "PROJECT_DOCUMENT_COMMIT_INVALID");
  }
  if (value.operationId !== expectedOperationId) {
    throw commitError("Document revision receipt belongs to another operationId.", "PROJECT_DOCUMENT_COMMIT_INVALID");
  }
  if (typeof value.revisionRef !== "string" || !value.revisionRef.trim()) {
    throw commitError("Document revision receipt has no revisionRef.", "PROJECT_DOCUMENT_COMMIT_INVALID");
  }
  if (!Number.isSafeInteger(value.revision) || value.revision < 1) {
    throw commitError("Document revision receipt has no positive revision.", "PROJECT_DOCUMENT_COMMIT_INVALID");
  }
  return Object.freeze({...value, revisionRef:value.revisionRef.trim()});
}

function activationFor(events, id) {
  return events.find(event => event?.payload?.operationId === id) || null;
}

class CrossStoreRevisionCommitter {
  constructor({documentStore, projectStore, prepareTransition, rebuildDerived = null} = {}) {
    for (const method of ["findByOperationId", "commitImmutableRevision", "revisionExists"]) {
      if (typeof documentStore?.[method] !== "function") throw commitError(`documentStore.${method} is required.`);
    }
    for (const method of ["readRunState", "readRunEvents", "commitRunTransition"]) {
      if (typeof projectStore?.[method] !== "function") throw commitError(`projectStore.${method} is required.`);
    }
    if (typeof prepareTransition !== "function") throw commitError("prepareTransition is required.");
    if (rebuildDerived !== null && typeof rebuildDerived !== "function") throw commitError("rebuildDerived must be a function.");
    this.documentStore = documentStore;
    this.projectStore = projectStore;
    this.prepareTransition = prepareTransition;
    this.rebuildDerived = rebuildDerived;
  }

  async commitAndActivate({operationId: rawOperationId, projectId, runId, document}) {
    const id = operationId(rawOperationId);
    if (typeof projectId !== "string" || !projectId || typeof runId !== "string" || !runId) {
      throw commitError("projectId and runId are required.");
    }
    let revision = await this.documentStore.findByOperationId(id);
    const reusedRevision = Boolean(revision);
    if (!revision) revision = await this.documentStore.commitImmutableRevision({operationId:id, document});
    revision = receiptFor(revision, id);
    await this.#assertRevisionExists(revision);

    // Always retry the exact transition before a strict journal read. If a
    // crash happened after state replace but before its marker append,
    // ProjectWorkflowStore can now append that missing marker idempotently.
    const transition = await this.prepareTransition({operationId:id, projectId, runId, revision});
    const prepared = this.#prepareTransition(transition, revision, id);
    let committed;
    try {
      committed = await this.projectStore.commitRunTransition(prepared);
    } catch (error) {
      const concurrentReplay = await this.#readActivation(projectId, runId, id).catch(() => null);
      if (!concurrentReplay) throw error;
      return this.#finishReplay({projectId, runId, id, replay:concurrentReplay});
    }

    const authoritative = await this.#readAuthoritative(projectId, runId, id, revision.revisionRef);
    await this.#rebuild(authoritative, revision, id);
    return {committed:Boolean(committed?.committed), linked:true, replayed:reusedRevision || committed?.committed === false, revision, state:authoritative.state, event:committed.event};
  }

  #prepareTransition(transition, revision, id) {
    if (!transition || typeof transition !== "object" || !transition.state || !transition.event) {
      throw commitError("prepareTransition must return state and event.");
    }
    const refs = Object.values(transition.state.documentRefs || {});
    if (!refs.includes(revision.revisionRef)) {
      throw commitError("Project state does not activate the committed revisionRef.", "PROJECT_DOCUMENT_ACTIVATION_INVALID");
    }
    const payload = transition.event.payload || {};
    for (const [field, expected] of [["operationId", id], ["documentRef", revision.revisionRef]]) {
      if (payload[field] !== undefined && payload[field] !== expected) {
        throw commitError(`RunEvent payload.${field} conflicts with the committed document revision.`, "PROJECT_DOCUMENT_ACTIVATION_INVALID");
      }
    }
    return {
      state: transition.state,
      event: {...transition.event, payload:{...payload, operationId:id, documentRef:revision.revisionRef, ...(revision.documentKind ? {documentKind:revision.documentKind} : {})}},
      expectedStateRevision: transition.expectedStateRevision
    };
  }

  async #readActivation(projectId, runId, id) {
    const events = await this.projectStore.readRunEvents(projectId, runId);
    const matches = events.filter(event => event?.payload?.operationId === id);
    if (matches.length > 1) throw commitError(`operationId ${id} has more than one project activation.`, "RECONCILE_REQUIRED");
    return matches[0] || null;
  }

  async #finishReplay({projectId, runId, id, replay}) {
    const ref = replay?.payload?.documentRef;
    if (!ref) throw commitError(`operationId ${id} activation has no documentRef.`, "RECONCILE_REQUIRED");
    const revision = receiptFor(await this.documentStore.findByOperationId(id), id);
    if (revision.revisionRef !== ref) throw commitError(`operationId ${id} resolves to a different document revision.`, "RECONCILE_REQUIRED");
    await this.#assertRevisionExists(revision);
    const authoritative = await this.#readAuthoritative(projectId, runId, id, ref);
    await this.#rebuild(authoritative, revision, id);
    return {committed:false, linked:true, replayed:true, revision, state:authoritative.state, event:replay};
  }

  async #assertRevisionExists(revision) {
    let exists = false;
    try { exists = await this.documentStore.revisionExists(revision.revisionRef); }
    catch (error) { throw commitError("Cannot verify the immutable document revision.", "PROJECT_DOCUMENT_REVISION_CHECK_FAILED", error); }
    if (!exists) throw commitError("Project activation cannot reference a missing document revision.", "PROJECT_DOCUMENT_REVISION_MISSING");
  }

  async #readAuthoritative(projectId, runId, id, ref) {
    const [state, events] = await Promise.all([
      this.projectStore.readRunState(projectId, runId),
      this.projectStore.readRunEvents(projectId, runId)
    ]);
    const activation = activationFor(events, id);
    if (!activation || activation.payload?.documentRef !== ref || !Object.values(state?.documentRefs || {}).includes(ref)) {
      throw commitError(`operationId ${id} was not durably activated in project journal and state.`, "RECONCILE_REQUIRED");
    }
    return {state, events};
  }

  async #rebuild(authoritative, revision, id) {
    if (!this.rebuildDerived) return;
    try { await this.rebuildDerived({...authoritative, revision, operationId:id}); }
    catch (error) {
      const failure = commitError("Document revision is active, but derived manifests or snapshots could not be rebuilt.", "PROJECT_DERIVED_REBUILD_FAILED", error);
      failure.canonicalCommitted = true;
      failure.operationId = id;
      failure.revisionRef = revision.revisionRef;
      throw failure;
    }
  }
}

module.exports = {CrossStoreRevisionCommitter};
