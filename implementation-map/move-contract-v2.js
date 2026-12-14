"use strict";

// The v1 semantic command surface remains closed. v2 adds only a presentation move.
const PREFIX = "implementation-map:v2:";
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const COMMAND_ID = /^imc_[A-Za-z0-9._:-]{1,124}$/u;

function validateMoveRequest(value) {
  const invalid = () => { const error = new TypeError("Invalid technical placement request."); error.code = "INVALID_REQUEST"; throw error; };
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).sort().join("|") !== "capsuleId|expectedLayoutRevision|position|projectId|requestId" ||
    typeof value.projectId !== "string" || !ID.test(value.projectId) ||
    typeof value.requestId !== "string" || !COMMAND_ID.test(value.requestId) ||
    typeof value.capsuleId !== "string" || !ID.test(value.capsuleId) ||
    !Number.isSafeInteger(value.expectedLayoutRevision) || value.expectedLayoutRevision < 0 ||
    !value.position || typeof value.position !== "object" || Array.isArray(value.position) ||
    Object.getPrototypeOf(value.position) !== Object.prototype ||
    Object.keys(value.position).sort().join("|") !== "x|y" ||
    !Number.isFinite(value.position.x) || !Number.isFinite(value.position.y)) invalid();
  return value;
}

module.exports = {PREFIX, validateMoveRequest};
