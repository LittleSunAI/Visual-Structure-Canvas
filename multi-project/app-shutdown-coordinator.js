"use strict";

const {randomUUID} = require("node:crypto");
const {performance} = require("node:perf_hooks");
const {AtomicJsonStore} = require("./atomic-json-store");

const STATUSES = new Set(["pending", "ready", "interrupted"]);
const TIMEOUT = Symbol("shutdown deadline");

async function before(promise, deadline, clock) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise(resolve => { timer = setTimeout(() => resolve(TIMEOUT), Math.max(0, deadline - clock())); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

class AppShutdownCoordinator {
  constructor({filePath, store = new AtomicJsonStore({filePath}), fence, capture, save, cancelSave,
    dispose, exit, publish, describe, resume, check, changed = () => {}, record = () => {},
    timeoutMs = 8000, finalReserveMs = 1500, emergencyMs = 350, clock = () => performance.now()} = {}) {
    Object.assign(this, {store, fence, capture, save, cancelSave, dispose, exit, publish, describe,
      resume, check, changed, record, timeoutMs, finalReserveMs, emergencyMs, clock});
    this.items = new Map();
    this.resumingItems = new Map();
    this.checkingItems = new Map();
    this.writes = Promise.resolve();
    this.phase = "idle";
    this.cycle = null;
  }

  async restore() {
    const saved = await this.store.read(null);
    if (saved?.schemaVersion === 2 && typeof saved.shutdownId === "string" && Array.isArray(saved.items)) {
      this.shutdownId = saved.shutdownId;
      for (const item of saved.items) {
        if (!STATUSES.has(item?.status)) continue;
        if (typeof item.jobId === "string") this.items.set("job:" + item.jobId, {jobId: item.jobId, status: item.status});
        else if (typeof item.requestId === "string") this.items.set("request:" + item.requestId, {requestId: item.requestId, status: item.status});
        else if (typeof item.codeMapId === "string" && typeof item.projectId === "string") {
          this.items.set("code-map:" + item.codeMapId, {codeMapId: item.codeMapId, projectId: item.projectId, status: item.status});
        } else if (typeof item.outboxKey === "string" && typeof item.projectId === "string") {
          this.items.set("outbox:" + item.outboxKey, {outboxKey: item.outboxKey, projectId: item.projectId, status: item.status});
        }
      }
    }
  }

  holdsJob(jobId) { return this.items.has("job:" + jobId); }
  holdsRequest(requestId) { return this.items.get("request:" + requestId)?.status === "pending"; }
  holdsCodeMap(id) { return this.items.get("code-map:" + id)?.status === "pending"; }
  holdsOutbox(key) { return this.items.has("outbox:" + key); }
  restoreJobCheckpoint(jobId) {
    if (this.items.get("job:" + jobId)?.status === "interrupted") return;
    this.items.set("job:" + jobId, {jobId, status: "ready"});
  }

  overview() {
    return [...this.items].flatMap(([id, item]) => {
      const detail = this.describe?.(item);
      return detail === null ? [] : [{id, status: item.status, ...detail}];
    });
  }

  snapshot() {
    return {phase: this.phase, message: this.message || "", canForce: this.canForce === true, ...(this.messageKey ? {messageKey: this.messageKey} : {})};
  }

  requestClose() {
    if (this.phase === "error") return this.retry();
    if (this.cycle) return this.cycle.attempt;
    const cycle = this.#start();
    cycle.attempt = this.#normal(cycle);
    return cycle.attempt;
  }

  retry() {
    if (this.phase !== "error") return this.cycle?.attempt;
    this.cycle.attempt = this.#normal(this.cycle);
    return this.cycle.attempt;
  }

  force() {
    const cycle = this.cycle || this.#start();
    if (cycle.finished || cycle.emergency) return cycle.attempt;
    cycle.emergency = true;
    this.cancelSave?.();
    this.#publish("quitting");
    const deadline = this.clock() + this.emergencyMs;
    cycle.attempt = (async () => {
      const disposal=Promise.resolve().then(()=>this.dispose?.()).catch(error=>this.#report("dispose",error));
      await before(Promise.all([cycle.work,disposal,this.#persist().catch(error => this.#report("marker", error))]), deadline, this.clock);
      cycle.controller.abort();
      this.#finish(cycle, true);
    })();
    return cycle.attempt;
  }

  continueReady() {
    if (this.cycle) return Promise.resolve(this.overview());
    if (this.continuation) return this.continuation;
    this.continuation = this.#continueReady().finally(() => { this.continuation = null; });
    return this.continuation;
  }

  async recheck(id) {
    const item = this.items.get(id);
    let check = this.checkingItems.get(id);
    if (this.cycle || (!check && item?.status !== "pending")) return this.overview();
    if (!check) {
      check = Promise.resolve().then(async () => {
        const outcome = await this.check?.(item);
        if (this.cycle || this.items.get(id) !== item || outcome === item.status || outcome === undefined) return;
        this.#setOutcome(id, item, outcome);
        try { await this.#persist(); }
        catch (error) { if (!this.cycle) this.items.set(id, item); throw error; }
        this.changed();
      }).catch(error => this.#report("check", error)).finally(() => this.checkingItems.delete(id));
      this.checkingItems.set(id, check);
    }
    await before(check, this.clock() + 1800, this.clock);
    return this.overview();
  }

  async continueJob(jobId) {
    const id = "job:" + jobId;
    if (this.items.get(id)?.status === "pending" || this.checkingItems.has(id)) await this.recheck(id);
    return this.#continueItem(id);
  }

  #continueItem(id) {
    const previous = this.resumingItems.get(id);
    if (previous) return previous;
    const item = this.items.get(id);
    if (this.cycle || this.checkingItems.has(id) || item?.status !== "ready") return Promise.resolve(false);
    const attempt = Promise.resolve().then(async () => {
      if (this.cycle || this.items.get(id) !== item) return false;
      const accepted = await this.resume?.(item);
      if (!accepted || this.cycle || this.items.get(id) !== item) return false;
      this.items.delete(id);
      try { await this.#persist(); }
      catch (error) { this.items.set(id, item); throw error; }
      if (typeof accepted === "function") accepted();
      this.changed();
      return true;
    }).catch(error => {
      this.#report("resume", error);
      return false;
    }).finally(() => this.resumingItems.delete(id));
    this.resumingItems.set(id, attempt);
    return attempt;
  }

  async #continueReady() {
    for (const id of [...this.items.keys()]) {
      if (this.cycle) break;
      await this.#continueItem(id);
    }
    return this.overview();
  }

  #start() {
    const cycle = {started: this.clock(), controller: new AbortController()};
    this.cycle = cycle;
    this.shutdownId = randomUUID();
    this.fence?.();
    this.#publish("saving");
    let targets = [];
    try { targets = this.capture?.() || []; }
    catch (error) { cycle.captureError = error; this.#report("capture", error); }
    for (const target of targets) {
      this.items.set(target.id, {...target.reference, status: "pending"});
    }
    cycle.initial = targets.length || this.items.size
      ? this.#persist().then(() => true, error => { this.#report("marker", error); return false; })
      : Promise.resolve(true);
    cycle.work = Promise.allSettled(targets.map(async target => {
      const item = this.items.get(target.id);
      if (item.status !== "pending") return;
      try {
        const outcome = await target.stop(cycle.controller.signal);
        if (!cycle.controller.signal.aborted) this.#setOutcome(target.id, item, outcome);
      } catch (error) { this.#report("stop", error); }
    }));
    return cycle;
  }

  async #normal(cycle) {
    const deadline = this.clock() + this.timeoutMs;
    const stopDeadline = deadline - Math.min(this.finalReserveMs, this.timeoutMs / 2);
    this.canForce = false;
    this.#publish("saving");
    const hint = setTimeout(() => {
      if (!cycle.emergency && !cycle.finished && this.phase === "saving") {
        this.canForce = true;
        this.#publish("saving");
      }
    }, Math.min(700, this.timeoutMs / 2));
    try {
      const saving = Promise.resolve().then(() => this.save?.()).catch(error => ({saved: false, message: error.message}));
      const stopped = before(cycle.work, stopDeadline, this.clock).finally(() => cycle.controller.abort());
      const [saved] = await Promise.all([before(saving, stopDeadline, this.clock), stopped]);
      if (cycle.emergency || cycle.finished) return this.snapshot();
      if (saved?.saved !== true) {
        this.cancelSave?.();
        return saved?.message
          ? this.#publish("error", saved.message, saved.messageKey)
          : this.#publish("error", "Не удалось подтвердить сохранение изменений.", "saveUnconfirmed");
      }
      const marker = await before(this.#persist().then(() => true, error => {
        this.#report("marker", error); return false;
      }), deadline - Math.min(250, this.finalReserveMs / 2), this.clock);
      if (cycle.emergency || cycle.finished) return this.snapshot();
      if ((marker !== true || cycle.captureError) && await before(cycle.initial, deadline, this.clock) !== true) {
        return this.#publish("error", "Не удалось сохранить состояние остановленных задач.", "checkpointWriteFailed");
      }
      if (cycle.captureError) return this.#publish("error", "Не удалось получить состояние выполняемых задач.", "captureFailed");
      this.#publish("quitting");
      const dispose = Promise.resolve().then(() => this.dispose?.()).catch(error => this.#report("dispose", error));
      await before(dispose, deadline, this.clock);
      if (!cycle.emergency) this.#finish(cycle, false);
      return this.snapshot();
    } finally { clearTimeout(hint); }
  }

  #setOutcome(id, item, outcome) {
    if (outcome === "done") this.items.delete(id);
    else if (STATUSES.has(outcome)) item.status = outcome;
  }

  #persist() {
    const value = {schemaVersion: 2, shutdownId: this.shutdownId, items: [...this.items.values()].map(item => ({...item}))};
    const writing = this.writes.then(() => this.store.write(value));
    this.writes = writing.catch(() => {});
    return writing;
  }

  #publish(phase, message = "", messageKey = null) {
    this.phase = phase;
    this.message = message;
    this.messageKey = messageKey;
    const state = this.snapshot();
    this.publish?.(state);
    return state;
  }

  #finish(cycle, emergency) {
    if (cycle.finished) return;
    cycle.finished = true;
    this.record({action: "app-close-exit", elapsedMs: Math.round(this.clock() - cycle.started), emergency});
    this.exit?.({emergency});
  }

  #report(stage, error) {
    this.record({action: "app-close-failed", stage, message: String(error?.message || error)});
  }
}

module.exports = {AppShutdownCoordinator};
