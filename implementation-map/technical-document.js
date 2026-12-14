"use strict";

// The template is deliberately independent of the model adapter and Canvas writer.
// Only validated canonical outline data may reach this module.
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const RELATION_LABELS = Object.freeze({
  contains: "Содержит",
  "depends-on": "Зависит от",
  calls: "Вызывает",
  publishes: "Публикует",
  consumes: "Использует",
  "coordinates-with": "Координируется с"
});

function requireText(value, label, maxLength, {singleLine = false, trimStable = false} = {}) {
  if (typeof value !== "string" || !value || value.length > maxLength || value !== value.normalize("NFC") || !value.trim() || (trimStable && value !== value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) || (singleLine && /[\r\n]/u.test(value))) {
    throw new TypeError(`Invalid ${label}.`);
  }
  return value;
}

function requireTitle(value, label = "title") {
  requireText(value, label, 640, {singleLine: true, trimStable: true});
  if ([...value].length > 160) throw new TypeError(`Invalid ${label}.`);
  return value;
}

function escapeMarkdown(value) {
  return value.replace(/\r\n?/gu, "\n").replace(/\\/gu, "\\\\").replace(/([`*_{}\[\]()#+.!>|~&<-])/gu, "\\$1");
}

function inlineCode(value) {
  const longest = Math.max(0, ...[...value.matchAll(/`+/gu)].map(match => match[0].length));
  const fence = "`".repeat(longest + 1);
  const padded = value.startsWith("`") || value.endsWith("`") || value.includes("  ");
  return `${fence}${padded ? " " : ""}${value}${padded ? " " : ""}${fence}`;
}

function technicalRelationLine(kind, targetTitle) {
  const label = RELATION_LABELS[kind];
  if (!label) throw new TypeError("Invalid relation kind.");
  return `- **${label}:** ${escapeMarkdown(requireTitle(targetTitle, "relation target title"))}`;
}

function requireList(value, label, {min = 0, max = 64, itemMax = 1000} = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw new TypeError(`Invalid ${label}.`);
  value.forEach((item, index) => requireText(item, `${label}[${index}]`, itemMax));
  return value;
}

function requireEvidence(ref) {
  if (!ref || typeof ref !== "object" || Array.isArray(ref)) throw new TypeError("Invalid evidence.");
  const path = requireText(ref.path, "evidence path", 1024, {singleLine: true});
  if (Buffer.byteLength(path, "utf8") > 1024 || path.includes("\\") || path.startsWith("/") || /^[A-Za-z]:/u.test(path) || path.split("/").some(part => !part || part === "." || part === "..")) throw new TypeError("Invalid evidence path.");
  for (const key of ["moduleId", "symbolId"]) if (ref[key] !== null && ref[key] !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(ref[key])) throw new TypeError(`Invalid ${key}.`);
  if (!/^[a-f0-9]{64}$/u.test(ref.digest)) throw new TypeError("Invalid evidence digest.");
  return ref;
}

function evidenceKey(ref) {
  return [ref.path, ref.moduleId || "", ref.symbolId || ""].join("\0");
}

function renderTechnicalDocument(mechanism, {mechanisms = [], relations = []} = {}) {
  if (!mechanism || typeof mechanism !== "object" || Array.isArray(mechanism)) throw new TypeError("Invalid mechanism.");
  const title = requireTitle(mechanism.title);
  requireText(mechanism.purpose, "purpose", 4000);
  requireList(mechanism.behavior, "behavior", {min: 1});
  requireList(mechanism.boundaries, "boundaries", {min: 1});
  if (!Array.isArray(mechanism.parts) || mechanism.parts.length > 64) throw new TypeError("Invalid parts.");
  for (const part of mechanism.parts) {
    requireTitle(part?.title, "part title");
    requireText(part?.summary, "part summary", 2000);
  }
  if (!Array.isArray(mechanism.evidence) || mechanism.evidence.length < 1 || mechanism.evidence.length > 64) throw new TypeError("Invalid evidence.");
  const evidence = mechanism.evidence.map(requireEvidence).sort((a, b) => evidenceKey(a) < evidenceKey(b) ? -1 : evidenceKey(a) > evidenceKey(b) ? 1 : 0);
  if (new Set(evidence.map(evidenceKey)).size !== evidence.length) throw new TypeError("Duplicate evidence.");
  if (!Array.isArray(relations) || relations.length > 256) throw new TypeError("Invalid relations.");
  const targets = new Map(mechanisms.map(item => [item.localId, item]));
  if (targets.size !== mechanisms.length) throw new TypeError("Duplicate mechanism key.");
  const lines = [
    `# ${escapeMarkdown(title)}`, "",
    "## Назначение", escapeMarkdown(mechanism.purpose), "",
    "## Поведение", ...mechanism.behavior.map(item => `- ${escapeMarkdown(item)}`), "",
    "## Границы", ...mechanism.boundaries.map(item => `- ${escapeMarkdown(item)}`), ""
  ];
  if (mechanism.parts.length) {
    lines.push("## Состав");
    for (const part of mechanism.parts) lines.push(`### ${escapeMarkdown(part.title)}`, escapeMarkdown(part.summary), "");
  }
  if (relations.length) {
    lines.push("## Связи");
    for (const relation of relations) {
      const label = RELATION_LABELS[relation?.kind];
      const target = targets.get(relation?.toLocalId);
      if (!label || !target || relation.fromLocalId !== mechanism.localId) throw new TypeError("Invalid relation target.");
      lines.push(`- **${label}:** ${escapeMarkdown(requireTitle(target.title, "relation target title"))}`);
    }
    lines.push("");
  }
  lines.push("## Основания в коде");
  for (const ref of evidence) {
    const locator = [ref.moduleId, ref.symbolId].filter(Boolean).map(item => escapeMarkdown(item)).join(" / ");
    lines.push(`- ${inlineCode(ref.path)}${locator ? ` · ${locator}` : ""}`);
  }
  lines.push("");
  const markdown = lines.join("\n");
  if (Buffer.byteLength(markdown, "utf8") > MAX_DOCUMENT_BYTES) throw new RangeError("Technical document exceeds 2 MiB.");
  return markdown;
}

function assertTechnicalHeading(displayTitle, markdown) {
  const expected = `# ${escapeMarkdown(requireTitle(displayTitle))}`;
  if (typeof markdown !== "string" || markdown.split("\n", 1)[0] !== expected) throw new TypeError("Technical document title differs from displayTitle.");
}

module.exports = {renderTechnicalDocument, assertTechnicalHeading, technicalRelationLine};
