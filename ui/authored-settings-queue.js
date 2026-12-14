(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AuthoredSettingsQueue = factory().AuthoredSettingsQueue;
})(typeof window === "undefined" ? globalThis : window, function() {
  "use strict";
  class AuthoredSettingsQueue {
    constructor(write) { this.write = write; this.projects = new Map(); }
    load(projectId, settings, settingsRevision, {refresh = false} = {}) {
      const entry = this.projects.get(projectId);
      if (entry?.pending || entry?.error && !refresh) return structuredClone(entry.value);
      this.projects.set(projectId, {value: structuredClone(settings), pending: 0, sequence: 0,
        tail: Promise.resolve(), error: null, settingsRevision, conflict: null});
      return structuredClone(settings);
    }
    edit(projectId, settings, mutator) {
      if (!this.projects.has(projectId)) this.load(projectId, settings);
      const entry = this.projects.get(projectId), next = structuredClone(entry.value);
      mutator(next);
      entry.value = next; entry.pending++;
      const sequence = ++entry.sequence;
      const saved = entry.tail.catch(() => {}).then(async () => {
        try {
          if (entry.conflict) throw entry.conflict;
          const result = await this.write(projectId, next, entry.settingsRevision);
          const value = entry.settingsRevision === undefined ? result : result.settings;
          if (entry.settingsRevision !== undefined) {
            if (!Number.isSafeInteger(result.settingsRevision) || result.settingsRevision !== entry.settingsRevision + 1 || !value)
              throw new Error("Native settings ACK is invalid.");
            entry.settingsRevision = result.settingsRevision;
          }
          if (entry.sequence === sequence) { entry.value = structuredClone(value); entry.error = null; }
          return value;
        } catch (error) { if (error?.code === "CONFLICT") entry.conflict = error; if (entry.sequence === sequence) entry.error = error; throw error; }
        finally { entry.pending--; }
      });
      entry.tail = saved;
      saved.catch(() => {});
      return {value: structuredClone(next), saved};
    }
    async flush(projectId) {
      const entry = this.projects.get(projectId);
      if (!entry) return;
      await entry.tail;
      if (entry.error) throw entry.error;
    }
    value(projectId) { return structuredClone(this.projects.get(projectId)?.value); }
  }
  return {AuthoredSettingsQueue};
});
