"use strict";

const path = require("path");

const SAFE_TASK_SOURCE_PHASES = new Set(["discussion", "paused", "needs-attention"]);
const ACTIVE_TASK_PHASES = new Set(["analysis", "implementation", "step-verification", "named-verification", "final-verification", "waiting-overlap"]);

function clean(value) { return String(value || "").trim(); }
function itemId(...parts) { return parts.map(part => encodeURIComponent(clean(part))).join(":"); }
function sourceTitle(source) {
  const explicit = clean(source?.displayName || source?.name || source?.title);
  if (explicit) return explicit;
  const value = clean(source?.locator?.value);
  if (source?.kind === "file") return path.basename(value) || "Файл";
  if (source?.kind === "document") return source?.metadata?.displayName || value || "Документ";
  if (source?.kind === "capsule") return source?.metadata?.title || `Капсула ${value}`;
  if (source?.kind === "group") return source?.metadata?.title || `Группа ${value}`;
  if (source?.kind === "url") return value || "Ссылка";
  return value || "Материал";
}
function kindIcon(kind) { return kind === "image" ? "▧" : kind === "group" ? "▣" : kind === "capsule" || kind === "canvas" ? "◈" : kind === "url" ? "↗" : kind === "document" ? "▤" : "▤"; }
function withLock(item, locked, reason) {
  return {...item, removable:Boolean(item.removable && !locked), blockedReason:locked ? reason : (item.blockedReason || null)};
}
function counts(items) {
  const result = {all:items.length, draft:0, chat:0, task:0, canvas:0, queue:0};
  for (const item of items) for (const scope of item.scopes || []) if (Object.prototype.hasOwnProperty.call(result, scope)) result[scope] += 1;
  return result;
}

function projectOrdinaryMaterialLibrary({threadId = null, attachments = [], threadMaterials = [], activeCanvasContext = null, implementationContext = null, pendingMessages = [], busy = false} = {}) {
  const items = [];
  for (const document of implementationContext?.documents || []) items.push({
    materialId:itemId("implementation", implementationContext.packageId, document.relativePath), owner:"implementation", ownerId:document.relativePath, title:document.relativePath,
    kind:"document", icon:document.canonical ? "◆" : "◇", scopes:["chat"], badges:["Idea Architect", "чат"],
    detail:document.purpose || "Технический документ", lifetime:"До handoff; затем источник задачи", openable:Boolean(document.openPath), removable:false,
    blockedReason:"Проверенный пакет Idea Architect изменяется только через новый пакет."
  });
  for (const attachment of attachments || []) items.push({
    materialId:itemId("draft", attachment.id), owner:"draft", ownerId:attachment.id, title:attachment.name || "Файл", kind:attachment.kind || "file", icon:kindIcon(attachment.kind),
    scopes:["draft"], badges:["к отправке"], detail:attachment.kind || "вложение", lifetime:"До отправки", openable:Boolean(attachment.openPath), removable:true
  });
  for (const record of threadMaterials || []) {
    if (record.excludedAt) continue;
    items.push({materialId:itemId("chat", threadId, record.materialId || record.id), owner:"chat", ownerId:record.materialId || record.id, messageId:record.messageId || null,
      title:record.name || "Материал", kind:record.kind || "file", icon:kindIcon(record.kind), scopes:["chat"], badges:["чат", "handoff"],
      detail:[record.available===false?`недоступно: ${record.unavailableReason||"источник не найден"}`:(record.delivery === "embedded_copy" ? "материализован" : "живая ссылка"), record.origin].filter(Boolean).join(" · "), lifetime:"До удаления чата или исключения из handoff", openable:record.available!==false&&Boolean(record.sourcePath || record.documentId), removable:true});
  }
  for (const queued of pendingMessages || []) for (const attachment of queued.attachments || []) items.push({
    materialId:itemId("queue", queued.id, attachment.id), owner:"queue", ownerId:attachment.id, queueId:queued.id, title:attachment.name || "Файл", kind:attachment.kind || "file", icon:kindIcon(attachment.kind),
    scopes:["queue"], badges:["очередь"], detail:queued.delivering ? "отправляется" : "ожидает отправки", lifetime:"До отправки сообщения очереди", openable:Boolean(attachment.openPath), removable:false,
    blockedReason:queued.delivering ? "Сообщение уже отправляется." : "Материалы очереди изменяются через карточку сообщения."
  });
  for (const entry of activeCanvasContext?.entries || []) items.push({
    materialId:itemId("canvas", entry.kind, entry.id, entry.queueId || "active"), owner:"canvas", ownerId:entry.id, queueId:entry.queueId || null,
    title:entry.title || entry.id, kind:entry.kind, icon:kindIcon(entry.kind), scopes:[entry.status === "pending" ? "queue" : "draft", "canvas"], badges:["Canvas", entry.status === "pending" ? "очередь" : "к отправке"],
    detail:[entry.kind === "group" ? "группа" : "капсула", entry.memberCount ? `капсул: ${entry.memberCount}` : null, entry.documentCount ? `документов: ${entry.documentCount}` : null].filter(Boolean).join(" · "),
    lifetime:entry.status === "pending" ? "До отправки сообщения очереди" : "Активный контекст текущего чата", openable:true, removable:entry.status !== "pending"
  });
  const lockedReason = "Дождитесь завершения ответа: во время генерации материалы доступны только для просмотра.";
  const projected = items.map(item => withLock(item, busy, lockedReason));
  return {schemaVersion:1, mode:"ordinary", ownerId:threadId, busy:Boolean(busy), mutationLocked:Boolean(busy), mutationLockReason:busy ? lockedReason : null, items:projected, counts:counts(projected)};
}

function projectTaskMaterialLibrary(task = {}) {
  const busy = Boolean(task.activeTurnId || ACTIVE_TASK_PHASES.has(task.phase));
  const phaseAllowsMutation = SAFE_TASK_SOURCE_PHASES.has(task.phase);
  const items = (task.sources || []).filter(source => source.active !== false && !source.removedAt).map(source => {
    const canvas = source.kind === "capsule" || source.kind === "group" || source.kind === "canvas";
    const required = source.role === "required";
    const canRemove = !busy && phaseAllowsMutation;
    return {
      materialId:itemId("task", task.id || task.taskId, "source", source.sourceId), owner:"task", ownerId:source.sourceId,
      title:sourceTitle(source), kind:source.kind, icon:kindIcon(source.kind), scopes:["task", ...(canvas ? ["canvas"] : [])],
      badges:["задача", ...(required ? ["обязательный"] : []), ...(canvas ? ["Canvas"] : [])],
      detail:[source.locator?.scheme, source.unresolvedReason ? `недоступно: ${source.unresolvedReason}` : "доступен по ссылке"].filter(Boolean).join(" · "),
      lifetime:"Вся текущая задача", openable:["file", "document"].includes(source.kind) && !source.unresolvedReason,
      removable:canRemove, requiresConfirmation:required,
      blockedReason:busy ? "Дождитесь завершения активной части Умной памяти." : !phaseAllowsMutation ? "Источники можно менять в обсуждении, на паузе или когда задача требует внимания." : null
    };
  });
  return {schemaVersion:1, mode:"managed", ownerId:task.id || task.taskId || null, busy, mutationLocked:busy || !phaseAllowsMutation, mutationLockReason:busy ? "Дождитесь завершения активной части Умной памяти." : !phaseAllowsMutation ? "В этой фазе источники доступны только для просмотра." : null, items, counts:counts(items)};
}

module.exports = {SAFE_TASK_SOURCE_PHASES, ACTIVE_TASK_PHASES, itemId, projectOrdinaryMaterialLibrary, projectTaskMaterialLibrary};
