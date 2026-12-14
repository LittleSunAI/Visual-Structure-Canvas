"use strict";

const {EventEmitter} = require("events");
const {invariant, MultiProjectError} = require("./errors");

class ProjectRuntimeRegistry extends EventEmitter {
  constructor({catalog, serviceFactory = async () => ({}), dispose = async context => {
    await Promise.allSettled(Object.values(context.services || {}).map(service => service?.dispose?.()));
  }} = {}) {
    super();
    invariant(catalog?.resolve, "INVALID_RUNTIME_REGISTRY", "ProjectRuntimeRegistry requires a catalog resolver.");
    this.catalog = catalog;
    this.serviceFactory = serviceFactory;
    this.disposeContext = dispose;
    this.contexts = new Map();
    this.roots = new Map();
    this.epochs = new Map();
    this.opening = new Map();
  }

  async open(projectId) {
    const id = String(projectId);
    const existing = this.contexts.get(id);
    if (existing && ["open", "quiescing", "paused", "recovery-required"].includes(existing.lifecycle)) return this.snapshot(id);
    if (this.opening.has(id)) return this.opening.get(id);
    const operation = this.#open(id).finally(() => this.opening.delete(id));
    this.opening.set(id, operation);
    return operation;
  }

  async #open(projectId) {
    const resolved = await this.catalog.resolve(projectId);
    const owner = this.roots.get(resolved.canonicalRoot);
    invariant(!owner || owner === projectId, "TARGET_MISMATCH", "Canonical project root already has a live runtime.", {projectId, owner});
    const contextEpoch = (this.epochs.get(projectId) || 0) + 1;
    const context = {
      projectId,
      projectUuid: resolved.projectUuid,
      sourceRoot: resolved.sourceRoot,
      workingRoot: resolved.workingRoot,
      canvasStoreRoot: resolved.canvasStoreRoot,
      canonicalRoot: resolved.canonicalRoot,
      lifecycle: "opening",
      contextEpoch,
      services: {},
      activeExecutions: new Map()
    };
    this.roots.set(resolved.canonicalRoot, projectId);
    try {
      context.services = await this.serviceFactory({...context});
      context.lifecycle = "open";
      this.contexts.set(projectId, context);
      this.epochs.set(projectId, contextEpoch);
      const snapshot = this.snapshot(projectId);
      this.emit("opened", snapshot);
      return snapshot;
    } catch (error) {
      this.roots.delete(resolved.canonicalRoot);
      throw error;
    }
  }

  get(projectId, {allowClosing = false, epoch = null} = {}) {
    const context = this.contexts.get(String(projectId));
    if (!context) throw new MultiProjectError("PROJECT_NOT_OPEN", "Project runtime is not open.", {projectId});
    if (!allowClosing && context.lifecycle !== "open") throw new MultiProjectError("CLOSING_IN_PROGRESS", "Project runtime does not accept new work.", {projectId, lifecycle: context.lifecycle});
    if (epoch !== null && Number(epoch) !== context.contextEpoch) throw new MultiProjectError("STALE_PROJECT_CONTEXT", "Project context epoch changed.", {projectId, expected: Number(epoch), actual: context.contextEpoch});
    return context;
  }

  markLifecycle(projectId, lifecycle) {
    invariant(["open", "quiescing", "paused", "recovery-required"].includes(lifecycle), "INVALID_RUNTIME_LIFECYCLE", "Invalid runtime lifecycle.");
    const context = this.get(projectId, {allowClosing: true});
    context.lifecycle = lifecycle;
    this.emit("changed", this.snapshot(projectId));
    return this.snapshot(projectId);
  }

  bindExecution(projectId, owner) {
    const context = this.get(projectId);
    const ownerId = String(owner?.ownerId || "");
    invariant(ownerId, "TARGET_MISMATCH", "Execution ownerId is required.");
    context.activeExecutions.set(ownerId, Object.freeze({...owner, projectId: context.projectId, contextEpoch: context.contextEpoch}));
    return context.activeExecutions.get(ownerId);
  }

  releaseExecution(projectId, ownerId) {
    return this.get(projectId, {allowClosing: true}).activeExecutions.delete(String(ownerId));
  }

  list({includeClosing = false} = {}) {
    return [...this.contexts.values()]
      .filter(context => includeClosing || context.lifecycle === "open")
      .map(context => this.snapshot(context.projectId));
  }

  async close(projectId) {
    const id = String(projectId);
    const context = this.get(id, {allowClosing: true});
    invariant(context.activeExecutions.size === 0, "CLOSE_BLOCKED", "Runtime still has active executions.", {owners: [...context.activeExecutions.keys()]});
    await this.disposeContext(context);
    this.contexts.delete(id);
    this.roots.delete(context.canonicalRoot);
    this.emit("closed", {projectId: id, contextEpoch: context.contextEpoch});
    return {closed: true, projectId: id, contextEpoch: context.contextEpoch};
  }

  snapshot(projectId = null) {
    const serialize = context => ({
      projectId: context.projectId,
      projectUuid: context.projectUuid,
      sourceRoot: context.sourceRoot,
      workingRoot: context.workingRoot,
      canvasStoreRoot: context.canvasStoreRoot,
      lifecycle: context.lifecycle,
      contextEpoch: context.contextEpoch,
      activeExecutions: [...context.activeExecutions.values()].map(value => ({...value}))
    });
    if (projectId !== null) return serialize(this.get(projectId, {allowClosing: true}));
    return [...this.contexts.values()].map(serialize);
  }
}

module.exports = {ProjectRuntimeRegistry};
