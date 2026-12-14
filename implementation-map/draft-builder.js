"use strict";

const crypto = require("node:crypto");
const {canonicalJson, canonicalDigest} = require("./canonical");
const {renderTechnicalDocument} = require("./technical-document");

function sha256(value) { return crypto.createHash("sha256").update(value, "utf8").digest("hex"); }

function draftEntry(draftId, kind, mediaType, contents) {
  const byteLength = Buffer.byteLength(contents, "utf8"), sha256Digest = sha256(contents);
  return {draftId, kind, mediaType, byteLength, sha256: sha256Digest, locator: {relativePath: `drafts/${draftId}`, sha256: sha256Digest, byteLength}};
}

function buildTechnicalDraft({capsuleId, mechanismId, operationId, sessionId, objectVersion, checkedAt, mechanism, mechanisms, relations = []} = {}) {
  const markdown = renderTechnicalDocument(mechanism, {mechanisms, relations});
  const documentDigest = sha256(markdown);
  const evidenceRefs = mechanism.evidence.map(ref => ({path: ref.path, moduleId: ref.moduleId, symbolId: ref.symbolId, digest: ref.digest}));
  const body = {format: "vsc.canvas.capsule", schemaVersion: 1, kind: "capsule", id: capsuleId, objectVersion, content: {
    title: mechanism.title, type: "micro", category: "Code", spaceId: "implementation", documentSet: {additional: []},
    attachments: [{id: "capsule-doc-technical", documentId: "technical", name: "TECHNICAL.md", mediaType: "text/markdown", kind: "file", capsuleDocument: true, role: "technical", size: Buffer.byteLength(markdown), sha256: documentDigest}],
    implementationMap: {schemaVersion: 1, owner: "system", mechanismId, displayTitle: mechanism.title, outlineSchemaVersion: 1, evidenceRefs, evidenceDigest: canonicalDigest(evidenceRefs), lastManagedWrite: {sessionId, operationId, at: checkedAt}}
  }};
  const bodyBytes = canonicalJson(body);
  return {body, bodyBytes, bodyDigest: sha256(bodyBytes), markdown, documentDigest};
}

module.exports = {sha256, draftEntry, buildTechnicalDraft};
