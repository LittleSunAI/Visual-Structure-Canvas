"use strict";

const path = require("path");
const {fail} = require("./errors");

const MAX_BODY_BYTES = 64 * 1024 * 1024;
const MAX_INDEX_BYTES = 256 * 1024 * 1024;
const MAX_CAPSULE_DOCUMENT_BYTES = 16 * 1024 * 1024;
const MAX_JSON_DEPTH = 256;
const MAX_JSON_MEMBERS = 1_000_000;
const PORTS = new Set(["top", "right", "bottom", "left"]);
const LOCATOR_KEYS = new Set(["source", "originalSource", "sourcePath", "projectCopyPath", "managedObjectId", "absolutePath", "available"]);
const CAPSULE_STRUCTURAL_KEYS = new Set(["x", "y", "groupIds", "visualParentGroupId", "connections", "parentGroupId", "parentGroupIds"]);

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function own(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function exactKeys(value, required, optional = [], label = "object") {
  if (!isObject(value)) fail("validation_failed", `${label} must be an object.`);
  const allowed = new Set([...required, ...optional]);
  for (const key of required) if (!own(value, key)) fail("validation_failed", `${label} is missing a required field.`);
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail("validation_failed", `${label} contains an unsupported structural field.`);
}

function validateJsonValue(root, {maxDepth = MAX_JSON_DEPTH, maxMembers = MAX_JSON_MEMBERS} = {}) {
  let members = 0;
  const stack = [{value: root, depth: 0}];
  while (stack.length) {
    const {value, depth} = stack.pop();
    if (depth > maxDepth) fail("resource_limit_exceeded", "JSON nesting exceeds the supported limit.");
    if (value === null || typeof value === "string" || typeof value === "boolean") continue;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) fail("validation_failed", "JSON numbers must be finite.");
      continue;
    }
    if (typeof value !== "object") fail("validation_failed", "Value is not representable as JSON.");
    const entries = Array.isArray(value) ? value.map(item => ["", item]) : Object.entries(value);
    members += entries.length;
    if (members > maxMembers) fail("resource_limit_exceeded", "JSON member count exceeds the supported limit.");
    for (const [, child] of entries) stack.push({value: child, depth: depth + 1});
  }
  return root;
}

function cloneJson(value) {
  validateJsonValue(value);
  return JSON.parse(JSON.stringify(value));
}

function validateEntityId(value, label = "entity ID") {
  if (typeof value !== "string" || !value.length || [...value].length > 256 || value.includes("\0") || value.includes("/") || value.includes("\\") || value === "." || value === "..") {
    fail("validation_failed", `${label} is invalid.`);
  }
  return value;
}

function encodeEntityId(id) {
  validateEntityId(id);
  return Buffer.from(id, "utf8").toString("base64url");
}

function decodeEntityId(value) {
  try {
    const id = Buffer.from(String(value), "base64url").toString("utf8");
    if (encodeEntityId(id) !== String(value)) throw new Error("non-canonical encoding");
    return id;
  } catch (_) {
    fail("validation_failed", "Entity path contains an invalid encoded ID.");
  }
}

function validateRelativePath(value, label = "relative path") {
  if (typeof value !== "string" || !value || value.includes("\0") || value.includes("\\") || path.posix.isAbsolute(value) || /^[a-z]:/iu.test(value) || value.startsWith("//")) {
    fail("validation_failed", `${label} is invalid.`);
  }
  const parts = value.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) fail("validation_failed", `${label} is invalid.`);
  return value;
}

function validateTimestamp(value, label = "timestamp") {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(value) || Number.isNaN(Date.parse(value))) {
    fail("validation_failed", `${label} must be an RFC 3339 UTC timestamp.`);
  }
}

function validateNonNegativeInteger(value, label) {
  if (!Number.isInteger(value) || value < 0) fail("validation_failed", `${label} must be a non-negative integer.`);
}

function validateFinite(value, label, {positive = false} = {}) {
  if (typeof value !== "number" || !Number.isFinite(value) || (positive && value <= 0)) fail("validation_failed", `${label} is invalid.`);
}

function validateCapsuleContent(content) {
  if (!isObject(content)) fail("validation_failed", "Capsule content must be an object.");
  validateJsonValue(content);
  for (const key of ["title", "type", "category"]) if (typeof content[key] !== "string") fail("validation_failed", `Capsule ${key} must be a string.`);
  for (const key of CAPSULE_STRUCTURAL_KEYS) if (own(content, key)) fail("validation_failed", "Capsule body contains a structural field.");
  for (const key of ["description", "descriptionHtml", "catalogTitle", "url", "color"]) if (own(content, key) && typeof content[key] !== "string") fail("validation_failed", `Capsule ${key} has an invalid type.`);
  for (const key of ["details", "jsonChildren", "attachments"]) if (own(content, key) && !Array.isArray(content[key])) fail("validation_failed", `Capsule ${key} has an invalid type.`);
  for (const key of ["expanded", "compact", "fileCapsule", "fileTemplate", "textCard", "imageCard", "musicCard", "videoCard", "linkCard", "customTemplate"]) {
    if (own(content, key) && typeof content[key] !== "boolean") fail("validation_failed", `Capsule ${key} has an invalid type.`);
  }
  if (own(content, "sidePortCount") && (!Number.isInteger(content.sidePortCount) || content.sidePortCount < 0)) fail("validation_failed", "Capsule sidePortCount has an invalid type.");
  const attachmentIds = new Set();
  for (const attachment of content.attachments || []) {
    if (!isObject(attachment)) fail("validation_failed", "Attachment metadata must be an object.");
    validateEntityId(attachment.id, "attachment ID");
    if (attachmentIds.has(attachment.id)) fail("validation_failed", "Attachment IDs must be unique within a capsule.");
    attachmentIds.add(attachment.id);
    for (const key of ["name", "relativePath", "mediaType"]) if (own(attachment, key) && typeof attachment[key] !== "string") fail("validation_failed", "Attachment metadata has an invalid known field.");
    for (const key of LOCATOR_KEYS) if (own(attachment, key)) fail("validation_failed", "Capsule attachment contains a runtime locator.");
  }
  if (own(content, "documentSet")) validateCapsuleDocumentSet(content.documentSet, content.attachments || []);
}

function validateCapsuleDocumentSet(value, attachments = []) {
  exactKeys(value, ["additional"], [], "capsule documentSet");
  if (!Array.isArray(value.additional)) fail("validation_failed", "Capsule documentSet.additional must be an array.");
  const ids = new Set(["technical"]);
  for (const raw of value.additional) {
    const id = validateEntityId(String(raw || ""), "capsule document ID");
    if (id === "technical" || ids.has(id)) fail("validation_failed", "Capsule document IDs must be unique and technical is reserved.");
    ids.add(id);
  }
  const internal = new Map();
  for (const attachment of attachments) {
    if (attachment?.capsuleDocument !== true) continue;
    const documentId = String(attachment.documentId || "");
    if (!ids.has(documentId)) fail("validation_failed", "Capsule document attachment is not present in documentSet.");
    if (attachment.id !== `capsule-doc-${documentId}`) fail("validation_failed", "Capsule document attachment ID is invalid.");
    if (attachment.role !== (documentId === "technical" ? "technical" : "supporting")) fail("validation_failed", "Capsule document attachment role is invalid.");
    if (documentId === "technical" && attachment.name !== "TECHNICAL.md") fail("validation_failed", "Technical capsule document must be named TECHNICAL.md.");
    if (attachment.mediaType !== "text/markdown") fail("validation_failed", "Capsule Markdown document media type is invalid.");
    if (internal.has(documentId)) fail("validation_failed", "Capsule document attachment is duplicated.");
    internal.set(documentId, attachment);
  }
  for (const id of ids) if (!internal.has(id)) fail("validation_failed", "Capsule documentSet has no matching document attachment.");
  return value;
}

function validateCapsuleBody(body, expected = {}) {
  exactKeys(body, ["format", "schemaVersion", "kind", "id", "objectVersion", "content"], [], "capsule envelope");
  if (body.format !== "vsc.canvas.capsule" || body.kind !== "capsule") fail("validation_failed", "Capsule envelope format is invalid.");
  if (body.schemaVersion !== 1) fail("schema_unsupported", "Capsule schema version is unsupported.");
  validateEntityId(body.id);
  if (!Number.isInteger(body.objectVersion) || body.objectVersion < 1) fail("validation_failed", "Capsule objectVersion is invalid.");
  validateCapsuleContent(body.content);
  if (expected.id !== undefined && body.id !== expected.id) fail("validation_failed", "Capsule body ID does not match its summary.");
  if (expected.objectVersion !== undefined && body.objectVersion !== expected.objectVersion) fail("validation_failed", "Capsule body version does not match its summary.");
  if (expected.title !== undefined && body.content.title !== expected.title) fail("validation_failed", "Capsule title does not match its summary.");
  if (expected.type !== undefined && body.content.type !== expected.type) fail("validation_failed", "Capsule type does not match its summary.");
  if (expected.category !== undefined && body.content.category !== expected.category) fail("validation_failed", "Capsule category does not match its summary.");
  return body;
}

function validateGroupBody(body, expected = {}) {
  exactKeys(body, ["format", "schemaVersion", "kind", "id", "objectVersion", "content"], [], "group envelope");
  if (body.format !== "vsc.canvas.group" || body.kind !== "group") fail("validation_failed", "Group envelope format is invalid.");
  if (body.schemaVersion !== 1) fail("schema_unsupported", "Group schema version is unsupported.");
  validateEntityId(body.id);
  if (!Number.isInteger(body.objectVersion) || body.objectVersion < 1) fail("validation_failed", "Group objectVersion is invalid.");
  if (!isObject(body.content) || typeof body.content.title !== "string" || typeof body.content.description !== "string") fail("validation_failed", "Group content is invalid.");
  for (const key of ["x", "y", "width", "height", "appearance", "lockElements", "memberIds", "parentGroupId", "parentGroupIds", "visualParentGroupId", "connections"]) {
    if (own(body.content, key)) fail("validation_failed", "Group body contains a structural field.");
  }
  validateJsonValue(body.content);
  if (expected.id !== undefined && body.id !== expected.id) fail("validation_failed", "Group body ID does not match its summary.");
  if (expected.objectVersion !== undefined && body.objectVersion !== expected.objectVersion) fail("validation_failed", "Group body version does not match its summary.");
  if (expected.title !== undefined && body.content.title !== expected.title) fail("validation_failed", "Group title does not match its summary.");
  return body;
}

function validatePosition(value, label = "position") {
  exactKeys(value, ["x", "y"], [], label);
  validateFinite(value.x, `${label}.x`);
  validateFinite(value.y, `${label}.y`);
}

function validateConnection(connection, entityMap, usedIds, label) {
  exactKeys(connection, ["id", "from", "to"], ["label", "extensions"], label);
  validateEntityId(connection.id, "connection ID");
  if (usedIds.has(connection.id)) fail("validation_failed", "Connection IDs must be globally unique.");
  usedIds.add(connection.id);
  for (const endpointName of ["from", "to"]) {
    const endpoint = connection[endpointName];
    exactKeys(endpoint, ["id", "port"], [], `${label} endpoint`);
    validateEntityId(endpoint.id);
    if (!entityMap[endpoint.id]) fail("validation_failed", "Connection endpoint is unavailable.");
    if (!PORTS.has(endpoint.port)) fail("validation_failed", "Connection port is unsupported.");
  }
  if (own(connection, "label") && typeof connection.label !== "string") fail("validation_failed", "Connection label must be a string.");
  if (own(connection, "extensions")) validateJsonValue(connection.extensions);
}

function validateStoredConnection(connection, usedIds, label) {
  exactKeys(connection, ["id", "from", "to"], ["label", "extensions"], label);
  validateEntityId(connection.id, "connection ID");
  if (usedIds.has(connection.id)) fail("validation_failed", "Trash connection IDs must be unique.");
  usedIds.add(connection.id);
  for (const endpointName of ["from", "to"]) {
    exactKeys(connection[endpointName], ["id", "port"], [], `${label} endpoint`);
    validateEntityId(connection[endpointName].id);
    if (!PORTS.has(connection[endpointName].port)) fail("validation_failed", "Connection port is unsupported.");
  }
  if (own(connection, "label") && typeof connection.label !== "string") fail("validation_failed", "Connection label must be a string.");
  if (own(connection, "extensions")) validateJsonValue(connection.extensions);
}

function validateTrashEntry(entry, expected = {}) {
  exactKeys(entry, ["format", "schemaVersion", "entryId", "entityKind", "originalId", "deletedAt", "body", "context"], ["extensions"], "trash entry");
  if (entry.format !== "vsc.canvas.trash-entry" || entry.schemaVersion !== 1 || !["capsule", "group"].includes(entry.entityKind)) fail("schema_unsupported", "Trash entry schema is unsupported.");
  validateEntityId(entry.entryId, "trash entry ID"); validateEntityId(entry.originalId); validateTimestamp(entry.deletedAt, "trash deletedAt");
  if (expected.entryId !== undefined && entry.entryId !== expected.entryId) fail("validation_failed", "Trash entry ID does not match its catalog reference.");
  if (expected.entityKind !== undefined && entry.entityKind !== expected.entityKind) fail("validation_failed", "Trash entry kind does not match its catalog reference.");
  if (expected.originalId !== undefined && entry.originalId !== expected.originalId) fail("validation_failed", "Trash entry original ID does not match its catalog reference.");
  if (entry.entityKind === "capsule") validateCapsuleBody(entry.body, {id: entry.originalId, ...(expected.objectVersion !== undefined ? {objectVersion: expected.objectVersion} : {})});
  else validateGroupBody(entry.body, {id: entry.originalId, ...(expected.objectVersion !== undefined ? {objectVersion: expected.objectVersion} : {})});
  const commonOptional = ["visualParentGroupId"];
  if (entry.entityKind === "capsule") {
    exactKeys(entry.context, ["position", "groupIds", "connections", "groupConnections"], commonOptional, "capsule trash context");
    validatePosition(entry.context.position, "trash position");
    if (!Array.isArray(entry.context.groupIds)) fail("validation_failed", "Trash capsule memberships are invalid.");
    const groups = new Set(); for (const id of entry.context.groupIds) { validateEntityId(id); if (groups.has(id)) fail("validation_failed", "Trash capsule memberships are duplicated."); groups.add(id); }
    if (own(entry.context, "visualParentGroupId") && entry.context.visualParentGroupId !== null && !groups.has(entry.context.visualParentGroupId)) fail("validation_failed", "Trash visual parent is not a semantic parent.");
  } else {
    exactKeys(entry.context, ["position", "size", "appearance", "lockElements", "parentGroupIds", "memberIds", "connections", "groupConnections"], commonOptional, "group trash context");
    validatePosition(entry.context.position, "trash position"); exactKeys(entry.context.size, ["width", "height"], [], "trash group size");
    validateFinite(entry.context.size.width, "trash group width", {positive: true}); validateFinite(entry.context.size.height, "trash group height", {positive: true});
    if (!isObject(entry.context.appearance) || typeof entry.context.lockElements !== "boolean" || !Array.isArray(entry.context.parentGroupIds) || !Array.isArray(entry.context.memberIds)) fail("validation_failed", "Trash group context is invalid.");
    validateJsonValue(entry.context.appearance);
    const parents = new Set(); for (const id of entry.context.parentGroupIds) { validateEntityId(id); if (parents.has(id)) fail("validation_failed", "Trash group parents are duplicated."); parents.add(id); }
    for (const id of entry.context.memberIds) validateEntityId(id);
    if (own(entry.context, "visualParentGroupId") && entry.context.visualParentGroupId !== null && !parents.has(entry.context.visualParentGroupId)) fail("validation_failed", "Trash visual parent is not a semantic parent.");
  }
  if (!Array.isArray(entry.context.connections) || !Array.isArray(entry.context.groupConnections)) fail("validation_failed", "Trash relations are invalid.");
  const connectionIds = new Set(); for (const connection of entry.context.connections) validateStoredConnection(connection, connectionIds, "trash capsule connection"); for (const connection of entry.context.groupConnections) validateStoredConnection(connection, connectionIds, "trash group connection");
  if (own(entry, "extensions")) validateJsonValue(entry.extensions);
  return entry;
}

function validateBodyPath(value, kind, id, version) {
  validateRelativePath(value, "body path");
  const match = new RegExp(`^canvas/${kind === "capsule" ? "capsules" : "groups"}/([^/]+)/(\\d+)\\.json$`, "u").exec(value);
  if (!match || decodeEntityId(match[1]) !== id || Number(match[2]) !== version) fail("validation_failed", "Body path does not match entity identity and version.");
}

function validateIndex(index) {
  exactKeys(index, ["format", "schemaVersion", "project", "canvas", "capsules", "groups", "connections", "groupConnections", "trashRefs", "documents", "projectData"], [], "canvas index");
  if (index.format !== "vsc.canvas.index") fail("validation_failed", "Canvas index format is invalid.");
  if (index.schemaVersion !== 1) fail("schema_unsupported", "Canvas index schema version is unsupported.");
  exactKeys(index.project, ["projectId", "projectUuid", "revision", "createdAt", "updatedAt"], [], "project passport");
  validateEntityId(index.project.projectId, "project ID");
  validateEntityId(index.project.projectUuid, "project UUID");
  validateNonNegativeInteger(index.project.revision, "project revision");
  validateTimestamp(index.project.createdAt, "project createdAt");
  validateTimestamp(index.project.updatedAt, "project updatedAt");
  exactKeys(index.canvas, ["width", "height", "zoom", "panX", "panY"], [], "canvas viewport");
  validateFinite(index.canvas.width, "canvas width", {positive: true});
  validateFinite(index.canvas.height, "canvas height", {positive: true});
  validateFinite(index.canvas.zoom, "canvas zoom", {positive: true});
  validateFinite(index.canvas.panX, "canvas panX");
  validateFinite(index.canvas.panY, "canvas panY");
  if (!isObject(index.capsules) || !isObject(index.groups)) fail("validation_failed", "Entity maps are invalid.");

  for (const [id, summary] of Object.entries(index.groups)) {
    validateEntityId(id);
    exactKeys(summary, ["path", "title", "objectVersion", "position", "size", "appearance", "lockElements", "parentGroupIds"], ["visualParentGroupId"], "group summary");
    if (typeof summary.title !== "string") fail("validation_failed", "Group summary title is invalid.");
    if (!Number.isInteger(summary.objectVersion) || summary.objectVersion < 1) fail("validation_failed", "Group summary version is invalid.");
    validateBodyPath(summary.path, "group", id, summary.objectVersion);
    validatePosition(summary.position, "group position");
    exactKeys(summary.size, ["width", "height"], [], "group size");
    validateFinite(summary.size.width, "group width", {positive: true});
    validateFinite(summary.size.height, "group height", {positive: true});
    if (!isObject(summary.appearance)) fail("validation_failed", "Group appearance is invalid.");
    validateJsonValue(summary.appearance);
    if (typeof summary.lockElements !== "boolean" || !Array.isArray(summary.parentGroupIds)) fail("validation_failed", "Group structural fields are invalid.");
    const parents = new Set();
    for (const parent of summary.parentGroupIds) {
      validateEntityId(parent);
      if (parent === id || parents.has(parent)) fail("validation_failed", "Group parents are invalid.");
      parents.add(parent);
    }
    if (own(summary, "visualParentGroupId") && summary.visualParentGroupId !== null && !parents.has(summary.visualParentGroupId)) fail("validation_failed", "Visual group parent must also be a semantic parent.");
  }

  for (const [id, summary] of Object.entries(index.capsules)) {
    validateEntityId(id);
    exactKeys(summary, ["path", "title", "type", "category", "objectVersion", "position", "groupIds"], ["visualParentGroupId"], "capsule summary");
    for (const key of ["title", "type", "category"]) if (typeof summary[key] !== "string") fail("validation_failed", "Capsule summary field is invalid.");
    if (!Number.isInteger(summary.objectVersion) || summary.objectVersion < 1) fail("validation_failed", "Capsule summary version is invalid.");
    validateBodyPath(summary.path, "capsule", id, summary.objectVersion);
    validatePosition(summary.position, "capsule position");
    if (!Array.isArray(summary.groupIds)) fail("validation_failed", "Capsule memberships are invalid.");
    const groups = new Set();
    for (const groupId of summary.groupIds) {
      validateEntityId(groupId);
      if (!index.groups[groupId] || groups.has(groupId)) fail("validation_failed", "Capsule memberships are invalid.");
      groups.add(groupId);
    }
    if (own(summary, "visualParentGroupId") && summary.visualParentGroupId !== null && !groups.has(summary.visualParentGroupId)) fail("validation_failed", "Visual capsule parent must also be a semantic parent.");
  }

  const visiting = new Set(), visited = new Set();
  const visit = id => {
    if (visiting.has(id)) fail("cycle_detected", "Group parent graph contains a cycle.");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const parent of index.groups[id].parentGroupIds) {
      if (!index.groups[parent]) fail("validation_failed", "Group parent is unavailable.");
      visit(parent);
    }
    visiting.delete(id); visited.add(id);
  };
  for (const id of Object.keys(index.groups)) visit(id);

  if (!Array.isArray(index.connections) || !Array.isArray(index.groupConnections)) fail("validation_failed", "Connection lists are invalid.");
  const connectionIds = new Set();
  for (const connection of index.connections) validateConnection(connection, index.capsules, connectionIds, "capsule connection");
  for (const connection of index.groupConnections) validateConnection(connection, index.groups, connectionIds, "group connection");
  if (!Array.isArray(index.trashRefs)) fail("validation_failed", "Trash catalog is invalid.");
  const trashIds = new Set();
  for (const ref of index.trashRefs) {
    exactKeys(ref, ["entryId", "entityKind", "originalId", "path", "deletedAt", "title"], ["objectVersion"], "trash reference");
    validateEntityId(ref.entryId, "trash entry ID");
    validateEntityId(ref.originalId);
    if (trashIds.has(ref.entryId) || !["capsule", "group"].includes(ref.entityKind) || typeof ref.title !== "string") fail("validation_failed", "Trash reference is invalid.");
    trashIds.add(ref.entryId);
    validateRelativePath(ref.path, "trash path");
    validateTimestamp(ref.deletedAt, "deletedAt");
    if (own(ref, "objectVersion")) validateNonNegativeInteger(ref.objectVersion, "trash objectVersion");
  }
  exactKeys(index.documents, ["indexPath", "indexSha256", "revision"], [], "documents pointer");
  validateRelativePath(index.documents.indexPath, "documents index path");
  if (!/^[a-f0-9]{64}$/u.test(index.documents.indexSha256)) fail("validation_failed", "Documents index hash is invalid.");
  validateNonNegativeInteger(index.documents.revision, "documents revision");
  if (index.documents.revision !== index.project.revision) fail("validation_failed", "Documents index revision does not match project revision.");
  if (!isObject(index.projectData)) fail("validation_failed", "projectData must be an object.");
  validateJsonValue(index.projectData);
  return index;
}

function validateDocumentIndex(documentIndex, index) {
  exactKeys(documentIndex, ["format", "schemaVersion", "projectId", "revision", "createdAt", "entries"], [], "documents index");
  if (documentIndex.format !== "vsc.documents.index" || documentIndex.schemaVersion !== 1) fail("schema_unsupported", "Documents index schema is unsupported.");
  if (documentIndex.projectId !== index.project.projectId || documentIndex.revision !== index.project.revision) fail("validation_failed", "Documents index passport does not match Canvas index.");
  validateTimestamp(documentIndex.createdAt, "documents createdAt");
  if (!isObject(documentIndex.entries)) fail("validation_failed", "Documents entries map is invalid.");
  for (const [bindingKey, entry] of Object.entries(documentIndex.entries)) {
    exactKeys(entry, ["capsuleId", "attachmentId", "status", "locator", "updatedAt"], ["displayName", "logicalPath", "bytes", "sha256", "lastModifiedMs", "metadata"], "documents entry");
    validateEntityId(entry.capsuleId); validateEntityId(entry.attachmentId, "attachment ID");
    if (bindingKey !== `${entry.capsuleId}:${entry.attachmentId}`) fail("validation_failed", "Document binding key is invalid.");
    if (!index.capsules[entry.capsuleId] && !index.trashRefs.some(ref => ref.entityKind === "capsule" && (ref.originalId === entry.capsuleId || ref.entryId === entry.capsuleId))) fail("validation_failed", "Document binding references an unavailable capsule.");
    if (!new Set(["available", "unavailable"]).has(entry.status)) fail("validation_failed", "Document status is invalid.");
    validateTimestamp(entry.updatedAt, "document updatedAt");
    if (!isObject(entry.locator) || !new Set(["project", "external", "managed", "blob"]).has(entry.locator.kind)) fail("validation_failed", "Document locator is invalid.");
    if (entry.locator.kind === "external") exactKeys(entry.locator, ["kind", "absolutePath"], [], "external locator");
    else if (entry.locator.kind === "blob") {
      exactKeys(entry.locator, ["kind", "relativePath", "sha256"], [], "blob locator");
      validateRelativePath(entry.locator.relativePath); if (!/^[a-f0-9]{64}$/u.test(entry.locator.sha256)) fail("validation_failed", "Blob hash is invalid.");
    } else {
      exactKeys(entry.locator, ["kind", "relativePath"], [], "document locator");
      validateRelativePath(entry.locator.relativePath);
    }
    if (own(entry, "metadata")) validateJsonValue(entry.metadata);
  }
  return documentIndex;
}

module.exports = {
  LOCATOR_KEYS,
  MAX_BODY_BYTES,
  MAX_CAPSULE_DOCUMENT_BYTES,
  MAX_INDEX_BYTES,
  cloneJson,
  decodeEntityId,
  encodeEntityId,
  exactKeys,
  isObject,
  own,
  validateCapsuleBody,
  validateCapsuleDocumentSet,
  validateCapsuleContent,
  validateDocumentIndex,
  validateEntityId,
  validateGroupBody,
  validateIndex,
  validateJsonValue,
  validateRelativePath,
  validateTrashEntry
};
