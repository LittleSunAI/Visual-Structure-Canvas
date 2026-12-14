"use strict";

const LIFECYCLE_KINDS = new Set(["start", "continue", "restart"]);

function resolveLifecycleKind(kind) {
  const value = String(kind || "").trim().toLowerCase();
  return LIFECYCLE_KINDS.has(value) ? value : null;
}

module.exports = {resolveLifecycleKind};
