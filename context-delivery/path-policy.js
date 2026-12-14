"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

function deliveryError(message, code = "CONTEXT_DELIVERY_INVALID", details = null) {
  const error = new Error(message);
  error.code = code;
  if (details) error.details = details;
  return error;
}

function normalizeRelativePath(value) {
  const normalized = String(value || "").trim().replace(/\\/gu, "/").replace(/^\.\//u, "");
  if (!normalized || normalized.includes("\0") || normalized.startsWith("/") || /^[a-z]:/iu.test(normalized) || normalized.split("/").includes("..")) {
    throw deliveryError(`Context path must be a relative path inside its root: ${value}.`, "CONTEXT_PATH_INVALID", {path:String(value || "")});
  }
  return normalized;
}

function contained(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function resolveContainedFile(root, relativePath) {
  const relative = normalizeRelativePath(relativePath);
  const absolute = path.resolve(root, ...relative.split("/"));
  if (!contained(root, absolute)) throw deliveryError(`Context path escaped its root: ${relative}.`, "CONTEXT_PATH_ESCAPE", {path:relative});
  let info;
  try { info = await fs.lstat(absolute); }
  catch (error) {
    if (error?.code === "ENOENT") throw deliveryError(`Context file is missing: ${relative}.`, "CONTEXT_FILE_MISSING", {path:relative});
    throw error;
  }
  if (!info.isFile() || info.isSymbolicLink()) throw deliveryError(`Context path is not a regular file: ${relative}.`, "CONTEXT_FILE_UNREADABLE", {path:relative});
  const realRoot = await fs.realpath(root), realFile = await fs.realpath(absolute);
  if (!contained(realRoot, realFile)) throw deliveryError(`Context file resolves outside its root: ${relative}.`, "CONTEXT_PATH_ESCAPE", {path:relative});
  return {relativePath:relative, absolutePath:absolute, size:info.size};
}

function sha256(value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8");
  return `sha256:${crypto.createHash("sha256").update(buffer).digest("hex")}`;
}

function markdownHeadings(value) {
  return String(value || "").replace(/\r\n?/gu, "\n").split("\n").flatMap((line, index) => {
    const match = /^(#{1,6})\s+(.+?)\s*$/u.exec(line);
    return match ? [{level:match[1].length, title:match[2].trim(), index}] : [];
  });
}

function extractMarkdownHeading(value, title) {
  const body = String(value || "").replace(/\r\n?/gu, "\n"), lines = body.split("\n"), headings = markdownHeadings(body), matches = headings.filter(item => item.title === String(title));
  if (matches.length !== 1) throw deliveryError(`Markdown heading must exist exactly once: ${title}.`, "CONTEXT_HEADING_INVALID", {heading:String(title), matches:matches.length});
  const match = matches[0], next = headings.find(item => item.index > match.index && item.level <= match.level);
  return lines.slice(match.index, next ? next.index : lines.length).join("\n").trimEnd();
}

module.exports = {deliveryError, normalizeRelativePath, contained, resolveContainedFile, sha256, markdownHeadings, extractMarkdownHeading};
