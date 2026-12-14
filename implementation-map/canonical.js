"use strict";

const crypto = require("node:crypto");

function hasUnpairedSurrogate(value) {
  for (const character of value) {
    const point = character.codePointAt(0);
    if (point >= 0xd800 && point <= 0xdfff) return true;
  }
  return false;
}

function canonicalJson(value, {maxDepth = 32, maxItems = 300000} = {}) {
  let items = 0;
  const encode = (item, depth) => {
    if (++items > maxItems || depth > maxDepth) throw new RangeError("Canonical JSON resource limit exceeded.");
    if (item === null || typeof item === "boolean") return JSON.stringify(item);
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new TypeError("Canonical JSON requires finite numbers.");
      return JSON.stringify(item);
    }
    if (typeof item === "string") {
      if (hasUnpairedSurrogate(item) || item !== item.normalize("NFC") || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(item)) throw new TypeError("Canonical JSON string is invalid.");
      return JSON.stringify(item);
    }
    if (Array.isArray(item)) return `[${item.map(child => encode(child, depth + 1)).join(",")}]`;
    if (!item || typeof item !== "object" || Object.getPrototypeOf(item) !== Object.prototype) throw new TypeError("Canonical JSON object is invalid.");
    const keys = Object.keys(item).sort();
    return `{${keys.map(key => {
      if (hasUnpairedSurrogate(key) || key !== key.normalize("NFC") || /[\u0000-\u001f\u007f]/u.test(key)) throw new TypeError("Canonical JSON key is invalid.");
      return `${JSON.stringify(key)}:${encode(item[key], depth + 1)}`;
    }).join(",")}}`;
  };
  return encode(value, 0);
}

function canonicalDigest(value) {
  return crypto.createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

module.exports = {canonicalJson, canonicalDigest, hasUnpairedSurrogate};
