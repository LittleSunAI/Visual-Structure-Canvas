"use strict";

const {canonicalDigest} = require("./canonical");
const {codeDiagnostics} = require("./outline-builder");

const SHA256 = /^[a-f0-9]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function safeVersion(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= 128 && value === value.normalize("NFC") && !/[\u0000-\u001f\u007f]/u.test(value);
}

function buildInputManifest({projectId, codeSnapshot, technicalSnapshot, commandSettingsDigest, analysisPolicyRevision, scannerVersion, analyzerVersions} = {}) {
  if (typeof projectId !== "string" || !SAFE_ID.test(projectId) || !codeSnapshot || !technicalSnapshot || !SHA256.test(commandSettingsDigest) || !Number.isSafeInteger(analysisPolicyRevision) || analysisPolicyRevision < 0 || !safeVersion(scannerVersion) || !analyzerVersions || Object.getPrototypeOf(analyzerVersions) !== Object.prototype) throw new TypeError("Invalid implementation input manifest options.");
  for (const [key, value] of Object.entries(analyzerVersions)) if (!SAFE_ID.test(key) || !safeVersion(value)) throw new TypeError("Invalid analyzer version.");
  if (!SHA256.test(codeSnapshot.fingerprint) || !Array.isArray(codeSnapshot.inventory) || !Array.isArray(codeSnapshot.readInputs) || !Array.isArray(technicalSnapshot.capsules)) throw new TypeError("Incomplete implementation input snapshot.");
  for (const key of ["observedProjectRevision", "semanticRevision", "layoutRevision"]) if (!Number.isSafeInteger(technicalSnapshot[key]) || technicalSnapshot[key] < 0) throw new TypeError("Invalid implementation revision.");
  if (![1, 2].includes(technicalSnapshot.sourceSchemaVersion) || ![1, 2].includes(technicalSnapshot.schemaEpoch)) throw new TypeError("Unsupported Canvas schema.");
  for (const key of ["groupsDigest", "connectionsDigest", "layoutDigest"]) if (!SHA256.test(technicalSnapshot[key])) throw new TypeError("Invalid technical snapshot digest.");
  for (const capsule of technicalSnapshot.capsules) if (!capsule || !SAFE_ID.test(capsule.capsuleId) || !/^imm_[A-Za-z0-9._:-]+$/u.test(capsule.mechanismId) || !Number.isSafeInteger(capsule.objectVersion) || capsule.objectVersion < 1 || !SHA256.test(capsule.bodyDigest) || !SHA256.test(capsule.documentDigest)) throw new TypeError("Invalid technical capsule snapshot.");
  if (new Set(technicalSnapshot.capsules.map(item => item.capsuleId)).size !== technicalSnapshot.capsules.length || new Set(technicalSnapshot.capsules.map(item => item.mechanismId)).size !== technicalSnapshot.capsules.length) throw new TypeError("Duplicate technical identity in input.");
  const preconditions = {
    codeFingerprint: codeSnapshot.fingerprint,
    projectRevision: technicalSnapshot.observedProjectRevision,
    sourceSchemaVersion: technicalSnapshot.sourceSchemaVersion,
    schemaEpoch: technicalSnapshot.schemaEpoch,
    implementationSemanticRevision: technicalSnapshot.semanticRevision,
    implementationLayoutRevision: technicalSnapshot.layoutRevision,
    commandSettingsDigest,
    analysisPolicyRevision
  };
  const input = {
    projectId,
    preconditions,
    code: {
      inventory: structuredClone(codeSnapshot.inventory),
      readInputs: structuredClone(codeSnapshot.readInputs),
      fingerprint: codeSnapshot.fingerprint,
      scannerVersion,
      analyzerVersions: structuredClone(analyzerVersions),
      securityPolicyVersion: 1,
      diagnostics: codeDiagnostics(codeSnapshot)
    },
    implementation: {
      semanticRevision: technicalSnapshot.semanticRevision,
      layoutRevision: technicalSnapshot.layoutRevision,
      capsules: structuredClone(technicalSnapshot.capsules),
      groupsDigest: technicalSnapshot.groupsDigest,
      connectionsDigest: technicalSnapshot.connectionsDigest,
      layoutDigest: technicalSnapshot.layoutDigest
    }
  };
  canonicalDigest(input);
  return input;
}

module.exports = {buildInputManifest};
