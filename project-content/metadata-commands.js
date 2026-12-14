"use strict";

const {invariant} = require("../multi-project/errors");
const {safeId, revision, fingerprint, recordData, ids} = require("./contracts");

class ContentMetadataCommands {
  constructor({service, validateInstruction = null}) {
    this.service = service; this.store = service.store; this.validateInstruction = validateInstruction;
    this.inFlight = new Map(); this.settledFailures = new Map();
  }

  async save(projectId, request,options={}) {
    const key = `${safeId(projectId)}:${safeId(request.commandId)}`, hash = fingerprint(options.assistantCreation?{request,assistantCreation:options.assistantCreation}:request), existing = this.inFlight.get(key);
    if (existing) {invariant(existing.hash === hash,"CONTENT_COMMAND_REUSED","Metadata command is already executing another request."); return existing.promise;}
    this.settledFailures.delete(key);
    const entry = {hash, promise:null};
    entry.promise = this.saveOnce(projectId,request,options).catch(error => {
      this.settledFailures.set(key,hash);
      if (this.settledFailures.size > 256) this.settledFailures.delete(this.settledFailures.keys().next().value);
      throw error;
    }).finally(() => {if (this.inFlight.get(key) === entry) this.inFlight.delete(key);});
    this.inFlight.set(key,entry); return entry.promise;
  }

  settledWithoutCapture(projectId,request) {
    const key = `${safeId(projectId)}:${safeId(request.commandId)}`;
    return !this.inFlight.has(key) && this.settledFailures.get(key) === fingerprint(request);
  }

  async saveOnce(projectId, request,options={}) {
    options.assertCurrent?.();
    const taskId = safeId(request.taskId), commandId = safeId(request.commandId, "commandId");
    if (request.type === "instruction" && this.validateInstruction && !await this.store.read(projectId, "commands", commandId)) {
      // Validate before first capture only. Exact receipt replay retains the
      // original source version even if the source subsequently changes.
      await this.validateInstruction(projectId, request);
    }
    if (request.type === "create-task") await this.store.initialize(projectId, {create: true,...options});
    const requestHash = fingerprint(options.assistantCreation?{request,assistantCreation:options.assistantCreation}:request);
    let recordKind, id, expectedRevision, desired;
    const receipt = await this.store.withProject(projectId, async records => {
      const previous = await records.read("commands", commandId);
      if (previous) {
        invariant(previous.receipt.kind === "metadata" && previous.receipt.requestHash === requestHash && previous.receipt.taskId === taskId,
          "CONTENT_COMMAND_REUSED", "Metadata command ID belongs to another request.");
        return previous.receipt;
      }
      recordKind = request.type === "instruction" ? "instructions" : request.type === "layout" ? "layouts" : "tasks";
      id = safeId(request.type === "instruction" ? request.instructionId : taskId);
      expectedRevision = request.type === "create-task" ? 0 : revision(request.expectedRevision);
      const current = await records.read(recordKind, id);
      invariant((current?.revision || 0) === expectedRevision, "CONTENT_STALE_REVISION", "Metadata changed before command capture.");
      const old = current ? recordData(current) : {};
      if (request.type === "create-task") desired = {title: request.title ?? "", settings: request.settings ?? {analysisTypes: []}, requirements: request.requirements ?? {}, selectedMaterialIds: [], instructionIds: [], groups: [], currentOperationRef: null,...(options.assistantCreation?{assistantCreation:options.assistantCreation}:{})};
      else if (request.type === "task") {
        desired = {...old, ...request.patch};
        for (const name of ["selectedMaterialIds", "instructionIds"]) if (Object.hasOwn(request.patch || {}, name)) desired[name] = ids(request.patch[name], name);
        if(Object.hasOwn(request.patch||{},'importAssignments'))await require('./import-assignments').captureImportAssignments({records,store:this.store,projectId,task:{...current,...desired}});
      }
      else if (request.type === "instruction") desired = {...old, taskId, mode: request.mode ?? "instruction", text: request.text, scope: request.scope};
      else if (request.type === "layout") desired = {...old, taskId, layout: request.layout};
      else throw Object.assign(Error("Unknown metadata command."), {code: "CONTENT_UNKNOWN_COMMAND"});
      const value = {kind: "metadata", state: "prepared", taskId, requestHash, recordKind, id, resultRevision: expectedRevision + 1, resultHash: fingerprint(desired)};
      await records.save("commands", commandId, {receipt: value}, 0);
      return value;
    },options);
    const ack = {commandId, taskId, recordRef: {kind: receipt.recordKind, id: receipt.id}, revision: receipt.resultRevision};
    if (receipt.state === "acknowledged") return ack;
    let result = await this.store.read(projectId, receipt.recordKind, receipt.id);
    const committed = result?.revision === receipt.resultRevision && fingerprint(recordData(result)) === receipt.resultHash;
    // Instruction save additionally repairs the task link after a lost ACK.
    if (!committed || request.type === "instruction") {
      if (request.type === "create-task") result = await this.service.createTask(projectId, request,options);
      else if (request.type === "task") result = await this.service.saveTask(projectId, taskId, request,options);
      else if (request.type === "instruction") result = await this.service.saveInstruction(projectId, taskId, request,options);
      else if (request.type === "layout") result = await this.service.saveLayout(projectId, taskId, request,options);
    }
    invariant(result?.revision === receipt.resultRevision && fingerprint(recordData(result)) === receipt.resultHash,
      "CONTENT_METADATA_UNCONFIRMED", "Metadata effect differs from its captured command.");
    await this.store.withProject(projectId, async records => {
      const current = await records.read("commands", commandId);
      invariant(current?.receipt.requestHash === requestHash, "CONTENT_COMMAND_REUSED", "Metadata receipt changed during save.");
      if (current.receipt.state !== "acknowledged") await records.save("commands", commandId, {receipt: {...current.receipt, state: "acknowledged"}}, current.revision);
    },options);
    return ack;
  }
}

module.exports = {ContentMetadataCommands};
