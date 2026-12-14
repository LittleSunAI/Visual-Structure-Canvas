"use strict";

const {STAGE_DEFINITIONS} = require("./constants");
const {normalizeRelative} = require("./paths");

function patternRegex(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "(?:.+/)?")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*");
  return new RegExp(`^${escaped}$`, "i");
}

function definition(stage) {
  const value = STAGE_DEFINITIONS[stage];
  if (!value) throw new Error(`Unknown Idea Architect stage: ${stage}`);
  return value;
}

function stageAllows(stage, relativePath) {
  const relative = normalizeRelative(relativePath);
  return definition(stage).documents.some(pattern => patternRegex(pattern).test(relative));
}

function documentChangeKind(stage, relativePath, options = {}) {
  const relative = normalizeRelative(relativePath);
  if (!stageAllows(stage, relative, options)) throw new Error(`Stage ${stage} cannot write ${relative}.`);
  return (definition(stage).auxiliaryDocuments || []).some(pattern => patternRegex(pattern).test(relative)) ? "auxiliary" : "semantic";
}

function stageScope(stage) { return definition(stage).scope; }
function stagePrimary(stage) { return definition(stage).primary; }

module.exports = {definition, patternRegex, stageAllows, documentChangeKind, stageScope, stagePrimary};
