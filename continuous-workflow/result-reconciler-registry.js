const fs = require("fs/promises");
const crypto = require("crypto");

class ResultReconcilerRegistry {
  constructor() { this.reconcilers = new Map(); this.registerBuiltins(); }
  register(kind, reconciler) { if (!kind || typeof reconciler !== "function") throw new Error("Result reconciler requires kind/function."); this.reconcilers.set(kind, reconciler); return this; }
  registerBuiltins() {
    this.register("file", async expected => {
      const assertions = Array.isArray(expected?.assertions) ? expected.assertions : [];
      if (!expected?.path || !assertions.length) return {outcome: "uncertain", evidence: [], reason: "file assertions are incomplete"};
      try {
        const body = await fs.readFile(expected.path);
        const evidence = [{kind: "read", ref: expected.path, size: body.length}];
        const failures = [];
        for (const assertion of assertions) {
          if (assertion.type === "contains" && !body.toString("utf8").includes(String(assertion.value))) failures.push(assertion);
          else if (assertion.type === "min-size" && body.length < Number(assertion.value || 0)) failures.push(assertion);
          else if (assertion.type === "sha256" && crypto.createHash("sha256").update(body).digest("hex") !== assertion.value) failures.push(assertion);
          else if (!["contains", "min-size", "sha256"].includes(assertion.type)) return {outcome: "uncertain", evidence, reason: `unknown assertion ${assertion.type}`};
        }
        return failures.length ? {outcome: "partial", evidence, failures} : {outcome: "complete", evidence};
      } catch (error) {
        if (error?.code === "ENOENT") return {outcome: "absent", evidence: [{kind: "read", ref: expected.path, result: "missing"}]};
        return {outcome: "uncertain", evidence: [], reason: String(error?.message || error)};
      }
    });
    this.register("structured", async expected => {
      if (typeof expected?.read !== "function" || typeof expected?.assert !== "function") return {outcome: "uncertain", evidence: [], reason: "owning-service read/assert unavailable"};
      try { const value = await expected.read(); const clean = await expected.assert(value); return {outcome: clean ? "complete" : "partial", evidence: [{kind: "owning-service-read", ref: expected.ref || "structured-result", revision: value?.revision ?? null}]}; }
      catch (error) { return {outcome: "uncertain", evidence: [], reason: String(error?.message || error)}; }
    });
    this.register("binary", async expected => {
      if (!expected?.path) return {outcome: "uncertain", evidence: [], reason: "binary path unavailable"};
      try { const body = await fs.readFile(expected.path); const digest = crypto.createHash("sha256").update(body).digest("hex"); return {outcome: expected.digest && expected.digest !== digest ? "partial" : "complete", evidence: [{kind: "binary-read", ref: expected.path, size: body.length, digest}]}; }
      catch (error) { return error?.code === "ENOENT" ? {outcome: "absent", evidence: []} : {outcome: "uncertain", evidence: [], reason: String(error?.message || error)}; }
    });
    this.register("external", async expected => {
      if (expected?.confirmed === true && expected?.idempotencyKey && expected?.receipt) return {outcome: "complete", evidence: [{kind: "external-confirmation", ref: expected.receipt, idempotencyKey: expected.idempotencyKey}]};
      if (typeof expected?.readAfterWrite !== "function" || !expected?.idempotencyKey) return {outcome: "uncertain", evidence: [], reason: "provider read-after-write/idempotency unavailable"};
      try { const result = await expected.readAfterWrite(expected.idempotencyKey); return result?.confirmed ? {outcome: "complete", evidence: [{kind: "external-confirmation", ref: result.receipt || expected.idempotencyKey}]} : result?.absent ? {outcome: "absent", evidence: []} : {outcome: "uncertain", evidence: [], reason: "provider outcome is ambiguous"}; }
      catch (error) { return {outcome: "uncertain", evidence: [], reason: String(error?.message || error)}; }
    });
  }
  async reconcile(kind, expected) { const reconciler = this.reconcilers.get(kind); return reconciler ? reconciler(expected) : {outcome: "uncertain", evidence: [], reason: `No deterministic reconciler for ${kind}`}; }
}

module.exports = {ResultReconcilerRegistry};
