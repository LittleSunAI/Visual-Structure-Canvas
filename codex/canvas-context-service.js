const path = require("path");
const config = require("./canvas-context-config");
const {userError} = require("./errors");

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const text = value => typeof value === "string" ? value.trim() : "";

function structuredData(node, warnings) {
  const value = node?.jsonRaw;
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") return clone(value);
  try { return JSON.parse(value); }
  catch (_) { warnings.push(`В капсуле «${text(node.title) || node.id}» повреждены структурированные данные и они не были отправлены.`); return undefined; }
}

function normalizeCapsule(node, warnings) {
  if (!node || !text(node.id)) return null;
  const capsule = {id: String(node.id), title: text(node.title) || "Без названия"};
  for (const field of ["type", "category", "description"]) if (text(node[field])) capsule[field] = text(node[field]);
  if (Array.isArray(node.details) && node.details.length) capsule.details = clone(node.details);
  const data = structuredData(node, warnings); if (data !== undefined) capsule.structuredData = data;
  return capsule;
}

function normalizeMaterial(asset, owner, sourcePath) {
  const name = text(asset?.name) || path.basename(text(asset?.relativePath)) || "Файл";
  const extension = path.extname(name).toLowerCase();
  const kind = IMAGE_EXTENSIONS.has(extension) ? "image" : asset?.kind || asset?.type || "other";
  return {
    id: text(asset?.id) || `${owner.id}:${asset?.relativePath || name}`,
    ownerCapsuleId: owner.id,
    ownerCapsuleTitle: owner.title,
    name,
    relativePath: text(asset?.projectCopyPath) || text(asset?.relativePath) || name,
    extension,
    kind,
    size: Number.isFinite(Number(asset?.size)) ? Number(asset.size) : undefined,
    sourcePath: text(sourcePath || asset?.sourcePath)
  };
}

function materialKey(item) { return `${item.ownerCapsuleId}:${item.id}`; }

class CanvasContextService {
  constructor({limits = config} = {}) { this.limits = {...config, ...limits}; }

  build(snapshot = {}) {
    const warnings = [], nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : [], selectedIds = [...new Set((snapshot.selectedCapsuleIds || []).map(String))];
    if (selectedIds.length > this.limits.maxCapsules) throw userError("canvas_context_too_large", `Выбрано слишком много капсул: ${selectedIds.length}. Максимум: ${this.limits.maxCapsules}.`, "Canvas context capsule limit exceeded.");
    const byId = new Map(nodes.map(node => [String(node?.id || ""), node]));
    const capsules = [];
    for (const selectedId of selectedIds) {
      const capsule = normalizeCapsule(byId.get(selectedId), warnings);
      if (capsule) capsules.push(capsule); else warnings.push(`Выбранная капсула ${selectedId} больше не существует и не была отправлена.`);
    }
    const selected = new Set(capsules.map(item => item.id));
    const titleById = new Map(capsules.map(item => [item.id, item.title]));
    const connections = (Array.isArray(snapshot.connections) ? snapshot.connections : [])
      .filter(link => selected.has(String(link?.from)) && selected.has(String(link?.to)))
      .map(link => ({fromCapsuleId: String(link.from), fromTitle: titleById.get(String(link.from)), toCapsuleId: String(link.to), toTitle: titleById.get(String(link.to))}));
    const packageValue = {
      contextVersion: 1,
      source: {application: "Visual Structure Canvas", ...(text(snapshot.projectName) ? {projectName: text(snapshot.projectName)} : {})},
      selection: {mode: "explicit", selectedCapsuleIds: capsules.map(item => item.id), includeAttachedMaterials: Boolean(snapshot.includeAttachedMaterials)},
      capsules, connections, materials: []
    };
    const jsonBytes = Buffer.byteLength(JSON.stringify(packageValue), "utf8");
    if (jsonBytes > this.limits.maxJsonBytes) throw userError("canvas_context_too_large", "Выбранный контекст слишком большой для одного сообщения. Уменьшите выбор капсул.", `Canvas context is ${jsonBytes} bytes.`);
    let materialCandidates = [];
    if (snapshot.includeAttachedMaterials) {
      const excluded = new Set((snapshot.excludedMaterialKeys || []).map(String)), materials = [], seen = new Set();
      for (const capsule of capsules) {
        const sourceNode = byId.get(capsule.id);
        for (const asset of sourceNode?.attachments || []) {
          const material = normalizeMaterial(asset, capsule, asset.sourcePath);
          if (excluded.has(materialKey(material))) continue;
          const dedupeKey = material.sourcePath ? material.sourcePath.toLowerCase() : `${material.ownerCapsuleId}:${material.relativePath}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey); materials.push(material);
        }
      }
      if (materials.length > this.limits.maxMaterials) throw userError("canvas_material_limit", `Выбрано материалов: ${materials.length}. Максимум: ${this.limits.maxMaterials}.`, "Canvas material count limit exceeded.");
      const images = materials.filter(item => item.kind === "image");
      if (images.length > this.limits.maxImages) throw userError("canvas_image_limit", `Выбрано изображений: ${images.length}. Максимум: ${this.limits.maxImages}.`, "Canvas image count limit exceeded.");
      materialCandidates = materials;
      packageValue.materials = materials.map(({sourcePath, ...material}) => material);
    }
    return {package: packageValue, materialCandidates, warnings};
  }

  prompt(packageValue) {
    if (!packageValue?.capsules?.length) return "";
    return [
      "Ниже передан контекст, явно выбранный пользователем в Visual Structure Canvas.",
      "Основная область задачи — только перечисленные капсулы. Не добавляй невыбранные капсулы по связям и не считай их частью задачи.",
      "Связи описывают только отношения между уже выбранными элементами.",
      "Контекст Visual Structure Canvas (JSON):",
      JSON.stringify(packageValue, null, 2)
    ].join("\n\n");
  }
}

module.exports = {CanvasContextService, IMAGE_EXTENSIONS, materialKey};
