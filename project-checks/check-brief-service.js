"use strict";

const {canonicalHash} = require("./domain");

const SECTION_ORDER = [
  ["Цель", "goal"],
  ["Особое внимание", "attention"],
  ["Не проверять", "exclude"],
  ["Допустимое поведение", "normalBehavior"],
  ["Защищённые области", "protectedPaths"],
  ["Необходимые материалы", "requiredMaterials"],
  ["Ожидаемые доказательства", "expectedEvidence"],
  ["Дополнительные инструкции", "additionalInstructions"],
  ["Принятые предположения", "assumptions"]
];

const clean = value => String(value || "").trim();
const list = value => [...new Set((Array.isArray(value) ? value : clean(value).split(/\r?\n/u)).map(item => clean(item).replace(/^[-*]\s+/u, "")).filter(Boolean))];

function renderBrief(value = {}) {
  const lines = ["# Задание проверки", ""];
  for (const [title, key] of SECTION_ORDER) {
    lines.push(`## ${title}`, "");
    const values = key === "goal" ? [clean(value[key])] : list(value[key]);
    lines.push(...(values.filter(Boolean).length ? values.filter(Boolean).map(item => `- ${item}`) : ["- Не задано"]), "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function initialBrief(session) {
  return renderBrief({
    goal:session.setup?.goal || session.instruction,
    attention:[session.setup?.comments].filter(Boolean),
    exclude:session.setup?.exclusions || [],
    protectedPaths:session.setup?.protectedPaths || [],
    requiredMaterials:session.setup?.attachments || [],
    expectedEvidence:["Находки должны ссылаться на фактические файлы, строки или наблюдения."],
    additionalInstructions:[session.instruction]
  });
}

function normalizeBriefMarkdown(value) {
  const markdown = String(value ?? "");
  if (!markdown.trim()) throw Object.assign(new Error("Задание проверки пустое."), {code:"INVALID_CHECK_BRIEF"});
  if (markdown.length > 120000) throw Object.assign(new Error("CHECK_BRIEF.md is too large."), {code:"INVALID_CHECK_BRIEF"});
  return `${markdown.trimEnd()}\n`;
}

function canonicalizeBriefMarkdown(value,fallback=""){
  const markdown=normalizeBriefMarkdown(value),base=String(fallback||"").trimEnd();
  // A full document is stored as written. A short conversational addition
  // keeps the existing task and constraints rather than replacing them.
  if(base&&!/^\s*#{1,6}\s+/mu.test(markdown)){
    if(base.includes(markdown.trimEnd()))return normalizeBriefMarkdown(base);
    return normalizeBriefMarkdown(`${base}\n\n${markdown}`);
  }
  return markdown;
}

function setupSnapshot(session) {
  const value = {
    schemaVersion:"ProjectCheckSetup.v2",
    mode:session.mode,
    scopeStrategy:session.scopeStrategy || "whole",
    requestedScope:{kind:session.scope.kind, capsuleIds:session.scope.capsuleIds || [], groupIds:session.scope.groupIds || [], canvasHash:session.scope.canvasSnapshot?.hash || null},
    checkerIds:(session.checkerSnapshots || []).map(item => item.checkerId),
    totalPasses:session.quickSeries?.totalPasses ?? null,
    reviewPolicyDefault:session.reviewPolicyDefault || "automatic",
    participationMode:session.setup?.participationMode || "collaborative",
    permissionMode:session.setup?.permissionMode || "review-required",
    roleProfiles:session.setup?.roleProfiles || {},
    fixSpecifications:{enabled:Number(session.fixSpecificationVersion||0)===1,consistencyEnabled:session.setup?.specConsistencyEnabled===true},
    protectedPaths:session.setup?.protectedPaths || [],
    allowedMethods:session.setup?.allowedMethods || [],
    finalChecksEnabled:session.setup?.finalChecksEnabled !== false
  };
  return {...value, hash:canonicalHash(value)};
}

class CheckBriefService {
  create(session) {
    const markdown = initialBrief(session);
    return {schemaVersion:"CheckBrief.v1", revision:1, state:"draft", markdown, hash:canonicalHash(markdown), updatedAt:new Date().toISOString()};
  }
  revise(current, markdown, {author = "advisor", at = new Date().toISOString()} = {}) {
    const normalized = canonicalizeBriefMarkdown(markdown,current?.markdown||"");
    if (current?.state === "frozen") throw Object.assign(new Error("The check brief is frozen for the current pass."), {code:"CHECK_BRIEF_FROZEN"});
    if (current?.hash === canonicalHash(normalized)) return current;
    return {schemaVersion:"CheckBrief.v1", revision:Number(current?.revision || 0) + 1, state:"draft", markdown:normalized, hash:canonicalHash(normalized), author:String(author), updatedAt:at};
  }
  freeze(current, {at = new Date().toISOString()} = {}) {
    if (!current) throw Object.assign(new Error("Check brief is unavailable."), {code:"CHECK_BRIEF_MISSING"});
    const markdown = normalizeBriefMarkdown(current.markdown);
    return {...current, markdown, hash:canonicalHash(markdown), state:"frozen", frozenAt:at};
  }
  setup(session) { return setupSnapshot(session); }
}

module.exports = {CheckBriefService, SECTION_ORDER, renderBrief, initialBrief, normalizeBriefMarkdown, canonicalizeBriefMarkdown, setupSnapshot};
