"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const SAFE_INTERNAL_ID = /^[a-z0-9][a-z0-9._-]{0,120}$/i;

function safeInternalId(value, label = "identifier") {
  const id = String(value || "").trim();
  if (!SAFE_INTERNAL_ID.test(id) || id === "." || id === "..") throw new Error("Invalid exchange " + label + ".");
  return id;
}

function compactInternalId(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 10);
}

class ExchangePaths {
  constructor(projectStore) {
    const store = path.resolve(projectStore);
    const compactRoot = path.join(store, "ia");
    const legacyRoot = path.join(store, "idea-architect");
    this.ideaArchitect = fs.existsSync(compactRoot) || !fs.existsSync(legacyRoot) ? compactRoot : legacyRoot;
    this.compact = path.basename(this.ideaArchitect).toLowerCase() === "ia";
    this.root = path.join(this.ideaArchitect, this.compact ? "x" : "exchange");
    this.lines = path.join(this.root, "LINES.json");
    this.duplicates = path.join(this.root, "DUPLICATES.json");
    this.exports = path.join(this.root, this.compact ? "e" : "EXPORTS");
    this.imports = path.join(this.root, this.compact ? "i" : "IMPORTS");
    this.operations = path.join(this.root, this.compact ? "o" : "OPERATIONS");
    this.transactions = path.join(this.root, this.compact ? "t" : ".tx");
    this.snapshots = path.join(this.ideaArchitect, this.compact ? "s" : "project-snapshots");
    this.snapshotIndex = path.join(this.snapshots, "INDEX.json");
    this.archiveExports = path.join(store, "exports", "idea-architect");
  }

  operation(operationId) { return path.join(this.operations, safeInternalId(operationId, "operation id") + ".json"); }
  transaction(operationId) {
    const id = safeInternalId(operationId, "operation id");
    return path.join(this.transactions, this.compact ? compactInternalId(id) : id);
  }
  exportReceipt(exportId) { return path.join(this.exports, safeInternalId(exportId, "export id"), "RECEIPT.json"); }
  exportLocator(exportId) { return path.join(this.exports, safeInternalId(exportId, "export id"), "LOCAL.json"); }
  importReceipt(importId) { return path.join(this.imports, safeInternalId(importId, "import id"), "RECEIPT.json"); }
  snapshot(snapshotId) {
    const id = safeInternalId(snapshotId, "snapshot id");
    const root = path.join(this.snapshots, this.compact ? compactInternalId(id) : id);
    return {root, manifest: path.join(root, "SNAPSHOT.json"), overview: path.join(root, "PROJECT_OVERVIEW.md"), report: path.join(root, "SELECTION_REPORT.md"), files: path.join(root, this.compact ? "F" : "FILES")};
  }
}

module.exports = {ExchangePaths, SAFE_INTERNAL_ID, safeInternalId, compactInternalId};
