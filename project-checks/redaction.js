"use strict";

const RULES = [
  /\b(sk-[A-Za-z0-9_-]{16,})\b/gu,
  /\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/giu,
  /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret)\b(\s*[:=]\s*)["']?[^\s,"';}]{4,}/giu
];

function redactText(value) {
  let result = String(value ?? "");
  result = result.replace(RULES[0], "[REDACTED_TOKEN]");
  result = result.replace(RULES[1], "$1[REDACTED]");
  result = result.replace(RULES[2], "$1$2[REDACTED]");
  return result;
}

module.exports = {redactText};
