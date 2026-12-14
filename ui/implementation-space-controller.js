(function (root) {
  "use strict";

  const MARKER_KINDS = Object.freeze({created: "new", updated: "changed", attention: "attention"});

  function unwrap(response) {
    if (response?.ok === true) return response.value;
    const error = new Error(response?.error?.message || "Technical map read failed.");
    error.code = response?.error?.code || "INTERNAL";
    throw error;
  }
  function cancelled(signal) {
    if (!signal?.aborted) return;
    const error = new Error("Technical map load was cancelled."); error.code = "CANCELLED"; throw error;
  }
  function sameProjection(state, graph) {
    return state?.lifecycle === graph?.lifecycle && (graph.lifecycle === "absent" && graph.semanticRevision === 0 && graph.implementationDigest === null ||
      graph.lifecycle === "ready" && state.certificate?.implementationSemanticRevision === graph.semanticRevision &&
        state.certificate.implementationDigest === graph.implementationDigest);
  }
  async function loadMarkers({api, projectId, retained, certificate, graph, signal}) {
    const markers = new Map();
    if (api.authoredGetState && graph.lifecycle === "ready") {
      const authored = unwrap(await api.authoredGetState(projectId));
      cancelled(signal);
      const verification = authored?.verification;
      if (verification && verification.semanticRevision === graph.semanticRevision &&
          certificate?.implementationSemanticRevision === graph.semanticRevision &&
          Array.isArray(verification.checkedCapsuleIds) &&
          verification.checkedCapsuleIds.every(id => graph.capsules.some(capsule => capsule.id === id))) {
        const checked = new Set(verification.checkedCapsuleIds);
        for (const capsule of graph.capsules) markers.set(capsule.id,
          checked.has(capsule.id) ? "new" : "old");
        return markers;
      }
    }
    if (!retained || !certificate || retained.result?.implementationSemanticRevision !== graph.semanticRevision ||
      certificate.implementationSemanticRevision !== graph.semanticRevision ||
      retained.result.implementationDigest !== certificate.implementationDigest) return markers;
    const current = new Set(graph.capsules.map(capsule => capsule.id));
    for (const [kind, marker] of Object.entries(MARKER_KINDS)) {
      if (kind === "created" && graph.semanticRevision === 1 || !retained.result.counts?.[kind]) continue;
      let cursor = null, loaded = 0;
      const cursors = new Set();
      do {
        cancelled(signal);
        const page = unwrap(await api.listOutcomes({projectId, sessionId: retained.sessionId, kind, cursor, limit: 50}));
        cancelled(signal);
        if (page?.sessionId !== retained.sessionId || page.outcomeSetDigest !== retained.result.outcomeSetDigest ||
          page.kind !== kind || !Array.isArray(page.items) || page.items.length > 50 ||
          page.items.some(item => item?.kind !== kind) ||
          page.nextCursor !== null && (typeof page.nextCursor !== "string" || !page.nextCursor || cursors.has(page.nextCursor) || !page.items.length))
          throw new TypeError("Invalid technical outcome page.");
        for (const item of page.items) if (current.has(item.capsuleId)) markers.set(item.capsuleId, marker);
        loaded += page.items.length;
        if (loaded > retained.result.counts[kind]) throw new TypeError("Technical outcome count exceeded.");
        cursor = page.nextCursor;
        if (cursor) cursors.add(cursor);
      } while (cursor);
      if (loaded !== retained.result.counts[kind]) throw new TypeError("Incomplete technical outcome pages.");
    }
    return markers;
  }

  class ImplementationSpaceController {
    constructor({api, host, appShell, currentProjectId, loadProjection, projectView, render,
      onSelect = () => {}, onSelection = () => {}, onOpenDocument = () => {}, onOpenOutline = () => {},
      onProjection = () => {}} = {}) {
      if (!api?.getState || !api?.getProjectionPage || !api?.listOutcomes || !host?.replaceChildren ||
        !appShell?.classList?.add || typeof currentProjectId !== "function" ||
        typeof loadProjection !== "function" || typeof projectView !== "function" ||
        typeof render !== "function" || typeof onSelect !== "function" || typeof onSelection !== "function" ||
        typeof onOpenDocument !== "function" || typeof onOpenOutline !== "function" ||
        typeof onProjection !== "function")
        throw new TypeError("Invalid technical space controller.");
      Object.assign(this, {api, host, appShell, currentProjectId, loadProjection, projectView, render,
        onSelect, onSelection, onOpenDocument, onOpenOutline, onProjection});
      this.generation = 0; this.abortController = null; this.projectId = null;
      this.selectionGeneration = 0;
      this.rightTabGeneration = 0;
      this.graph = null; this.state = null; this.markers = new Map(); this.search = null;
      this.revealedCapsuleId = null;
    }

    close() {
      const previousProjectId = this.projectId;
      this.generation += 1;
      this.selectionGeneration += 1;
      this.rightTabGeneration += 1;
      this.abortController?.abort(); this.abortController = null;
      this.projectId = null; this.graph = null; this.state = null; this.markers = new Map(); this.search = null;
      this.revealedCapsuleId = null;
      this.host.hidden = true; this.host.replaceChildren();
      this.appShell.classList.remove("implementation-space-mode");
      if (previousProjectId) try { this.onProjection(previousProjectId, null); }
      catch { /* A reader observer cannot undo a closed map. */ }
    }

    async open(projectId) {
      if (typeof projectId !== "string" || !projectId || this.currentProjectId() !== projectId)
        throw new TypeError("Invalid technical project selection.");
      if (this.projectId && this.projectId !== projectId) this.close();
      this.selectionGeneration += 1;
      this.rightTabGeneration += 1;
      const generation = ++this.generation;
      this.abortController?.abort();
      const controller = new AbortController(); this.abortController = controller;
      const check = () => {
        cancelled(controller.signal);
        if (generation !== this.generation || this.currentProjectId() !== projectId) {
          controller.abort(); cancelled(controller.signal);
        }
      };
      let renderStarted = false;
      try {
        let state, graph;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          state = unwrap(await this.api.getState(projectId)); check();
          if (state?.projectId !== projectId || !state.viewPreferences || !state.viewport?.implementation)
            throw new TypeError("Technical map state belongs to another project.");
          graph = await this.loadProjection({api: this.api, projectId, signal: controller.signal}); check();
          if (sameProjection(state, graph)) break;
          if (attempt === 1) {
            const error = new Error("Technical map changed while it was being opened.");
            error.code = "SNAPSHOT_STALE"; throw error;
          }
        }
        const markers = await loadMarkers({api: this.api, projectId, retained: state.lastSuccessfulResult,
          certificate: state.certificate, graph, signal: controller.signal}); check();
        const search = state.viewPreferences.implementationSearch;
        const projection = this.projectView(graph, {...search, markers});
        renderStarted = true;
        await this.render({host: this.host, projection, viewport: state.viewport.implementation,
          markers, selectedCapsuleId: state.viewPreferences.selectedCapsule?.implementation,
          onSelect: capsuleId => this.onSelect(projectId, capsuleId),
          onOpenDocument: capsule => this.onOpenDocument(projectId, capsule),
          onOpenOutline: (capsule, article) => this.onOpenOutline(projectId, capsule, article), signal: controller.signal});
        check();
        this.projectId = projectId; this.graph = graph; this.state = state; this.markers = markers; this.search = search;
        this.revealedCapsuleId = null;
        this.host.hidden = false;
        this.appShell.classList.add("implementation-space-mode");
        try { this.onProjection(projectId, graph); }
        catch { /* A reader observer cannot undo a loaded map. */ }
        try { this.onSelection(projectId, state.viewPreferences.selectedCapsule?.implementation || null, graph); }
        catch { /* A details view cannot undo a loaded map. */ }
        return {state, graph};
      } catch (error) {
        if (generation === this.generation) {
          if (this.projectId || renderStarted) this.close();
          else if (this.abortController === controller) this.abortController = null;
        }
        throw error;
      }
    }

    async select(capsuleId) {
      const projectId = this.projectId, graph = this.graph, token = ++this.selectionGeneration;
      if (!projectId || !graph || this.currentProjectId() !== projectId ||
        capsuleId !== null && !graph.capsules.some(item => item.id === capsuleId))
        throw new TypeError("Technical capsule selection is invalid.");
      const check = () => {
        if (token !== this.selectionGeneration || this.projectId !== projectId ||
          this.currentProjectId() !== projectId || this.graph !== graph) {
          const error = new Error("Technical selection was cancelled."); error.code = "CANCELLED"; throw error;
        }
      };
      let view;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const state = unwrap(await this.api.getState(projectId)); check();
        if (!sameProjection(state, graph)) {
          const error = new Error("Technical map changed during selection."); error.code = "SNAPSHOT_STALE"; throw error;
        }
        if (state.viewPreferences.selectedCapsule?.implementation === capsuleId) {
          view = {preferences: state.viewPreferences}; break;
        }
        try {
          view = unwrap(await this.api.setViewPreferences({projectId,
            patch: {selectedCapsule: {implementation: capsuleId}},
            expectedPreferencesRevision: state.viewPreferences.revision}));
          check(); break;
        } catch (error) {
          check();
          if (error.code !== "CONFLICT" || attempt === 1) throw error;
        }
      }
      check();
      this.state.viewPreferences = view.preferences;
      if (this.revealedCapsuleId && this.revealedCapsuleId !== capsuleId) {
        await this.project();
        check();
      }
      for (const card of this.host.querySelectorAll?.(".implementation-canvas-card") || [])
        card.classList.toggle("selected", card.dataset.capsuleId === capsuleId);
      try { this.onSelection(projectId, capsuleId, graph); }
      catch { /* A details view cannot undo a saved selection. */ }
      return view.preferences;
    }

    async setRightTab(tab) {
      if (!["details", "search", "update"].includes(tab)) throw new TypeError("Invalid technical panel tab.");
      const projectId = this.projectId, graph = this.graph, token = ++this.rightTabGeneration;
      if (!projectId || !graph || this.currentProjectId() !== projectId)
        throw new TypeError("Technical panel is not open.");
      const check = () => {
        if (token !== this.rightTabGeneration || this.projectId !== projectId ||
          this.currentProjectId() !== projectId || this.graph !== graph) {
          const error = new Error("Technical panel change was cancelled."); error.code = "CANCELLED"; throw error;
        }
      };
      let view;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const state = unwrap(await this.api.getState(projectId)); check();
        if (!sameProjection(state, graph)) {
          const error = new Error("Technical map changed during panel change."); error.code = "SNAPSHOT_STALE"; throw error;
        }
        if (state.viewPreferences.rightTab?.implementation === tab) {
          view = {preferences: state.viewPreferences}; break;
        }
        try {
          view = unwrap(await this.api.setViewPreferences({projectId,
            patch: {rightTab: {implementation: tab}},
            expectedPreferencesRevision: state.viewPreferences.revision}));
          check(); break;
        } catch (error) {
          check();
          if (error.code !== "CONFLICT" || attempt === 1) throw error;
        }
      }
      check(); this.state.viewPreferences = view.preferences;
      return view.preferences;
    }

    async project(options = {}) {
      if (!this.graph || !this.state || !this.projectId || this.currentProjectId() !== this.projectId)
        throw new TypeError("Technical space is not open for this project.");
      const generation = ++this.generation;
      this.abortController?.abort();
      const controller = new AbortController(); this.abortController = controller;
      const {revealCapsuleId = null, ...searchPatch} = options;
      const search = {...this.search, ...searchPatch};
      const projection = this.projectView(this.graph, {...search, markers: this.markers, revealCapsuleId});
      await this.render({host: this.host, projection, viewport: this.state.viewport.implementation,
        markers: this.markers, selectedCapsuleId: this.state.viewPreferences.selectedCapsule?.implementation,
        onSelect: capsuleId => this.onSelect(this.projectId, capsuleId),
        onOpenDocument: capsule => this.onOpenDocument(this.projectId, capsule),
        onOpenOutline: (capsule, article) => this.onOpenOutline(this.projectId, capsule, article), signal: controller.signal});
      cancelled(controller.signal);
      if (generation !== this.generation) { controller.abort(); cancelled(controller.signal); }
      this.search = search;
      this.revealedCapsuleId = revealCapsuleId;
      return projection;
    }
  }

  const exported = {ImplementationSpaceController, loadImplementationMarkers: loadMarkers};
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  if (root) root.ImplementationSpaceController = exported;
})(typeof window === "undefined" ? null : window);
