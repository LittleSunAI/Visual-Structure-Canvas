"use strict";

const crypto = require("crypto");
const {invariant} = require("./errors");

class SelectedProjectAssembler {
  constructor({runtimes, loaders, idFactory = crypto.randomUUID} = {}) {
    invariant(runtimes?.get && loaders && typeof loaders === "object", "INVALID_ASSEMBLER", "SelectedProjectAssembler requires runtimes and loaders.");
    this.runtimes = runtimes;
    this.loaders = loaders;
    this.idFactory = idFactory;
    this.transitionId = null;
  }

  cancel() { this.transitionId = null; }

  async prepare(projectId) {
    const runtime = this.runtimes.get(projectId);
    const transitionId = this.idFactory();
    this.transitionId = transitionId;
    const names = Object.keys(this.loaders);
    const values = await Promise.all(names.map(async name => {
      const value = await this.loaders[name](runtime);
      if (value?.projectId !== undefined) invariant(String(value.projectId) === runtime.projectId, "TARGET_MISMATCH", `Snapshot slice ${name} belongs to another project.`);
      if (value?.contextEpoch !== undefined) invariant(Number(value.contextEpoch) === runtime.contextEpoch, "STALE_PROJECT_CONTEXT", `Snapshot slice ${name} uses a stale epoch.`);
      return value;
    }));
    invariant(this.transitionId === transitionId, "STALE_PROJECT_CONTEXT", "Selected project transition was superseded.");
    const current = this.runtimes.get(projectId, {epoch: runtime.contextEpoch});
    return Object.freeze({schemaVersion: 1, transitionId, projectId: current.projectId, contextEpoch: current.contextEpoch, snapshotRevision: this.idFactory(), slices: Object.fromEntries(names.map((name, index) => [name, values[index]]))});
  }

  commit(snapshot, store) {
    invariant(snapshot?.transitionId === this.transitionId, "STALE_PROJECT_CONTEXT", "Selected project transition was superseded.");
    this.runtimes.get(snapshot.projectId, {epoch: snapshot.contextEpoch});
    const next = store.commit(snapshot);
    this.transitionId = null;
    return next;
  }
}

class AtomicSelectedProjectStore {
  constructor() { this.state = {transitioning: false, selected: null}; }
  begin() { this.state = {...this.state, transitioning: true}; return this.snapshot(); }
  commit(snapshot) { this.state = {transitioning: false, selected: snapshot}; return this.snapshot(); }
  rollback() { this.state = {...this.state, transitioning: false}; return this.snapshot(); }
  acceptEvent(event) { return Boolean(this.state.selected && event?.projectId === this.state.selected.projectId && event?.contextEpoch === this.state.selected.contextEpoch); }
  snapshot() { return {...this.state}; }
}

module.exports = {SelectedProjectAssembler, AtomicSelectedProjectStore};
