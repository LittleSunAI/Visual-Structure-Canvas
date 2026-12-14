"use strict";

const crypto = require("node:crypto");
const {jsonAnswer} = require("./authoring-protocol");

function fail(code) { const error = new Error(code); error.code = code; throw error; }

function parseMatchAnswer(text, {oldCapsules, outline} = {}) {
  const answer = jsonAnswer(text);
  if (!Array.isArray(answer.same) || !Array.isArray(oldCapsules) ||
      !Array.isArray(outline?.capsules)) fail("INVALID_MODEL_OUTPUT");
  const oldKeys = new Set(oldCapsules.map((_, index) => `s${index + 1}`));
  const newKeys = new Set(outline.capsules.map(item => item.key));
  const oldDisposition = new Set(), reusedNew = new Set();
  const same = answer.same.map(item => {
    if (!oldKeys.has(item?.old) || !newKeys.has(item?.new) ||
        oldDisposition.has(item.old) || reusedNew.has(item.new)) fail("INVALID_MODEL_OUTPUT");
    oldDisposition.add(item.old); reusedNew.add(item.new);
    return {old: item.old, new: item.new};
  });
  const readReasoned = key => {
    if (answer[key] !== undefined && !Array.isArray(answer[key])) fail("INVALID_MODEL_OUTPUT");
    return (answer[key] || []).map(item => {
      if (!oldKeys.has(item?.old) || oldDisposition.has(item.old) ||
          typeof item.reason !== "string" || !item.reason.trim()) fail("INVALID_MODEL_OUTPUT");
      oldDisposition.add(item.old);
      return {old: item.old, reason: item.reason.trim()};
    });
  };
  const removed = readReasoned("removed");
  const unresolved = readReasoned("unresolved");
  if (oldDisposition.size !== oldKeys.size) fail("INCOMPLETE_MATCH");
  return {same, removed, unresolved};
}

function assignCapsuleIdentity({sessionId, oldCapsules, outline, match,
  command, selectedIds = []} = {}) {
  if (typeof sessionId !== "string" || !sessionId ||
      !["full-update", "add-missing", "rebuild", "selected-update"].includes(command) ||
      !Array.isArray(oldCapsules) || !Array.isArray(outline?.capsules) ||
      !Array.isArray(selectedIds)) throw new TypeError("Invalid map identity request.");
  const oldByAlias = new Map(oldCapsules.map((item, index) => [`s${index + 1}`, item]));
  const matched = new Map((match?.same || []).map(item => [item.new, oldByAlias.get(item.old)]));
  const selected = new Set(selectedIds);
  if (command === "selected-update" && !selected.size) fail("SELECTION_REQUIRED");
  if ((match?.unresolved || []).some(item => command !== "selected-update" ||
      selected.has(oldByAlias.get(item.old)?.id))) fail("MATCH_UNRESOLVED");
  const all = outline.capsules.map(item => {
    const old = matched.get(item.key);
    const id = old?.id || `technical_${crypto.createHash("sha256")
      .update(`${sessionId}\0${item.key}`).digest("hex").slice(0, 24)}`;
    return {...item, id, old: old || null};
  });
  if (command === "selected-update") {
    if ([...selected].some(id => !all.some(item => item.id === id && item.old)))
      fail("SELECTION_NOT_FOUND");
    return {all, targets: all.filter(item => selected.has(item.id)), removed: []};
  }
  if (command === "add-missing")
    return {all, targets: all.filter(item => !item.old), removed: []};
  return {all, targets: all, removed: (match?.removed || []).map(item =>
    ({...item, id: oldByAlias.get(item.old).id}))};
}

module.exports = {parseMatchAnswer, assignCapsuleIdentity};
