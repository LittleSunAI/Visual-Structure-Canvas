"use strict";

class MultiProjectError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "MultiProjectError";
    this.code = code;
    if (details !== null) this.details = details;
  }
}

function invariant(condition, code, message, details = null) {
  if (!condition) throw new MultiProjectError(code, message, details);
}

module.exports = {MultiProjectError, invariant};
