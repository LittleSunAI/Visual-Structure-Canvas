"use strict";

const crypto = require("node:crypto");
const {canonicalHash} = require("./domain");

const HIGH_RISK = new Set(["payment", "access", "crypto", "deletion", "migration", "publication", "external-side-effect"]);

function normalizedGrantInput(input = {}) {
  return {
    sessionId:String(input.sessionId || ""),
    generation:Number(input.generation || 0),
    type:String(input.type || "dynamic-execution"),
    scopeHash:String(input.scopeHash || ""),
    planHash:String(input.planHash || ""),
    capabilities:[...new Set((input.capabilities || []).map(String))].sort(),
    endpoints:[...new Set((input.endpoints || []).map(String))].sort(),
    dataClasses:[...new Set((input.dataClasses || []).map(String))].sort(),
    sideEffects:[...new Set((input.sideEffects || []).map(String))].sort(),
    projectFull:input.projectFull===true
  };
}

class PermissionGrantService {
  constructor({clock = () => new Date().toISOString()} = {}) { this.clock = clock; }

  issue(input) {
    const value = normalizedGrantInput(input);
    if (!value.sessionId || !value.scopeHash || !value.planHash) throw Object.assign(new Error("Grant must be bound to session, scope and plan."), {code:"INVALID_CAPABILITY_GRANT"});
    if (input.reviewed !== true) throw Object.assign(new Error("Capability grant requires visible review."), {code:"GRANT_REVIEW_REQUIRED"});
    return {...value, grantId:`grant-${crypto.randomUUID()}`, issuedAt:this.clock(), revokedAt:null, consumedAt:null, hash:canonicalHash(value)};
  }

  assertMatches(grant, request = {}) {
    if (!grant || grant.revokedAt) throw Object.assign(new Error("Capability grant is missing or revoked."), {code:"CAPABILITY_GRANT_REQUIRED"});
    const exact = ["sessionId", "generation", "scopeHash", "planHash"];
    for (const field of exact) if (String(grant[field]) !== String(request[field])) throw Object.assign(new Error(`Capability grant ${field} mismatch.`), {code:"CAPABILITY_GRANT_MISMATCH", field});
    const requireAll = (field, values) => { for (const value of values || []) if (!(grant[field] || []).includes(value)) throw Object.assign(new Error(`Capability grant does not allow ${value}.`), {code:"CAPABILITY_NOT_GRANTED", field, value}); };
    requireAll("capabilities", request.capabilities);
    requireAll("endpoints", request.endpoints);
    requireAll("dataClasses", request.dataClasses);
    requireAll("sideEffects", request.sideEffects);
    if (request.mode !== "structured" && (request.sideEffects || []).some(item => HIGH_RISK.has(item) && (!grant.projectFull || item !== "deletion"))) throw Object.assign(new Error("High-risk effects require a structured campaign."), {code:"QUICK_MODE_HIGH_RISK_FORBIDDEN"});
    return true;
  }

  revoke(grant, at = this.clock()) { return {...grant, revokedAt:at}; }

  consume(grant, at = this.clock()) {
    if (!grant) return grant;
    return grant.consumedAt ? grant : {...grant, consumedAt:at};
  }
}

module.exports = {PermissionGrantService, HIGH_RISK, normalizedGrantInput};
