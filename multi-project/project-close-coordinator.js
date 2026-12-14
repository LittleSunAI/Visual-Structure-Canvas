"use strict";

const crypto = require("crypto");
const {invariant} = require("./errors");

function timeout(promise, timeoutMs, fallback) {
  let timer;
  return Promise.race([Promise.resolve(promise), new Promise(resolve => { timer = setTimeout(() => resolve(fallback), timeoutMs); })]).finally(() => clearTimeout(timer));
}

class ProjectCloseCoordinator {
  constructor({workspace, runtimes, admission, resources, adapters = {}, prepareQueueClose = null, releaseQueueClose = null, timeoutMs = 15000, idFactory = crypto.randomUUID} = {}) {
    this.workspace = workspace; this.runtimes = runtimes; this.admission = admission; this.resources = resources;
    this.adapters = new Map(Object.entries(adapters)); this.prepareQueueClose = prepareQueueClose; this.releaseQueueClose = releaseQueueClose; this.timeoutMs = timeoutMs; this.idFactory = idFactory;
  }

  register(id, adapter) { invariant(adapter?.prepareProjectClose, "INVALID_CLOSE_ADAPTER", "Close adapter requires prepareProjectClose()."); this.adapters.set(String(id), adapter); }

  async close(projectId, {commandId = this.idFactory(), expectedRevision = null, closeId = null} = {}) {
    // A retry must continue the durable transaction instead of inventing a
    // second closeId for a slot that is already closing.
    closeId ||= this.workspace.snapshot().slots[String(projectId)]?.closeId || this.idFactory();
    const begun = await this.workspace.beginClose(projectId, {commandId, expectedRevision, closeId});
    await this.admission.fenceProject(projectId);
    this.runtimes.markLifecycle(projectId, "quiescing");
    const receipts = {};
    if (this.prepareQueueClose) {
      try { receipts["tool-queue"] = await timeout(this.prepareQueueClose(projectId, closeId), this.timeoutMs, {status: "unconfirmed", reason: "timeout"}); }
      catch (error) { receipts["tool-queue"] = {status: "unconfirmed", reason: error?.message || String(error)}; }
      if (!["checkpointed", "blocked", "unconfirmed"].includes(receipts["tool-queue"]?.status)) receipts["tool-queue"] = {status: "unconfirmed", reason: "invalid-receipt"};
    }
    await Promise.all([...this.adapters.entries()].map(async ([adapterId, adapter]) => {
      let receipt;
      try {
        receipt = await timeout(adapter.prepareProjectClose(projectId, closeId), this.timeoutMs, {status: "unconfirmed", reason: "timeout"});
      } catch (error) { receipt = {status: "unconfirmed", reason: error?.message || String(error)}; }
      if (!["checkpointed", "blocked", "unconfirmed"].includes(receipt?.status)) receipt = {status: "unconfirmed", reason: "invalid-receipt"};
      receipts[adapterId] = receipt;
    }));
    for (const [adapterId, receipt] of Object.entries(receipts)) {
      await this.workspace.recordCloseReceipt(projectId, closeId, adapterId, receipt, {commandId: `${closeId}:${adapterId}`, expectedRevision: this.workspace.snapshot().revision});
    }
    const incomplete = Object.entries(receipts).filter(([, receipt]) => receipt.status !== "checkpointed");
    if (incomplete.length) return {closed: false, closeId, receipts, blockers: incomplete.map(([adapterId, receipt]) => ({adapterId, ...receipt}))};
    // Interrupting an admission lease does not mean its IPC handler has
    // returned. Wait for the runtime owner to leave before committing.
    const blockers = await this.waitForDrain(projectId);
    if (blockers.length) return {closed: false, closeId, receipts, blockers};
    const required = [...this.adapters.keys(), ...(this.prepareQueueClose ? ["tool-queue"] : [])];
    const committed = await this.workspace.commitClose(projectId, closeId, required, {commandId: `${closeId}:commit`, expectedRevision: this.workspace.snapshot().revision});
    await this.runtimes.close(projectId);
    await this.admission.reopenProject(projectId);
    return {closed: true, closeId, receipts, workspace: committed.workspace};
  }

  blockers(projectId) {
    const admissions = this.admission.projectActivity(projectId);
    const leases = this.resources.activeForProject(projectId);
    const executions = [...this.runtimes.get(projectId, {allowClosing: true}).activeExecutions.keys()];
    return [
      ...(admissions.length ? [{adapterId: "admission", reason: `${admissions.length} active admissions`}] : []),
      ...(leases.length ? [{adapterId: "resources", reason: `${leases.length} active resource leases`}] : []),
      ...(executions.length ? [{adapterId: "runtime", reason: `${executions.length} active executions`, owners: executions}] : [])
    ];
  }

  async waitForDrain(projectId) {
    const deadline = Date.now() + this.timeoutMs;
    let blockers = this.blockers(projectId);
    while (blockers.length && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
      blockers = this.blockers(projectId);
    }
    return blockers;
  }

  async recoverPending() {
    const recovered = [];
    for (const projectId of this.workspace.snapshot().openProjectIds) {
      const slot = this.workspace.snapshot().slots[projectId];
      if (slot?.state !== "closing") continue;
      const required = [...this.adapters.keys(), ...(this.prepareQueueClose ? ["tool-queue"] : [])];
      if (required.some(id => slot.receipts?.[id]?.status !== "checkpointed")) continue;
      if (this.blockers(projectId).length) continue;
      await this.workspace.commitClose(projectId, slot.closeId, required, {commandId: `${slot.closeId}:commit`, expectedRevision: this.workspace.snapshot().revision});
      await this.runtimes.close(projectId);
      await this.admission.reopenProject(projectId);
      recovered.push(projectId);
    }
    return recovered;
  }

  async cancel(projectId, closeId, {commandId = this.idFactory()} = {}) {
    const result = await this.workspace.cancelClose(projectId, closeId, {commandId, expectedRevision: this.workspace.snapshot().revision});
    this.runtimes.markLifecycle(projectId, "open");
    await this.admission.reopenProject(projectId);
    await this.releaseQueueClose?.(projectId, closeId);
    return result;
  }
}

module.exports = {ProjectCloseCoordinator, timeout};
