"use strict";

const {marked} = require("marked");
const {MAX_CAPSULE_DOCUMENT_BYTES} = require("../canvas-addressed/validation");

function invalid() { const error = new Error("INVALID_MODEL_OUTPUT"); error.code = "INVALID_MODEL_OUTPUT"; throw error; }

function safeDestination(value) {
  if (typeof value !== "string" || !value || /[\\\u0000-\u001f\u007f]/u.test(value)) return false;
  let destination;
  try { destination = decodeURIComponent(value).trim(); }
  catch { return false; }
  if (!destination || /[\\\u0000-\u001f\u007f]/u.test(destination)) return false;
  if (/^https?:\/\//iu.test(destination) || destination.startsWith("#")) return true;
  if (destination.startsWith("/") || /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(destination)) return false;
  return !destination.split(/[?#]/u)[0].split("/").some(part => part === "..");
}

function validateAuthoredMarkdown(markdown) {
  if (typeof markdown !== "string" || !markdown.trim() ||
      Buffer.byteLength(markdown, "utf8") > MAX_CAPSULE_DOCUMENT_BYTES) invalid();
  let tokens;
  try { tokens = marked.lexer(markdown, {gfm: true}); }
  catch { invalid(); }
  const visit = values => {
    for (const token of values || []) {
      if (token.type === "html") invalid();
      if (["link", "image"].includes(token.type) && !safeDestination(token.href)) invalid();
      if (token.tokens) visit(token.tokens);
      if (token.items) for (const item of token.items) visit(item.tokens);
      if (token.header) for (const item of token.header) visit(item.tokens);
      if (token.rows) for (const row of token.rows) for (const item of row) visit(item.tokens);
    }
  };
  visit(tokens);
  return markdown;
}

module.exports = {validateAuthoredMarkdown};
