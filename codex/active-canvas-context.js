"use strict";

const path = require("path");

const SCHEMA_VERSION = 1;
const DEFAULT_MAX_CAPSULES = 50;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".ogg", ".m4a", ".flac", ".aac"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".avi", ".mkv", ".m4v"]);
const TEXT_EXTENSIONS = new Set([".md", ".txt", ".json", ".jsonl", ".csv", ".tsv", ".xml", ".yaml", ".yml", ".js", ".ts", ".tsx", ".jsx", ".css", ".html", ".py", ".cs", ".cpp", ".h"]);

const text = value => String(value ?? "").trim();
const unique = values => [...new Set((values || []).map(value => text(value)).filter(Boolean))];
const cleanTitle = value => text(value).replace(/[\r\n\t]+/gu, " ").replace(/\s+/gu, " ").slice(0, 180) || "Без названия";
const refKey = (kind, id) => `${kind === "group" ? "group" : "capsule"}:${text(id)}`;

function attachmentKind(asset) {
  const extension = path.extname(text(asset?.name || asset?.relativePath || asset?.sourcePath)).toLowerCase();
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (TEXT_EXTENSIONS.has(extension)) return "text";
  if (extension === ".pdf") return "pdf";
  return text(asset?.kind || asset?.type) || "file";
}

function capsuleMetadata(node = {}) {
  const attachments = Array.isArray(node.attachments) ? node.attachments : [];
  const mediaKinds = attachments.length ? unique(attachments.map(attachmentKind)) : unique(node.mediaKinds);
  return {
    id: text(node.id),
    title: cleanTitle(node.title),
    category: text(node.category) || null,
    type: text(node.type) || null,
    entityType: text(node.entityType) || (node.fileCapsule || node.fileTemplate || attachments.length ? "file-capsule" : node.textCard ? "text-card" : "capsule"),
    documentCount: attachments.length || Math.max(0, Number(node.documentCount) || 0),
    mediaKinds
  };
}

function groupMetadata(group = {}) {
  const memberIds = unique(group.memberCapsuleIds || group.memberNodeIds);
  return {
    id: text(group.id),
    title: cleanTitle(group.title),
    description: text(group.description).replace(/[\r\n\t]+/gu, " ").replace(/\s+/gu, " ").slice(0, 240),
    memberCount: memberIds.length || Math.max(0, Number(group.memberCount) || 0),
    documentCount: Math.max(0, Number(group.documentCount) || 0),
    path: Array.isArray(group.path) ? group.path.map(cleanTitle).filter(Boolean) : []
  };
}

function normalizeRef(value = {}) {
  const kind = value.kind === "group" ? "group" : "capsule";
  const id = text(value.id);
  if (!id) return null;
  return {
    key: refKey(kind, id),
    kind,
    id,
    title: cleanTitle(value.title),
    ...(kind === "group" ? {
      description: text(value.description).slice(0, 240),
      memberCount: Math.max(0, Number(value.memberCount) || 0),
      documentCount: Math.max(0, Number(value.documentCount) || 0),
      path: Array.isArray(value.path) ? value.path.map(cleanTitle).filter(Boolean) : []
    } : {
      category: text(value.category) || null,
      type: text(value.type) || null,
      entityType: text(value.entityType) || "capsule",
      documentCount: Math.max(0, Number(value.documentCount) || 0),
      mediaKinds: unique(value.mediaKinds)
    }),
    capsuleIds: unique(value.capsuleIds || (kind === "capsule" ? [id] : [])),
    groupIds: unique(value.groupIds || (kind === "group" ? [id] : [])),
    sourceMessageId: text(value.sourceMessageId) || null,
    addedAt: text(value.addedAt) || null
  };
}

function emptyActiveCanvasContext() {
  return {schemaVersion: SCHEMA_VERSION, source: null, refs: [], capsules: [], pendingRemoved: [], updatedAt: null};
}

function normalizeActiveCanvasContext(value) {
  const source = value?.source && typeof value.source === "object" ? {
    projectJsonPath: text(value.source.projectJsonPath) || null,
    projectName: text(value.source.projectName) || null,
    revision: text(value.source.revision) || null
  } : null;
  const refs = [];
  const seen = new Set();
  for (const candidate of value?.refs || []) {
    const ref = normalizeRef(candidate);
    if (!ref || seen.has(ref.key)) continue;
    seen.add(ref.key);
    refs.push(ref);
  }
  const capsuleMap = new Map();
  for (const capsule of value?.capsules || []) {
    const metadata = capsuleMetadata(capsule);
    if (metadata.id) capsuleMap.set(metadata.id, metadata);
  }
  const pendingRemoved = [];
  const removedSeen = new Set();
  for (const candidate of value?.pendingRemoved || []) {
    const ref = normalizeRef(candidate);
    if (!ref || removedSeen.has(ref.key)) continue;
    removedSeen.add(ref.key);
    pendingRemoved.push({key: ref.key, kind: ref.kind, id: ref.id, title: ref.title});
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    source,
    refs,
    capsules: [...capsuleMap.values()],
    pendingRemoved,
    updatedAt: text(value?.updatedAt) || null
  };
}

function packageRefs(packageValue, {sourceMessageId = null, addedAt = null} = {}) {
  if (!packageValue) return {refs: [], capsules: []};
  const capsules = (packageValue.capsules || []).map(capsuleMetadata).filter(item => item.id);
  const capsuleById = new Map(capsules.map(item => [item.id, item]));
  const groups = Array.isArray(packageValue.groups) ? packageValue.groups : [];
  const refs = [];
  if (groups.length) {
    for (const raw of groups) {
      const group = groupMetadata(raw);
      if (!group.id) continue;
      const provenanceCapsules = capsules.filter(capsule => (packageValue.capsules || []).find(item => text(item?.id) === capsule.id)?.sourceGroups?.some(sourceGroup => text(sourceGroup?.id) === group.id)).map(capsule => capsule.id);
      const explicitMembers = unique(raw.memberCapsuleIds || raw.memberNodeIds);
      const capsuleIds = explicitMembers.length ? explicitMembers : provenanceCapsules.length ? provenanceCapsules : groups.length === 1 ? unique(packageValue.selection?.selectedCapsuleIds) : [];
      const groupIds = unique([raw.id, ...(raw.nestedGroupIds || [])]);
      refs.push(normalizeRef({...group, kind: "group", capsuleIds, groupIds, sourceMessageId, addedAt}));
    }
  } else {
    for (const id of unique(packageValue.selection?.selectedCapsuleIds || packageValue.selectedCapsuleIds)) {
      const capsule = capsuleById.get(id) || capsuleMetadata({id, title: id});
      refs.push(normalizeRef({...capsule, kind: "capsule", capsuleIds: [id], sourceMessageId, addedAt}));
    }
  }
  return {refs: refs.filter(Boolean), capsules};
}

function snapshotRefs(snapshot, options = {}) {
  if (!snapshot) return {refs: [], capsules: []};
  if (snapshot.selection || snapshot.capsules) return packageRefs(snapshot, options);
  const selected = new Set(unique(snapshot.selectedCapsuleIds));
  const nodes = (snapshot.nodes || []).filter(node => selected.has(text(node?.id)));
  const pseudoPackage = {
    selection: {selectedCapsuleIds: [...selected], selectedGroupIds: unique(snapshot.selectedGroupIds)},
    groups: snapshot.groups || [],
    capsules: nodes
  };
  return packageRefs(pseudoPackage, options);
}

function effectiveSelection(value) {
  const active = normalizeActiveCanvasContext(value);
  return {
    selectedCapsuleIds: unique(active.refs.flatMap(ref => ref.capsuleIds)),
    selectedGroupIds: unique(active.refs.flatMap(ref => ref.groupIds))
  };
}

function applyCanvasContextPackage(value, packageValue, {sourceMessageId = null, now = new Date().toISOString(), maxCapsules = DEFAULT_MAX_CAPSULES} = {}) {
  const active = normalizeActiveCanvasContext(value);
  const delta = packageRefs(packageValue, {sourceMessageId, addedAt: now});
  const map = new Map(active.refs.map(ref => [ref.key, ref]));
  const added = [];
  for (const ref of delta.refs) {
    if (!map.has(ref.key)) added.push(ref);
    map.set(ref.key, {...map.get(ref.key), ...ref});
  }
  const capsuleMap = new Map(active.capsules.map(item => [item.id, item]));
  for (const capsule of delta.capsules) capsuleMap.set(capsule.id, capsule);
  const addedKeys = new Set(delta.refs.map(ref => ref.key));
  const next = normalizeActiveCanvasContext({
    ...active,
    source: packageValue?.source ? {
      projectJsonPath: text(packageValue.source.projectJsonPath) || active.source?.projectJsonPath || null,
      projectName: text(packageValue.source.projectName) || active.source?.projectName || null,
      revision: text(packageValue.source.revision) || active.source?.revision || null
    } : active.source,
    refs: [...map.values()],
    capsules: [...capsuleMap.values()],
    pendingRemoved: active.pendingRemoved.filter(ref => !addedKeys.has(ref.key)),
    updatedAt: now
  });
  const selected = effectiveSelection(next);
  if (selected.selectedCapsuleIds.length > maxCapsules) {
    const error = new Error(`Canvas active context has ${selected.selectedCapsuleIds.length} capsules; maximum is ${maxCapsules}.`);
    error.code = "canvas_active_context_too_large";
    error.userMessage = `В активном контексте будет слишком много капсул: ${selected.selectedCapsuleIds.length}. Максимум: ${maxCapsules}. Удалите лишние капсулы.`;
    throw error;
  }
  return {context: next, added};
}

function removeActiveCanvasRef(value, kind, id, {now = new Date().toISOString()} = {}) {
  const active = normalizeActiveCanvasContext(value);
  const key = refKey(kind, id);
  const removed = active.refs.find(ref => ref.key === key) || null;
  if (!removed) return {context: active, removed: null};
  const refs = active.refs.filter(ref => ref.key !== key);
  const retainedCapsuleIds = new Set(refs.flatMap(ref => ref.capsuleIds));
  return {
    removed,
    context: normalizeActiveCanvasContext({
      ...active,
      refs,
      capsules: active.capsules.filter(capsule => retainedCapsuleIds.has(capsule.id)),
      pendingRemoved: [...active.pendingRemoved, {key, kind: removed.kind, id: removed.id, title: removed.title}],
      updatedAt: now
    })
  };
}

function clearActiveCanvasContext(value, {now = new Date().toISOString()} = {}) {
  const active = normalizeActiveCanvasContext(value);
  return normalizeActiveCanvasContext({
    ...emptyActiveCanvasContext(),
    source: active.source,
    capsules: [],
    pendingRemoved: [...active.pendingRemoved, ...active.refs.map(ref => ({key: ref.key, kind: ref.kind, id: ref.id, title: ref.title}))],
    updatedAt: now
  });
}

function consumePendingRemoved(value, {now = new Date().toISOString()} = {}) {
  const active = normalizeActiveCanvasContext(value);
  return normalizeActiveCanvasContext({...active, pendingRemoved: [], updatedAt: now});
}

function commitActiveCanvasContext(value, liveValue, {now = new Date().toISOString()} = {}) {
  let committed = normalizeActiveCanvasContext(value);
  const live = normalizeActiveCanvasContext(liveValue);
  for (const removed of live.pendingRemoved) committed = removeActiveCanvasRef(committed, removed.kind, removed.id, {now}).context;
  return consumePendingRemoved(committed, {now});
}

function toCanvasContextPackage(value) {
  const active = normalizeActiveCanvasContext(value);
  const selection = effectiveSelection(active);
  const visibleCapsuleIds = new Set(selection.selectedCapsuleIds);
  return {
    contextVersion: 4,
    source: {application: "Visual Structure Canvas", ...(active.source || {})},
    selection: {mode: active.refs.some(ref => ref.kind === "group") ? "groups" : "explicit", ...selection, includeAttachedMaterials: false},
    groups: active.refs.filter(ref => ref.kind === "group").map(ref => ({id: ref.id, title: ref.title, description: ref.description, path: ref.path, memberCapsuleIds: ref.capsuleIds, nestedGroupIds: ref.groupIds.filter(id => id !== ref.id), memberCount: ref.memberCount, documentCount: ref.documentCount})),
    capsules: active.capsules.filter(capsule => visibleCapsuleIds.has(capsule.id)),
    connections: [],
    groupConnections: [],
    materials: []
  };
}

function canvasContextDeltaPrompt(added = [], removed = []) {
  const compact = refs => refs.map(ref => ({kind: ref.kind, id: ref.id, title: ref.title}));
  if (!added.length && !removed.length) return "";
  return [
    "Visual Structure Canvas обновил активные ссылки этого чата. Это указатели, а не содержимое; читай объект инструментом Canvas только когда он нужен текущему запросу.",
    `<canvas-context-delta>${JSON.stringify({added: compact(added), removed: compact(removed)})}</canvas-context-delta>`
  ].join("\n");
}

function publicActiveCanvasContext(value, pendingQueueItems = []) {
  const active = normalizeActiveCanvasContext(value);
  const entries = active.refs.map(ref => ({...ref, status: "active", queueId: null}));
  const seen = new Set(entries.map(ref => ref.key));
  for (const item of pendingQueueItems || []) {
    const preview = snapshotRefs(item?.payload?.canvasContext, {addedAt: item?.createdAt || null});
    for (const ref of preview.refs) {
      if (seen.has(ref.key)) continue;
      seen.add(ref.key);
      entries.push({...ref, status: "pending", queueId: text(item?.id) || null});
    }
  }
  const projected = normalizeActiveCanvasContext({...active, refs: entries});
  const selection = effectiveSelection(projected);
  return {
    schemaVersion: SCHEMA_VERSION,
    entries,
    activeCount: active.refs.length,
    pendingCount: entries.filter(ref => ref.status === "pending").length,
    totalCount: entries.length,
    selectedCapsuleIds: selection.selectedCapsuleIds,
    selectedGroupIds: selection.selectedGroupIds,
    hasPendingRemoval: active.pendingRemoved.length > 0
  };
}

function removeRefFromSnapshot(snapshot, kind, id) {
  if (!snapshot) return null;
  const targetId = text(id);
  const next = JSON.parse(JSON.stringify(snapshot));
  if (kind === "group") {
    next.groups = (next.groups || []).filter(group => text(group?.id) !== targetId);
    const allowedGroups = new Set(unique((next.groups || []).flatMap(group => [group?.id, ...(group?.nestedGroupIds || [])])));
    next.selectedGroupIds = unique((next.selectedGroupIds || []).filter(groupId => allowedGroups.has(text(groupId))));
    if (next.selection) next.selection.selectedGroupIds = unique((next.selection.selectedGroupIds || []).filter(groupId => allowedGroups.has(text(groupId))));
    next.nodes = (next.nodes || []).filter(node => {
      const origins = unique((node?.sourceGroups || []).map(group => group?.id));
      return !origins.length || origins.some(groupId => allowedGroups.has(groupId));
    });
    const keptCapsules = new Set((next.nodes || next.capsules || []).map(node => text(node?.id)).filter(Boolean));
    next.selectedCapsuleIds = unique((next.selectedCapsuleIds || []).filter(capsuleId => keptCapsules.has(text(capsuleId))));
    if (next.selection) next.selection.selectedCapsuleIds = unique((next.selection.selectedCapsuleIds || []).filter(capsuleId => keptCapsules.has(text(capsuleId))));
  } else {
    next.selectedCapsuleIds = unique((next.selectedCapsuleIds || []).filter(capsuleId => text(capsuleId) !== targetId));
    if (next.selection) next.selection.selectedCapsuleIds = unique((next.selection.selectedCapsuleIds || []).filter(capsuleId => text(capsuleId) !== targetId));
    next.nodes = (next.nodes || []).filter(node => text(node?.id) !== targetId);
    next.capsules = (next.capsules || []).filter(node => text(node?.id) !== targetId);
  }
  const remaining = snapshotRefs(next).refs;
  return remaining.length ? next : null;
}

module.exports = {
  DEFAULT_MAX_CAPSULES,
  emptyActiveCanvasContext,
  normalizeActiveCanvasContext,
  applyCanvasContextPackage,
  removeActiveCanvasRef,
  clearActiveCanvasContext,
  consumePendingRemoved,
  commitActiveCanvasContext,
  effectiveSelection,
  toCanvasContextPackage,
  canvasContextDeltaPrompt,
  publicActiveCanvasContext,
  removeRefFromSnapshot,
  snapshotRefs
};
