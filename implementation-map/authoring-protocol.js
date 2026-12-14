"use strict";

const {validateAuthoredMarkdown} = require("./markdown-safety");

function fail(code, detail = "") {
  const error = new Error(detail || code);
  error.code = code;
  throw error;
}

function jsonAnswer(text) {
  if (typeof text !== "string") fail("INVALID_MODEL_OUTPUT");
  let source = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/iu.exec(source);
  if (fenced) source = fenced[1].trim();
  try {
    const value = JSON.parse(source);
    if (!value || typeof value !== "object" || Array.isArray(value)) fail("INVALID_MODEL_OUTPUT");
    return value;
  } catch { fail("INVALID_MODEL_OUTPUT"); }
}

function shortText(value, label, maximum = 2000) {
  if (typeof value !== "string") fail("INVALID_MODEL_OUTPUT", `Invalid ${label}.`);
  const normalized = value.trim().normalize("NFC");
  if (!normalized || /[\u0000-\u001f\u007f]/u.test(normalized) ||
      [...normalized].length > maximum) fail("INVALID_MODEL_OUTPUT", `Invalid ${label}.`);
  return normalized;
}

function parseOutline(text) {
  const raw = jsonAnswer(text);
  if (!Array.isArray(raw.capsules)) fail("INVALID_MODEL_OUTPUT");
  const keys = new Set();
  const capsules = raw.capsules.map(item => {
    if (!item || typeof item !== "object" || !/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(item.key || "") ||
        keys.has(item.key)) fail("INVALID_MODEL_OUTPUT");
    keys.add(item.key);
    return {key: item.key, title: shortText(item.title, "title", 160), scope: shortText(item.scope, "scope")};
  });
  if (raw.relations !== undefined && !Array.isArray(raw.relations)) fail("INVALID_MODEL_OUTPUT");
  const relations = [], seenRelations = new Set();
  for (const item of raw.relations || []) {
    if (!item || !keys.has(item.from) || !keys.has(item.to) || item.from === item.to)
      fail("INVALID_MODEL_OUTPUT");
    const relation = {from: item.from, to: item.to, label: shortText(item.label, "relation", 160)};
    const key = JSON.stringify([relation.from, relation.to, relation.label]);
    if (!seenRelations.has(key)) { seenRelations.add(key); relations.push(relation); }
  }
  return {capsules, relations};
}

function parseChapters(text) {
  const raw = jsonAnswer(text);
  if (!Array.isArray(raw.chapters) || !raw.chapters.length) fail("INVALID_MODEL_OUTPUT");
  return {chapters: raw.chapters.map(item => ({
    title: shortText(item?.title, "chapter title"),
    includes: shortText(item?.includes, "chapter scope")
  }))};
}

function parseVerdict(text) {
  const raw = jsonAnswer(text);
  if (raw.verdict === "pass") return {verdict: "pass", issues: []};
  if (raw.verdict !== "revise" || !Array.isArray(raw.issues) || !raw.issues.length)
    fail("INVALID_MODEL_OUTPUT");
  return {verdict: "revise", issues: raw.issues.map(item => shortText(item, "issue"))};
}

function parseDocument(text, {title, hasPrevious = false} = {}) {
  if (typeof text !== "string") fail("INVALID_MODEL_OUTPUT");
  let source = text.trim();
  const fenced = /^```(?:markdown|md)?[\t ]*\r?\n([\s\S]*?)\r?\n```[\t ]*$/iu.exec(source);
  if (fenced) source = fenced[1].trim();
  if (source === "NO_CHANGE") {
    if (!hasPrevious) fail("INVALID_MODEL_OUTPUT");
    return "NO_CHANGE";
  }
  if (!source || source.startsWith("```")) fail("INVALID_MODEL_OUTPUT");
  title = shortText(title, "capsule title", 160);
  const body = source.replace(/^# [^\r\n]+(?:\r?\n)+/u, "").trim();
  if (!body || !/^## [^\r\n]+/mu.test(body)) fail("INVALID_MODEL_OUTPUT");
  return validateAuthoredMarkdown(`# ${title}\n\n${body}\n`);
}

function attemptLimit(value) {
  if (value === "all") return Infinity;
  if (Number.isInteger(value) && value >= 1 && value <= 10) return value;
  throw new TypeError("Review attempts must be all or 1–10.");
}

function sameDraft(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function normalizedIssues(issues) { return issues.join("\n").replace(/\s+/gu, " ").trim(); }

/** Each revise consumes one reviewer attempt; the final author correction is mandatory. */
async function runReviewLoop({initial, limit, review, revise, checkpoint = async () => {},
  state = {attempts: 0, draft: initial, pendingIssues: null, sameCount: 0, pairs: []}}) {
  const max = attemptLimit(limit);
  let work = {...state, draft: state.draft ?? initial, pairs: [...(state.pairs || [])]};
  while (true) {
    if (work.pendingIssues) {
      const corrected = await revise(work.draft, work.pendingIssues);
      work.sameCount = sameDraft(corrected, work.draft) ? (work.sameCount || 0) + 1 : 0;
      work.draft = corrected;
      work.pendingIssues = null;
      await checkpoint(work);
      if (work.attempts >= max) return {draft: work.draft, attempts: work.attempts, accepted: false};
      if (max === Infinity && work.sameCount >= 3)
        fail("REVIEW_REPEATING", "Проверка повторяется без изменения результата.");
    }
    const verdict = await review(work.draft, work.attempts + 1);
    if (!verdict || !["pass", "revise"].includes(verdict.verdict)) fail("INVALID_MODEL_OUTPUT");
    work.attempts += 1;
    if (verdict.verdict === "pass") {
      await checkpoint({...work, accepted: true});
      return {draft: work.draft, attempts: work.attempts, accepted: true};
    }
    if (!Array.isArray(verdict.issues) || !verdict.issues.length) fail("INVALID_MODEL_OUTPUT");
    const pair = JSON.stringify([work.draft, normalizedIssues(verdict.issues)]);
    work.pairs.push(pair);
    if (work.pairs.length > 12) work.pairs.shift();
    work.pendingIssues = verdict.issues;
    await checkpoint(work);
    if (max === Infinity && work.pairs.filter(item => item === pair).length >= 3)
      fail("REVIEW_REPEATING", "Проверка повторяется без изменения результата.");
  }
}

module.exports = {jsonAnswer, parseOutline, parseChapters, parseVerdict, parseDocument,
  attemptLimit, runReviewLoop};
