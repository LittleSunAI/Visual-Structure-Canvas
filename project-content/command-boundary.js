"use strict";

const {AsyncLocalStorage} = require("node:async_hooks");
const {NativeCommandExecutor} = require("../multi-project/native-command-executor");
const {invariant} = require("../multi-project/errors");
const {operationIdFor, fingerprint} = require("./contracts");

// Native command ACK/identity only. Tasks, snapshots and operations stay in
// ContentStore; the existing coordinator owns dispatch and resource lifetime.
class ContentCommandBoundary {
  constructor({adapter}) {
    this.adapter = adapter;
    this.scope = new AsyncLocalStorage();
    const store = adapter.service.store;
    this.receipts = {
      readCommand: async (projectId, commandId) => (await store.read(projectId, "commands", commandId))?.receipt || null,
      updateCommand: (projectId, commandId, update) => store.withProject(projectId, async records => {
        const prior = await records.read("commands", commandId);
        let receipt = await update(prior?.receipt || null);
        if (!prior) {
          const binding = this.scope.getStore();
          invariant(binding?.projectId === projectId && binding.commandId === commandId,
            "TARGET_MISMATCH", "Content command receipt has no trusted binding.");
          // Persist the deterministic native reference BEFORE invoking the
          // idempotent capture/enqueue. Recovery can repair either ACK window;
          // it never repeats a worker or captures an already saved input anew.
          receipt = {...receipt, nativeRef: binding.nativeRef};
        }
        if (!prior || fingerprint(prior.receipt) !== fingerprint(receipt)) {
          await records.save("commands", commandId, {receipt}, prior?.revision || 0);
        }
        return receipt;
      })
    };
    this.executor = new NativeCommandExecutor({receipts: this.receipts, fingerprintRequest: fingerprint, replay: (saved, request) => this.replay(saved, request)});
  }

  executeCommand(request, {nativeRef = null} = {}) {
    const {envelope, runtime, args} = request;
    const taskId = args[0]?.taskId, commandId = envelope.commandId;
    invariant(args[0]?.commandId === commandId && runtime.projectId === envelope.projectId,
      "TARGET_MISMATCH", "Content command differs from its project envelope.");
    const operationId = operationIdFor(envelope.projectId, taskId, commandId);
    invariant(envelope.target?.ownerType === "project-content" && envelope.target?.ownerId === commandId && envelope.target?.taskId === taskId,
      "TARGET_MISMATCH", "Content submission target differs from its immutable command.");
    if (nativeRef) invariant(nativeRef.kind === "content-native-mailbox" && nativeRef.projectId === envelope.projectId && nativeRef.taskId === taskId && nativeRef.messageId === commandId,
      "TARGET_MISMATCH", "Trusted message reference differs from its native command.");
    return this.scope.run({projectId: envelope.projectId, commandId, nativeRef: nativeRef || {taskId, operationId}}, async () => {
      const result = await this.executor.execute(request);
      await this.receipts.updateCommand(envelope.projectId, commandId, value => ({...value, ack: value.ack || result}));
      return result;
    });
  }

  async replay(saved, request) {
    const {nativeRef} = this.scope.getStore();
    invariant(fingerprint(saved.nativeRef) === fingerprint(nativeRef), "TARGET_MISMATCH", "Content ACK refers to another operation.");
    if (saved.ack) return saved.ack;
    // invoke is capture+enqueue only, never execution. Its native CAS/input
    // replay returns the same queued operation, including after a lost ACK.
    const result = await request.invoke();
    await this.receipts.updateCommand(saved.projectId, saved.commandId, value => ({...value, state: "acknowledged"}));
    return result;
  }
}

module.exports = {ContentCommandBoundary};
