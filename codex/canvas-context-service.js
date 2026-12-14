const path = require("path");
const config = require("./canvas-context-config");
const {userError} = require("./errors");

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".ogg", ".m4a", ".flac", ".aac"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".avi", ".mkv", ".m4v"]);
const TEXT_EXTENSIONS = new Set([".md", ".txt", ".json", ".jsonl", ".csv", ".tsv", ".xml", ".yaml", ".yml", ".js", ".ts", ".tsx", ".jsx", ".css", ".html", ".py", ".cs", ".cpp", ".h"]);
const text = value => typeof value === "string" ? value.trim() : "";
const unique = values => [...new Set((values || []).map(value => String(value || "").trim()).filter(Boolean))];

function attachmentKind(asset) {
  const extension = path.extname(text(asset?.name) || text(asset?.relativePath) || text(asset?.sourcePath)).toLowerCase();
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (TEXT_EXTENSIONS.has(extension)) return "text";
  if (extension === ".pdf") return "pdf";
  return text(asset?.kind) || text(asset?.type) || "file";
}

function capsulePointer(node) {
  if (!node || !text(node.id)) return null;
  const capsule = {id: String(node.id), title: text(node.title) || "Без названия"};
  for (const field of ["type", "category"]) if (text(node[field])) capsule[field] = text(node[field]);
  const attachments = Array.isArray(node.attachments) ? node.attachments : [];
  capsule.entityType = node.fileCapsule || node.fileTemplate || attachments.length ? "file-capsule" : node.textCard ? "text-card" : "capsule";
  capsule.documentCount = attachments.length;
  capsule.mediaKinds = unique(attachments.map(attachmentKind));
  if (Array.isArray(node.sourceGroups) && node.sourceGroups.length) capsule.sourceGroups = node.sourceGroups.map(group => ({
    id: String(group.id), title: text(group.title) || "Без названия", path: Array.isArray(group.path) ? group.path.map(text).filter(Boolean) : []
  }));
  return capsule;
}

function groupPointer(group) {
  if (!group || !text(group.id) || !text(group.title) || !text(group.description)) return null;
  return {
    id: String(group.id), title: text(group.title),
    description: text(group.description).replace(/[\r\n\t]+/gu, " ").replace(/\s+/gu, " ").slice(0, 240),
    parentGroupId: text(group.parentGroupId) || null,
    path: Array.isArray(group.path) ? group.path.map(text).filter(Boolean) : [text(group.title)],
    memberCapsuleIds: unique(group.memberCapsuleIds || group.memberNodeIds),
    nestedGroupIds: unique(group.nestedGroupIds),
    memberCount: unique(group.memberCapsuleIds || group.memberNodeIds).length,
    documentCount: Math.max(0, Number(group.documentCount) || 0)
  };
}

function normalizeMaterial(asset, owner, sourcePath) {
  const name = text(asset?.name) || path.basename(text(asset?.relativePath)) || "Файл";
  const extension = path.extname(name).toLowerCase();
  const kind = IMAGE_EXTENSIONS.has(extension) ? "image" : asset?.kind || asset?.type || "other";
  return {
    id: text(asset?.id) || `${owner.id}:${asset?.relativePath || name}`,
    ownerCapsuleId: owner.id,
    ownerCapsuleTitle: owner.title,
    ...(owner.sourceGroups?.length ? {sourceGroups: owner.sourceGroups} : {}),
    name,
    relativePath: text(asset?.projectCopyPath) || text(asset?.relativePath) || name,
    extension,
    kind,
    size: Number.isFinite(Number(asset?.size)) ? Number(asset.size) : undefined,
    sourcePath: text(sourcePath || asset?.sourcePath)
  };
}

function materialKey(item) { return `${item.ownerCapsuleId}:${item.id}`; }
function normalizedMaterialPath(value) {
  const source = text(value);
  if (!source) return "";
  return path.normalize(source).replace(/\\/g, "/").toLowerCase();
}

class CanvasContextService {
  constructor({limits = config, projectJsonPathProvider = null} = {}) {
    this.limits = {...config, ...limits};
    this.projectJsonPathProvider = typeof projectJsonPathProvider === "function" ? projectJsonPathProvider : null;
  }

  build(snapshot = {}) {
    const warnings = [], nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : [], selectedIds = [...new Set((snapshot.selectedCapsuleIds || []).map(String))];
    if (selectedIds.length > this.limits.maxCapsules) throw userError("canvas_context_too_large",`Выбрано слишком много капсул: ${selectedIds.length}. Максимум: ${this.limits.maxCapsules}.`,"Canvas context capsule limit exceeded.",true,{key:"codex.error.canvas_context_too_large.26f163b3b498",args:{count:selectedIds.length,maximum:this.limits.maxCapsules}});
    const byId = new Map(nodes.map(node => [String(node?.id || ""), node]));
    const capsules = [];
    for (const selectedId of selectedIds) {
      const capsule = capsulePointer(byId.get(selectedId));
      if (capsule) capsules.push(capsule); else warnings.push(`Выбранная капсула ${selectedId} больше не существует и не была отправлена.`);
    }
    const selected = new Set(capsules.map(item => item.id));
    const sourceGroups=Array.isArray(snapshot.groups)?snapshot.groups:[];
    const groups = sourceGroups.map(groupPointer).filter(Boolean);
    const allowedGroupIds=[...new Set(sourceGroups.flatMap(group=>[group?.id,...(group?.nestedGroupIds||[])]).map(String).filter(Boolean))];
    const selectedGroupIds = new Set(allowedGroupIds);
    const titleById = new Map(capsules.map(item => [item.id, item.title]));
    const connections = (Array.isArray(snapshot.connections) ? snapshot.connections : [])
      .filter(link => selected.has(String(link?.from)) && selected.has(String(link?.to)))
      .map(link => ({fromCapsuleId: String(link.from), fromTitle: titleById.get(String(link.from)), toCapsuleId: String(link.to), toTitle: titleById.get(String(link.to))}));
    const packageValue = {
      contextVersion: 4,
      source: {
        application: "Visual Structure Canvas",
        projectJsonPath: text(snapshot.projectJsonPath) || text(this.projectJsonPathProvider?.(snapshot.projectRoot)) || "canvas/capsules.json",
        ...(text(snapshot.projectName) ? {projectName: text(snapshot.projectName)} : {}),
        ...(text(snapshot.revision) ? {revision:text(snapshot.revision)} : {})
      },
      selection: {mode: groups.length ? "groups" : "explicit", selectedGroupIds: allowedGroupIds, selectedCapsuleIds: capsules.map(item => item.id), includeAttachedMaterials: Boolean(snapshot.includeAttachedMaterials)},
      groups, capsules, connections,
      groupConnections: (Array.isArray(snapshot.groupConnections) ? snapshot.groupConnections : [])
        .filter(link => selectedGroupIds.has(String(link?.fromGroupId)) || selectedGroupIds.has(String(link?.toGroupId)))
        .map(link => ({fromGroupId:String(link.fromGroupId),fromTitle:text(link.fromTitle)||undefined,toGroupId:String(link.toGroupId),toTitle:text(link.toTitle)||undefined,...(text(link.label)?{label:text(link.label)}:{})})),
      materials: []
    };
    const jsonBytes = Buffer.byteLength(JSON.stringify(packageValue), "utf8");
    if (jsonBytes > this.limits.maxJsonBytes) throw userError("canvas_context_too_large", "Выбранный контекст слишком большой для одного сообщения. Уменьшите выбор капсул.", `Canvas context is ${jsonBytes} bytes.`);
    return {package: packageValue, materialCandidates: [], warnings};
  }

  prompt(packageValue) {
    if (!packageValue?.capsules?.length && !packageValue?.groups?.length) return "";
    return [
      "Ниже передан указатель на контекст, явно выбранный пользователем в Visual Structure Canvas.",
      "Это компактный манифест текущего выбора. При полном или рабочем доступе выбор подсказывает цель, но не ограничивает доступ к проекту; в режиме без доступа инструменты чтения видят только явно прикреплённые объекты.",
      "Выбор на полотне подсказывает, о каких объектах говорит пользователь. Для поиска, чтения и изменения объектов используй доступные Canvas-инструменты; для остальных задач используй обычные возможности Codex согласно выбранному режиму доступа.",
      "Для деталей капсулы или группы используй read_canvas_entity. Для документа файл-капсулы используй read_canvas_document.",
      "Указатель контекста Visual Structure Canvas (JSON):",
      JSON.stringify(packageValue, null, 2)
    ].join("\n\n");
  }
}

module.exports = {CanvasContextService, IMAGE_EXTENSIONS, materialKey, normalizedMaterialPath};
