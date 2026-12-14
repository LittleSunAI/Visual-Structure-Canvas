"use strict";
const {AtomicJsonStore} = require("../multi-project/atomic-json-store");
const {invariant} = require("../multi-project/errors");
const {fingerprint, serialize, recordData} = require("./contracts");
const {importRequest} = require("./import-request");

// Non-model local copy proof, separate from review/accept/apply. The existing
// coordinator releases the owner only after exact durable whole-result linkage.
class ContentImportResults {
  constructor({adapter, receipts, admission, confirmLocalStopped}) {Object.assign(this, {adapter, receipts, admission, confirmLocalStopped}); this.store = adapter.service.store;}
  readSaved(ref) {return this.adapter.read(ref,{verifyRuntime:false});}
  createResult(ref,saved,{state,items=[]}) {return {schemaVersion:this.schemaVersion||"ContentImportResult.v1",projectId:ref.projectId,taskId:saved.operation.taskId,operationId:ref.ownerId,inputHash:saved.operation.inputHash,state,controlAction:state==="cancelled"?"cancel":null,items,accepted:false,applied:false,semanticReviewed:false};}
  stopped(ref) {
    invariant(this.confirmLocalStopped(ref) === true && !this.admission.snapshot().requests.some(r => r.projectId === ref.projectId && r.resourceParent?.parentOwnerType === ref.ownerType && r.resourceParent?.parentOwnerId === ref.ownerId && !["completed", "error", "stopped", "paused"].includes(r.status)), "CONTENT_NATIVE_STOP_REQUIRED", "Import cannot finish while its native IO or a delegated effect remains unsettled.");
  }
  validate(ref, saved, value) {
    const {operation, input} = saved;
    invariant(operation.type === "import" && !operation.turn && input.request.binding.requiresModel === false && Object.keys(input.roleAssignments || {}).length === 0, "CONTENT_IMPORT_RESULT_CHANGED", "A non-model copy cannot settle a model worker or another operation.");
    invariant(value?.schemaVersion === "ContentImportResult.v1" && value.projectId === ref.projectId && value.taskId === operation.taskId && value.operationId === operation.id && value.inputHash === operation.inputHash && ["completed", "cancelled"].includes(value.state) && value.accepted === false && value.applied === false && value.semanticReviewed === false && value.controlAction === (value.state === "cancelled" ? "cancel" : null), "CONTENT_IMPORT_RESULT_CHANGED", "Import proof lost its exact native input or whole-cycle state.");
    const files = importRequest(input.request.payload).files;
    invariant(Array.isArray(value.items) && value.items.length <= files.length && (value.state !== "completed" || value.items.length === files.length), "CONTENT_IMPORT_RESULT_CHANGED", "Partial copies cannot finish the whole import.");
    invariant(fingerprint(value.items) === fingerprint(operation.importedItems || []), "CONTENT_IMPORT_RESULT_CHANGED", "Whole import must preserve every exact native verified copy link.");
    for (const [index, item] of value.items.entries()) {
      const c = item.capture, a = item.asset;
      invariant(c?.schemaVersion === "ContentMaterialCapture.v1" && /^sha256:[a-f0-9]{64}$/u.test(c.hash || "") && Number.isSafeInteger(c.byteLength) && c.byteLength >= 0 && operation.importCaptureRefs?.[index]?.fileId === `import-capture-${index}` && operation.importCaptureRefs[index].hash === fingerprint(c), "CONTENT_IMPORT_RESULT_CHANGED", "Import result lost its frozen native capture identity.");
      invariant(item.index === index && item.origin === "user" && fingerprint(item.file) === fingerprint(files[index]) && c?.projectId === ref.projectId && c.taskId === operation.taskId && c.operationId === operation.id && c.inputHash === operation.inputHash && a?.schemaVersion === "ContentOwnedMaterial.v1" && a.projectId === c.projectId && a.taskId === c.taskId && a.operationId === c.operationId && a.inputHash === c.inputHash && a.captureHash === fingerprint(c) && a.hash === c.hash && a.byteLength === c.byteLength && a.fileId === `asset-${c.hash?.slice(7)}` && a.formatValidated === false && a.semanticReviewed === false, "CONTENT_IMPORT_RESULT_CHANGED", "Import proof changed an addressed capture or verified copy.");
    }
    if (operation.resultRef) invariant(operation.status === value.state && operation.resultRef.fileId === `cycle-${operation.id}` && operation.resultRef.hash === fingerprint(value) && operation.resultRef.state === value.state, "CONTENT_IMPORT_RESULT_CHANGED", "Operation points to another import result.");
    return value;
  }
  async read(ref) {
    const saved = await this.readSaved(ref), file = await this.store.operationArtifactPath(ref.projectId, ref.ownerId, `cycle-${ref.ownerId}`, {section: "receipts"});
    const value = await new AtomicJsonStore({filePath: file}).read(null);
    invariant(value || !saved.operation.resultRef, "CONTENT_IMPORT_RESULT_CHANGED", "Linked import result is missing; retain its owner.");
    return value ? this.validate(ref, saved, value) : null;
  }
  async publish(ref, {state, lease, items = []}) {
    const saved = await this.readSaved(ref); this.stopped(ref); this.receipts.ownership(ref, saved.binding, lease);
    return this.store.withProject(ref.projectId, async records => {
      const operation = await records.read("operations", ref.ownerId), current = {...saved, operation};
      const file = await this.store.operationArtifactPath(ref.projectId, ref.ownerId, `cycle-${ref.ownerId}`, {section: "receipts"}), json = new AtomicJsonStore({filePath: file}); let value = await json.read(null);
      if (!value) {
        invariant(state === "cancelled" ? operation.controlRequest === "cancel" : state === "completed" && !operation.controlRequest && operation.status === "running", "CONTENT_CONTROL_PENDING", "Pause/cancel cannot be replaced by copy completion.");
        value = this.createResult(ref,current,{state,items});
        this.validate(ref, current, value); invariant(Buffer.byteLength(serialize(value)) <= this.store.maxRecordBytes, "CONTENT_RECORD_TOO_LARGE", "Import proof must remain bounded.");
        this.stopped(ref); this.receipts.ownership(ref, saved.binding, lease); await json.write(value);
      }
      this.validate(ref, current, value); invariant(fingerprint(await json.read(null)) === fingerprint(value), "CONTENT_IMPORT_RESULT_CHANGED", "Read back the exact import result before native linkage.");
      this.stopped(ref); this.receipts.ownership(ref, saved.binding, lease);
      if (!operation.resultRef) await records.save("operations", operation.id, {...recordData(operation), status: value.state, resultRef: {fileId: `cycle-${operation.id}`, hash: fingerprint(value), state: value.state}}, operation.revision);
      return value;
    });
  }
  async observe(ref) {
    try {const value = await this.read(ref); if (!value) return null; this.stopped(ref); const {operation} = await this.adapter.read(ref, {verifyRuntime: false}); const terminal = Boolean(operation.resultRef && operation.status === value.state); return {effectStopped: true, effectActive: false, unknown: false, resumeSafe: !terminal, resumeRequired: !terminal, cycleTerminal: terminal};}
    catch (error) {return {effectStopped: false, effectActive: false, unknown: true, resumeSafe: false, cycleTerminal: false, nativeError: error.code || "CONTENT_IMPORT_RESULT_CHANGED"};}
  }
}
module.exports = {ContentImportResults};
