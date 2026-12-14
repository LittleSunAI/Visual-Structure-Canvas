"use strict";

const {canonicalDigest} = require("./canonical");

const KEYS = Object.freeze(["providerId", "modelId", "modelVersion", "adapterVersion", "structuredJson", "cancellation", "isolatedConversation", "tools", "network", "maxContextTokens", "maxOutputTokens", "usageAccounting", "retentionClass"]);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function requireCapability(value) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).length !== KEYS.length || KEYS.some(key => !Object.hasOwn(value, key))) throw new TypeError("MODEL_CAPABILITY");
  for (const key of ["providerId", "modelId"]) if (typeof value[key] !== "string" || !SAFE_ID.test(value[key])) throw new TypeError("MODEL_CAPABILITY");
  for (const key of ["modelVersion", "adapterVersion"]) if (typeof value[key] !== "string" || !value[key] || value[key].length > 128 || value[key] !== value[key].normalize("NFC")) throw new TypeError("MODEL_CAPABILITY");
  if (value.structuredJson !== true || value.cancellation !== true || value.isolatedConversation !== true || value.tools !== false || value.network !== false || value.usageAccounting !== "exact" || value.retentionClass !== "approved-project-analysis") throw new TypeError("MODEL_CAPABILITY");
  for (const key of ["maxContextTokens", "maxOutputTokens"]) if (!Number.isSafeInteger(value[key]) || value[key] <= 0) throw new TypeError("MODEL_CAPABILITY");
  return {capability: Object.freeze({...value}), capabilityDigest: canonicalDigest(value)};
}

function selectImplementationModel(candidates, choice, {requiredInputTokens, requiredOutputTokens} = {}) {
  if (!Array.isArray(candidates) || !choice || !Number.isSafeInteger(requiredInputTokens) || requiredInputTokens < 1 || !Number.isSafeInteger(requiredOutputTokens) || requiredOutputTokens < 1) throw new TypeError("Invalid model selection input.");
  if (Object.getPrototypeOf(choice) !== Object.prototype || (choice.kind === "auto" ? Object.keys(choice).length !== 1 : choice.kind !== "explicit" || Object.keys(choice).length !== 2 || typeof choice.modelId !== "string" || !SAFE_ID.test(choice.modelId))) throw new TypeError("Invalid model choice.");
  const eligible = [];
  if (choice.kind === "explicit" && candidates.filter(candidate =>
    candidate?.capability?.modelId === choice.modelId).length !== 1)
    throw new TypeError("MODEL_CAPABILITY");
  candidates.forEach((candidate, catalogOrder) => {
    if (candidate?.projectApproved !== true) return;
    let checked;
    try { checked = requireCapability(candidate.capability); } catch { return; }
    if (Math.min(120000, Math.floor(checked.capability.maxContextTokens * 0.7)) < requiredInputTokens || checked.capability.maxOutputTokens < requiredOutputTokens) return;
    if (choice.kind === "explicit" && checked.capability.modelId !== choice.modelId) return;
    eligible.push({...checked, adapter: candidate.adapter,
      expectedCost: Number.isFinite(candidate.expectedCost) && candidate.expectedCost >= 0 ? candidate.expectedCost : null, catalogOrder});
  });
  const priced = eligible.every(item => item.expectedCost !== null);
  eligible.sort((a, b) => priced ? a.expectedCost - b.expectedCost || a.catalogOrder - b.catalogOrder :
    a.catalogOrder - b.catalogOrder);
  if (!eligible.length) throw new TypeError("MODEL_CAPABILITY");
  return eligible[0];
}

module.exports = {requireCapability, selectImplementationModel};
