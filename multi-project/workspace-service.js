"use strict";

const crypto = require("crypto");
const {EventEmitter} = require("events");
const {AtomicJsonStore} = require("./atomic-json-store");
const {MultiProjectError, invariant} = require("./errors");

const SURFACES = new Set(["projects", "project", "control-center"]);
const SLOT_STATES = new Set(["opening", "open", "closing"]);

function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
function now(clock) { return new Date(clock()).toISOString(); }
function commandId(value) {
  const id = String(value || "").trim();
  invariant(id.length >= 8 && id.length <= 200, "INVALID_COMMAND", "commandId is required.");
  return id;
}

function emptyWorkspace(clock = Date.now) {
  return {
    schemaVersion: 1,
    revision: 0,
    openProjectIds: [],
    slots: {},
    unavailableEntries: [],
    selectedProjectId: null,
    visibleSurface: {kind: "projects"},
    recentCommands: [],
    updatedAt: now(clock)
  };
}

function normalizeWorkspace(input, clock = Date.now, maxOpen = 5) {
  if (!input) return emptyWorkspace(clock);
  invariant(input.schemaVersion === 1, "UNSUPPORTED_WORKSPACE_SCHEMA", "Workspace schema is not supported.", {schemaVersion: input.schemaVersion});
  const slots = {};
  for (const [projectId, raw] of Object.entries(input.slots || {})) {
    if (!projectId || !SLOT_STATES.has(raw?.state)) continue;
    slots[projectId] = {
      order: Number.isInteger(raw.order) ? raw.order : Number.MAX_SAFE_INTEGER,
      state: raw.state,
      openedAt: String(raw.openedAt || now(clock)),
      ...(raw.closeId ? {closeId: String(raw.closeId)} : {}),
      ...(raw.closeRequestedAt ? {closeRequestedAt: String(raw.closeRequestedAt)} : {}),
      ...(raw.receipts && typeof raw.receipts === "object" ? {receipts: clone(raw.receipts)} : {})
    };
  }
  const ids = [...new Set((input.openProjectIds || []).map(String))]
    .filter(id => slots[id])
    .sort((left, right) => slots[left].order - slots[right].order)
    .slice(0, maxOpen);
  for (const id of Object.keys(slots)) if (!ids.includes(id)) delete slots[id];
  ids.forEach((id, order) => { slots[id].order = order; });
  const selectedProjectId = ids.includes(String(input.selectedProjectId || "")) ? String(input.selectedProjectId) : null;
  let kind = SURFACES.has(input.visibleSurface?.kind) ? input.visibleSurface.kind : "projects";
  if (kind === "project" && !selectedProjectId) kind = "projects";
  const unavailableEntries = [];
  const unavailableIds = new Set();
  for (const item of input.unavailableEntries || []) {
    const projectId = String(item?.projectId || "").trim();
    if (!projectId || unavailableIds.has(projectId) || ids.includes(projectId)) continue;
    unavailableIds.add(projectId);
    unavailableEntries.push({
      projectId,
      ...(Number.isInteger(item.previousOrder) ? {previousOrder: item.previousOrder} : {}),
      reason: String(item.reason || "unavailable"),
      countsTowardOpenLimit: false
    });
  }
  return {
    schemaVersion: 1,
    revision: Math.max(0, Number(input.revision) || 0),
    openProjectIds: ids,
    slots,
    unavailableEntries,
    selectedProjectId,
    visibleSurface: {kind},
    recentCommands: Array.isArray(input.recentCommands) ? input.recentCommands.slice(-256).map(item => ({id: String(item.id), revision: Number(item.revision) || 0})) : [],
    updatedAt: String(input.updatedAt || now(clock))
  };
}

class WorkspaceService extends EventEmitter {
  constructor({filePath, store = null, maxOpen = 5, clock = Date.now, idFactory = crypto.randomUUID} = {}) {
    super();
    invariant(Number.isInteger(maxOpen) && maxOpen > 0, "INVALID_WORKSPACE_CONFIGURATION", "maxOpen must be a positive integer.");
    this.store = store || new AtomicJsonStore({filePath});
    this.maxOpen = maxOpen;
    this.clock = clock;
    this.idFactory = idFactory;
    this.state = null;
    this.serial = Promise.resolve();
  }

  async initialize({legacyProjectId = null} = {}) {
    if (this.state) return this.snapshot();
    let raw = await this.store.read(null);
    if (!raw) {
      raw = emptyWorkspace(this.clock);
      if (legacyProjectId) {
        const id = String(legacyProjectId);
        raw.openProjectIds = [id];
        raw.slots[id] = {order: 0, state: "open", openedAt: now(this.clock)};
        raw.selectedProjectId = id;
        raw.visibleSurface = {kind: "project"};
      }
      await this.store.write(raw);
    }
    this.state = normalizeWorkspace(raw, this.clock, this.maxOpen);
    return this.snapshot();
  }

  snapshot() {
    invariant(this.state, "WORKSPACE_NOT_INITIALIZED", "WorkspaceService is not initialized.");
    return clone(this.state);
  }

  async reserveOpen(projectId, options = {}) {
    return this.#mutate(options, state => {
      const id = String(projectId || "").trim();
      invariant(id, "INVALID_PROJECT", "projectId is required.");
      if (state.slots[id]) return {state, result: {alreadyOpen: true, slot: clone(state.slots[id])}, changed: false};
      invariant(state.openProjectIds.length < this.maxOpen, "SLOT_LIMIT", `No more than ${this.maxOpen} projects can be open.`);
      const order = state.openProjectIds.length;
      state.openProjectIds.push(id);
      state.slots[id] = {order, state: "opening", openedAt: now(this.clock)};
      state.unavailableEntries = state.unavailableEntries.filter(item => item.projectId !== id);
      return {state, result: {alreadyOpen: false, slot: clone(state.slots[id])}, changed: true};
    });
  }

  async commitOpen(projectId, options = {}) {
    return this.#mutate(options, state => {
      const id = String(projectId || "");
      const slot = state.slots[id];
      invariant(slot, "PROJECT_NOT_OPEN", "Project slot is not reserved.", {projectId: id});
      if (slot.state === "open") return {state, result: {slot: clone(slot)}, changed: false};
      invariant(slot.state === "opening", "CLOSING_IN_PROGRESS", "Project cannot be opened while closing.", {projectId: id});
      slot.state = "open";
      return {state, result: {slot: clone(slot)}, changed: true};
    });
  }

  async failOpen(projectId, reason = "unavailable", options = {}) {
    return this.#mutate(options, state => {
      const id = String(projectId || "");
      const slot = state.slots[id];
      if (!slot) return {state, result: {removed: false}, changed: false};
      invariant(slot.state === "opening", "INVALID_SLOT_STATE", "Only an opening slot can fail open.");
      const previousOrder = slot.order;
      this.#removeSlot(state, id);
      state.unavailableEntries = state.unavailableEntries.filter(item => item.projectId !== id);
      state.unavailableEntries.push({projectId: id, previousOrder, reason: String(reason), countsTowardOpenLimit: false});
      return {state, result: {removed: true}, changed: true};
    });
  }

  async selectProject(projectId, options = {}) {
    return this.#mutate(options, state => {
      const id = String(projectId || "");
      invariant(state.slots[id]?.state === "open", "PROJECT_NOT_OPEN", "Only an open project can be selected.", {projectId: id});
      const changed = state.selectedProjectId !== id || state.visibleSurface.kind !== "project";
      state.selectedProjectId = id;
      state.visibleSurface = {kind: "project"};
      return {state, result: {selectedProjectId: id}, changed};
    });
  }

  async showSurface(kind, options = {}) {
    return this.#mutate(options, state => {
      const surface = String(kind || "");
      invariant(SURFACES.has(surface), "INVALID_SURFACE", "Unknown workspace surface.", {kind: surface});
      invariant(surface !== "project" || state.selectedProjectId, "PROJECT_NOT_OPEN", "A project surface requires a selected project.");
      const changed = state.visibleSurface.kind !== surface;
      state.visibleSurface = {kind: surface};
      return {state, result: {visibleSurface: clone(state.visibleSurface)}, changed};
    });
  }

  async beginClose(projectId, options = {}) {
    const closeId = String(options.closeId || this.idFactory());
    return this.#mutate(options, state => {
      const id = String(projectId || "");
      const slot = state.slots[id];
      invariant(slot, "PROJECT_NOT_OPEN", "Project is not open.", {projectId: id});
      if (slot.state === "closing") {
        invariant(slot.closeId === closeId || !options.closeId, "CLOSING_IN_PROGRESS", "A different close transaction is in progress.", {projectId: id, closeId: slot.closeId});
        return {state, result: {closeId: slot.closeId, slot: clone(slot)}, changed: false};
      }
      invariant(slot.state === "open", "INVALID_SLOT_STATE", "Only an open slot can close.");
      slot.state = "closing";
      slot.closeId = closeId;
      slot.closeRequestedAt = now(this.clock);
      slot.receipts = {};
      return {state, result: {closeId, slot: clone(slot)}, changed: true};
    });
  }

  async recordCloseReceipt(projectId, closeId, adapterId, receipt, options = {}) {
    return this.#mutate(options, state => {
      const slot = state.slots[String(projectId || "")];
      invariant(slot?.state === "closing", "CLOSING_NOT_FOUND", "Project close transaction is not active.");
      invariant(slot.closeId === String(closeId), "STALE_CLOSE", "closeId does not match the active transaction.");
      const status = String(receipt?.status || "");
      invariant(["checkpointed", "blocked", "unconfirmed"].includes(status), "INVALID_CLOSE_RECEIPT", "Invalid close receipt status.");
      slot.receipts ||= {};
      slot.receipts[String(adapterId)] = {...clone(receipt), status, recordedAt: now(this.clock)};
      return {state, result: {receipt: clone(slot.receipts[String(adapterId)])}, changed: true};
    });
  }

  async cancelClose(projectId, closeId, options = {}) {
    return this.#mutate(options, state => {
      const slot = state.slots[String(projectId || "")];
      invariant(slot?.state === "closing", "CLOSING_NOT_FOUND", "Project close transaction is not active.");
      invariant(slot.closeId === String(closeId), "STALE_CLOSE", "closeId does not match the active transaction.");
      slot.state = "open";
      delete slot.closeId;
      delete slot.closeRequestedAt;
      delete slot.receipts;
      return {state, result: {canceled: true, slot: clone(slot)}, changed: true};
    });
  }

  async commitClose(projectId, closeId, requiredAdapters = [], options = {}) {
    return this.#mutate(options, state => {
      const id = String(projectId || "");
      const slot = state.slots[id];
      invariant(slot?.state === "closing", "CLOSING_NOT_FOUND", "Project close transaction is not active.");
      invariant(slot.closeId === String(closeId), "STALE_CLOSE", "closeId does not match the active transaction.");
      const missing = requiredAdapters.filter(adapter => slot.receipts?.[adapter]?.status !== "checkpointed");
      invariant(missing.length === 0, "CLOSE_RECEIPTS_INCOMPLETE", "Project close receipts are incomplete.", {missing});
      const order = slot.order;
      const selectionStillOwned = state.selectedProjectId === id;
      this.#removeSlot(state, id);
      let nextProjectId = state.selectedProjectId;
      if (selectionStillOwned) {
        const ordered = state.openProjectIds.map(candidate => state.slots[candidate]).map((candidate, index) => ({id: state.openProjectIds[index], order: candidate.order, state: candidate.state}));
        const right = ordered.filter(candidate => candidate.state === "open" && candidate.order >= order).sort((a, b) => a.order - b.order)[0];
        const left = ordered.filter(candidate => candidate.state === "open" && candidate.order < order).sort((a, b) => b.order - a.order)[0];
        nextProjectId = right?.id || left?.id || null;
        state.selectedProjectId = nextProjectId;
        if (state.visibleSurface.kind === "project" && !nextProjectId) state.visibleSurface = {kind: "projects"};
      }
      return {state, result: {closed: true, selectedProjectId: nextProjectId, visibleSurface: clone(state.visibleSurface)}, changed: true};
    });
  }

  async removeUnavailable(projectId, options = {}) {
    return this.#mutate(options, state => {
      const id = String(projectId || "");
      const before = state.unavailableEntries.length;
      state.unavailableEntries = state.unavailableEntries.filter(item => item.projectId !== id);
      return {state, result: {removed: before !== state.unavailableEntries.length}, changed: before !== state.unavailableEntries.length};
    });
  }

  async markUnavailable(projectId, reason = "unavailable", options = {}) {
    return this.#mutate(options, state => {
      const id = String(projectId || "");
      const slot = state.slots[id];
      if (!slot) return {state, result: {removed: false}, changed: false};
      const previousOrder = slot.order;
      const wasSelected = state.selectedProjectId === id;
      this.#removeSlot(state, id);
      state.unavailableEntries = state.unavailableEntries.filter(item => item.projectId !== id);
      state.unavailableEntries.push({projectId: id, previousOrder, reason: String(reason), countsTowardOpenLimit: false});
      if (wasSelected) {
        const right = state.openProjectIds.find(candidate => state.slots[candidate].state === "open" && state.slots[candidate].order >= previousOrder);
        const left = [...state.openProjectIds].reverse().find(candidate => state.slots[candidate].state === "open" && state.slots[candidate].order < previousOrder);
        state.selectedProjectId = right || left || null;
        if (state.visibleSurface.kind === "project" && !state.selectedProjectId) state.visibleSurface = {kind: "projects"};
      }
      return {state, result: {removed: true}, changed: true};
    });
  }

  #removeSlot(state, projectId) {
    delete state.slots[projectId];
    state.openProjectIds = state.openProjectIds.filter(id => id !== projectId);
    state.openProjectIds.sort((left, right) => state.slots[left].order - state.slots[right].order);
    state.openProjectIds.forEach((id, order) => { state.slots[id].order = order; });
  }

  #mutate(options, operation) {
    const task = this.serial.catch(() => {}).then(async () => {
      invariant(this.state, "WORKSPACE_NOT_INITIALIZED", "WorkspaceService is not initialized.");
      const id = commandId(options.commandId);
      const applied = this.state.recentCommands.find(item => item.id === id);
      if (applied) return {workspace: this.snapshot(), idempotent: true, revision: applied.revision};
      if (options.expectedRevision !== undefined && options.expectedRevision !== null) {
        invariant(Number(options.expectedRevision) === this.state.revision, "STALE_REVISION", "Workspace revision changed.", {expected: Number(options.expectedRevision), actual: this.state.revision});
      }
      const draft = clone(this.state);
      const {state = draft, result = {}, changed = true} = operation(draft);
      if (!changed) {
        state.recentCommands = [...(state.recentCommands || []), {id, revision: state.revision}].slice(-256);
        state.updatedAt = now(this.clock);
        this.state = normalizeWorkspace(state, this.clock, this.maxOpen);
        await this.store.write(this.state);
        return {workspace: this.snapshot(), ...result, idempotent: false};
      }
      state.revision = this.state.revision + 1;
      state.updatedAt = now(this.clock);
      state.recentCommands = [...(state.recentCommands || []), {id, revision: state.revision}].slice(-256);
      this.state = normalizeWorkspace(state, this.clock, this.maxOpen);
      await this.store.write(this.state);
      const snapshot = this.snapshot();
      this.emit("changed", snapshot);
      return {workspace: snapshot, ...result, idempotent: false};
    });
    this.serial = task;
    return task;
  }
}

module.exports = {WorkspaceService, emptyWorkspace, normalizeWorkspace, SURFACES};
