"use strict";

const {validateIndex, isObject} = require("../canvas-addressed/validation");
const {normalizedPath} = require("./source-policy");

const SPACE_IDS = Object.freeze(["ideas", "implementation"]);
const MEMBERSHIP_KEYS = Object.freeze(["capsuleIds", "groupIds", "connectionIds", "layoutItemIds"]);
const SHA256 = /^[a-f0-9]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function invalid(message) {
  throw new TypeError(message);
}

function exactKeys(value, expected, label) {
  if (!isObject(value) || Object.keys(value).length !== expected.length || expected.some(key => !Object.hasOwn(value, key))) invalid(`Invalid ${label}.`);
}

function safeRevision(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) invalid(`Invalid ${label}.`);
}

function validateCertificate(value, semanticRevision) {
  if (value === null) return;
  exactKeys(value, ["status", "checkedAt", "implementationSemanticRevision", "implementationDigest",
    "codeFingerprint", "modelCapabilityDigest", "commandSettingsDigest", "analysisPolicyRevision"], "implementation certificate");
  if (!["CURRENT", "CURRENT_WITH_ATTENTION", "MISSING_CHECKED_NOT_FULLY_VERIFIED"].includes(value.status) ||
    value.implementationSemanticRevision !== semanticRevision ||
    !Number.isSafeInteger(value.analysisPolicyRevision) || value.analysisPolicyRevision < 0 ||
    !["implementationDigest", "codeFingerprint", "modelCapabilityDigest", "commandSettingsDigest"].every(key => SHA256.test(value[key])) ||
    typeof value.checkedAt !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value.checkedAt) ||
    Number.isNaN(Date.parse(value.checkedAt))) invalid("Invalid implementation certificate.");
}

function viewport(value) {
  exactKeys(value, ["x", "y", "zoom"], "space viewport");
  if (!Number.isFinite(value.x) || !Number.isFinite(value.y) || !Number.isFinite(value.zoom) || value.zoom < 0.05 || value.zoom > 8) invalid("Invalid space viewport.");
}

function membership(value, label) {
  const result = new Map();
  for (const key of MEMBERSHIP_KEYS) {
    const ids = value[key];
    if (!Array.isArray(ids) || ids.some(id => typeof id !== "string" || !id || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(id))) invalid(`Invalid ${label}.${key}.`);
    if (ids.some((id, index) => index > 0 && ids[index - 1] >= id)) invalid(`Unsorted or duplicate ${label}.${key}.`);
    result.set(key, new Set(ids));
  }
  return result;
}

function sameMembers(actual, expected, label) {
  if (actual.size !== expected.size || [...actual].some(id => !expected.has(id))) invalid(`Invalid ${label} membership.`);
}

function validateTechnicalCapsuleBody(body) {
  if (!isObject(body?.content)) invalid("Invalid technical capsule body.");
  const content = body.content, metadata = content.implementationMap;
  if (content.spaceId !== "implementation" || !isObject(metadata)) invalid("Technical capsule ownership is invalid.");
  const authored = metadata.schemaVersion === 2;
  exactKeys(metadata, ["schemaVersion", "owner", "mechanismId", "displayTitle", "outlineSchemaVersion", "evidenceRefs", "evidenceDigest", "lastManagedWrite",
    ...(authored ? ["createdAt", "contentChangedAt"] : [])], "technical metadata");
  if (![1, 2].includes(metadata.schemaVersion) || metadata.owner !== "system" ||
      metadata.outlineSchemaVersion !== metadata.schemaVersion ||
      !/^imm_[A-Za-z0-9._:-]{1,124}$/u.test(metadata.mechanismId)) invalid("Technical capsule identity is invalid.");
  const title = metadata.displayTitle;
  if (typeof title !== "string" || !title || [...title].length > 160 || title !== title.normalize("NFC") || title !== title.trim() || /[\r\n\u0000-\u001f\u007f]/u.test(title) || content.title !== title) invalid("Technical capsule display title is invalid.");
  if (!Array.isArray(metadata.evidenceRefs) || metadata.evidenceRefs.length < (authored ? 0 : 1) || metadata.evidenceRefs.length > 64 || !SHA256.test(metadata.evidenceDigest)) invalid("Technical capsule evidence is invalid.");
  if (authored) {
    for (const key of ["createdAt", "contentChangedAt"])
      if (metadata[key] !== null && (typeof metadata[key] !== "string" ||
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(metadata[key]) ||
          Number.isNaN(Date.parse(metadata[key])))) invalid("Technical capsule date is invalid.");
  }
  const keys = new Set();
  for (const ref of metadata.evidenceRefs) {
    exactKeys(ref, ["path", "moduleId", "symbolId", "digest"], "technical evidence");
    try { normalizedPath(ref.path); }
    catch { invalid("Technical evidence path or digest is invalid."); }
    if (!SHA256.test(ref.digest)) invalid("Technical evidence path or digest is invalid.");
    for (const key of ["moduleId", "symbolId"]) if (ref[key] !== null && (typeof ref[key] !== "string" || !SAFE_ID.test(ref[key]))) invalid("Technical evidence symbol is invalid.");
    const key = `${ref.path}\0${ref.moduleId || ""}\0${ref.symbolId || ""}\0${ref.digest}`;
    if (keys.has(key)) invalid("Duplicate technical evidence.");
    keys.add(key);
  }
  exactKeys(metadata.lastManagedWrite, ["sessionId", "operationId", "at"], "technical write metadata");
  if (!/^ims_[A-Za-z0-9._:-]+$/u.test(metadata.lastManagedWrite.sessionId) || !/^imo_[A-Za-z0-9._:-]+$/u.test(metadata.lastManagedWrite.operationId) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(metadata.lastManagedWrite.at) || Number.isNaN(Date.parse(metadata.lastManagedWrite.at))) invalid("Technical write metadata is invalid.");
  if (!isObject(content.documentSet) || !Array.isArray(content.documentSet.additional) || content.documentSet.additional.length !== 0 || !Array.isArray(content.attachments) || content.attachments.length !== 1 || content.attachments[0].id !== "capsule-doc-technical" || content.attachments[0].name !== "TECHNICAL.md") invalid("Technical capsule must have one canonical Markdown document.");
  for (const key of ["description", "descriptionHtml", "details", "jsonChildren", "capsuleDocumentDraft"]) if (Object.hasOwn(content, key)) invalid("Technical capsule duplicates semantic text in JSON.");
  return metadata;
}

function connectionId(connection) {
  return connection.id;
}

function virtualSpaces(index) {
  validateIndex(index);
  const sorted = values => values.sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
  const base = {
    capsuleIds: sorted(Object.keys(index.capsules)),
    groupIds: sorted(Object.keys(index.groups)),
    connectionIds: sorted([...index.connections, ...index.groupConnections].map(connectionId)),
    layoutItemIds: sorted([...Object.keys(index.capsules), ...Object.keys(index.groups)]),
    viewport: {x: index.canvas.panX, y: index.canvas.panY, zoom: index.canvas.zoom}
  };
  return {
    ideas: {kind: "author", revision: index.project.revision, ...base},
    implementation: {
      kind: "system", lifecycle: "absent", semanticRevision: 0, layoutRevision: 0,
      capsuleIds: [], groupIds: [], connectionIds: [], layoutItemIds: [],
      viewport: {x: 0, y: 0, zoom: 1}, lastCommittedSessionId: null, certificate: null
    }
  };
}

function validateSpaceIndex(index) {
  if (!isObject(index) || index.format !== "vsc.canvas.index") invalid("Invalid Canvas index.");
  if (index.schemaVersion === 1) return virtualSpaces(index);
  if (index.schemaVersion !== 2) invalid("Unsupported Canvas schema.");
  exactKeys(index, ["format", "schemaVersion", "project", "canvas", "capsules", "groups", "connections", "groupConnections", "trashRefs", "documents", "projectData", "spaces"], "Canvas index");
  exactKeys(index.project, ["projectId", "projectUuid", "revision", "createdAt", "updatedAt", "schemaEpoch"], "project passport");
  if (index.project.schemaEpoch !== 2) invalid("Unsupported schema epoch.");
  const legacyPassport = {...index.project};
  delete legacyPassport.schemaEpoch;
  const legacyIndex = {...index, schemaVersion: 1, project: legacyPassport};
  delete legacyIndex.spaces;
  validateIndex(legacyIndex);
  exactKeys(index.spaces, SPACE_IDS, "spaces");
  const ideas = index.spaces.ideas, implementation = index.spaces.implementation;
  exactKeys(ideas, ["kind", "revision", "viewport", ...MEMBERSHIP_KEYS], "ideas space");
  exactKeys(implementation, ["kind", "lifecycle", "semanticRevision", "layoutRevision", "viewport", ...MEMBERSHIP_KEYS, "lastCommittedSessionId", "certificate"], "implementation space");
  if (ideas.kind !== "author" || implementation.kind !== "system" || !["absent", "ready"].includes(implementation.lifecycle)) invalid("Invalid space kind or lifecycle.");
  safeRevision(ideas.revision, "ideas revision");
  safeRevision(implementation.semanticRevision, "implementation semantic revision");
  safeRevision(implementation.layoutRevision, "implementation layout revision");
  viewport(ideas.viewport); viewport(implementation.viewport);
  if (implementation.lastCommittedSessionId !== null && (typeof implementation.lastCommittedSessionId !== "string" || !/^ims_[A-Za-z0-9._:-]+$/u.test(implementation.lastCommittedSessionId))) invalid("Invalid committed session.");
  validateCertificate(implementation.certificate, implementation.semanticRevision);
  const author = membership(ideas, "ideas"), system = membership(implementation, "implementation");
  for (const key of MEMBERSHIP_KEYS) for (const id of author.get(key)) if (system.get(key).has(id)) invalid("Entity belongs to two spaces.");
  const expected = {
    capsuleIds: new Set(Object.keys(index.capsules)),
    groupIds: new Set(Object.keys(index.groups)),
    connectionIds: new Set([...index.connections, ...index.groupConnections].map(connectionId)),
    layoutItemIds: new Set([...Object.keys(index.capsules), ...Object.keys(index.groups)])
  };
  for (const key of MEMBERSHIP_KEYS) sameMembers(new Set([...author.get(key), ...system.get(key)]), expected[key], key);
  const owner = (key, id) => author.get(key).has(id) ? "ideas" : system.get(key).has(id) ? "implementation" : null;
  for (const id of Object.keys(index.capsules)) if (owner("layoutItemIds", id) !== owner("capsuleIds", id)) invalid("Cross-space capsule layout.");
  for (const id of Object.keys(index.groups)) if (owner("layoutItemIds", id) !== owner("groupIds", id)) invalid("Cross-space group layout.");
  for (const [id, capsule] of Object.entries(index.capsules)) {
    const space = owner("capsuleIds", id);
    for (const groupId of capsule.groupIds) if (owner("groupIds", groupId) !== space) invalid("Cross-space group membership.");
  }
  for (const [id, group] of Object.entries(index.groups)) for (const parentId of group.parentGroupIds) if (owner("groupIds", parentId) !== owner("groupIds", id)) invalid("Cross-space group hierarchy.");
  for (const connection of index.connections) {
    const space = owner("connectionIds", connection.id);
    if (owner("capsuleIds", connection.from.id) !== space || owner("capsuleIds", connection.to.id) !== space) invalid("Cross-space capsule connection.");
  }
  for (const connection of index.groupConnections) {
    const space = owner("connectionIds", connection.id);
    if (owner("groupIds", connection.from.id) !== space || owner("groupIds", connection.to.id) !== space) invalid("Cross-space group connection.");
  }
  if (index.trashRefs.some(ref => system.get(ref.entityKind === "capsule" ? "capsuleIds" : "groupIds").has(ref.originalId))) invalid("System entity in author trash.");
  if (implementation.lifecycle === "absent" && (MEMBERSHIP_KEYS.some(key => system.get(key).size) || implementation.semanticRevision || implementation.layoutRevision || implementation.certificate || implementation.lastCommittedSessionId)) invalid("Absent implementation has published state.");
  return index.spaces;
}

module.exports = {virtualSpaces, validateSpaceIndex, validateTechnicalCapsuleBody, validateCertificate};
