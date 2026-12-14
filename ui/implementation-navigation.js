(function (root) {
  "use strict";

  function cancelled() {
    const error = new Error("Technical space navigation was cancelled.");
    error.code = "CANCELLED";
    throw error;
  }

  function unwrap(response) {
    if (response?.ok === true) return response.value;
    const error = new Error(response?.error?.message || "Technical space navigation failed.");
    error.code = response?.error?.code || "INTERNAL";
    throw error;
  }

  function navigationPatch(preferences, spaceId, openTools = false) {
    if (!["ideas", "implementation"].includes(spaceId) ||
      !["elements", "implementation", "codex"].includes(preferences?.visibleLeftTab))
      throw new TypeError("Invalid technical space navigation.");
    const tool = spaceId === "ideas" ? "elements" : "implementation";
    return openTools ? {activeIdeaSpace: spaceId, visibleLeftTab: tool} : {activeIdeaSpace: spaceId};
  }

  class ImplementationNavigation {
    constructor({api, controller, currentProjectId, onState = () => {}} = {}) {
      if (typeof api?.getState !== "function" || typeof api?.setViewPreferences !== "function" ||
        typeof controller?.open !== "function" || typeof controller?.close !== "function" ||
        typeof currentProjectId !== "function" || typeof onState !== "function")
        throw new TypeError("Invalid technical space navigation.");
      Object.assign(this, {api, controller, currentProjectId, onState});
      this.generation = 0;
      this.pending = Promise.resolve();
    }

    notify(projectId, spaceId, view) {
      try { this.onState({projectId, spaceId, view}); }
      catch { /* A presentation observer cannot undo a saved view preference. */ }
      try {
        if (root?.dispatchEvent && typeof root.CustomEvent === "function")
          root.dispatchEvent(new root.CustomEvent("implementation-map:preferences", {
            detail: {projectId, activeIdeaSpace: spaceId,
              visibleLeftTab: view.preferences.visibleLeftTab}
          }));
      } catch { /* Presentation event listeners have no transaction authority. */ }
    }

    enqueue(run) {
      const result = this.pending.then(run);
      this.pending = result.catch(() => {});
      return result;
    }

    activate(spaceId, {openTools = false} = {}) {
      if (!["ideas", "implementation"].includes(spaceId) || typeof openTools !== "boolean")
        throw new TypeError("Invalid technical space navigation.");
      const generation = ++this.generation;
      const projectId = this.currentProjectId();
      if (typeof projectId !== "string" || !projectId) throw new TypeError("No active project.");
      const check = () => { if (generation !== this.generation || this.currentProjectId() !== projectId) cancelled(); };
      const run = async () => {
        check();
        const state = unwrap(await this.api.getState(projectId)); check();
        if (state?.projectId !== projectId || !state.viewPreferences ||
          !Number.isSafeInteger(state.viewPreferences.revision))
          throw new TypeError("Technical space state belongs to another project.");
        const patch = navigationPatch(state.viewPreferences, spaceId, openTools);
        const tool = spaceId === "ideas" ? "elements" : "implementation";
        const targetTab = openTools ? tool : state.viewPreferences.visibleLeftTab === "codex" ? "codex" : tool;
        const changed = state.viewPreferences.activeIdeaSpace !== spaceId ||
          state.viewPreferences.visibleLeftTab !== targetTab;
        const wasOpen = this.controller.projectId === projectId;
        let opened = false;
        try {
          if (spaceId === "implementation") {
            await this.controller.open(projectId); opened = true; check();
          }
          const view = changed ? unwrap(await this.api.setViewPreferences({projectId, patch,
            expectedPreferencesRevision: state.viewPreferences.revision})) :
            {preferences: state.viewPreferences, viewport: state.viewport};
          check();
          if (spaceId === "ideas") this.controller.close();
          else if (this.controller.state) this.controller.state.viewPreferences = view.preferences;
          this.notify(projectId, spaceId, view);
          return view;
        } catch (error) {
          if (opened && !wasOpen) this.controller.close();
          throw error;
        }
      };
      return this.enqueue(run);
    }

    showCodex() {
      const generation = ++this.generation;
      const projectId = this.currentProjectId();
      if (typeof projectId !== "string" || !projectId) throw new TypeError("No active project.");
      const check = () => { if (generation !== this.generation || this.currentProjectId() !== projectId) cancelled(); };
      return this.enqueue(async () => {
        check();
        const state = unwrap(await this.api.getState(projectId)); check();
        if (state?.projectId !== projectId || !state.viewPreferences ||
          !Number.isSafeInteger(state.viewPreferences.revision))
          throw new TypeError("Technical space state belongs to another project.");
        const view = state.viewPreferences.visibleLeftTab === "codex"
          ? {preferences: state.viewPreferences, viewport: state.viewport}
          : unwrap(await this.api.setViewPreferences({projectId, patch: {visibleLeftTab: "codex"},
            expectedPreferencesRevision: state.viewPreferences.revision}));
        check();
        if (this.controller.projectId === projectId && this.controller.state)
          this.controller.state.viewPreferences = view.preferences;
        this.notify(projectId, view.preferences.activeIdeaSpace, view);
        return view;
      });
    }

    close() {
      this.generation += 1;
      this.controller.close();
    }
  }

  const exported = {ImplementationNavigation, navigationPatch};
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  if (root) root.ImplementationNavigation = exported;
})(typeof window === "undefined" ? null : window);
