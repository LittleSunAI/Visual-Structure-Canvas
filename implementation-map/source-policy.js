"use strict";

const crypto = require("node:crypto");
const typescript = require("typescript");

const SOURCE_POLICY_VERSION = 3;
const SOURCE_EXTENSIONS = new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".py", ".cs",
  ".go", ".rs", ".java", ".kt", ".kts", ".rb", ".php", ".swift", ".cpp", ".cc", ".c", ".h", ".hpp",
  ".vue", ".svelte", ".astro", ".html", ".htm", ".css", ".scss", ".sass", ".less", ".ps1", ".sh", ".bat", ".cmd", ".sql"]);
const CONFIG_EXTENSIONS = new Set([".json", ".jsonc", ".yaml", ".yml", ".toml", ".xml", ".csproj", ".props", ".targets"]);
const TEXT_EXTENSIONS = new Set([".md", ".mdx", ".txt", ".rst", ".ini", ".cfg", ".conf", ".properties", ".ipynb"]);
const BINARY_EXTENSIONS = new Set([".pem", ".key", ".pfx", ".p12", ".dll", ".exe", ".so", ".dylib", ".zip", ".7z", ".rar", ".tar", ".gz", ".sqlite", ".db", ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp3", ".mp4", ".wav", ".mov", ".woff", ".woff2"]);
const IGNORED_DIRECTORIES = new Set([".git", ".hg", ".svn", "node_modules", ".venv", "venv", "__pycache__", ".cache"]);
const LEGACY_IGNORED_DIRECTORIES = new Set([...IGNORED_DIRECTORIES,
  "vendor", "bin", "obj", "dist", "build", "out", "coverage", "cache", "caches", "releases"]);
const LEGACY_SOURCE_EXTENSIONS = new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".py", ".cs"]);
const LEGACY_UNSUPPORTED = new Set([".go", ".rs", ".java", ".kt", ".kts", ".rb", ".php",
  ".swift", ".cpp", ".cc", ".c", ".h", ".hpp", ".ipynb", ".vue", ".svelte",
  ".astro", ".ps1", ".sh", ".bat", ".cmd"]);
const SECRET_FIELD = /^(?:password|passwd|secret|token|api[_-]?key|client[_-]?secret|private[_-]?key|connectionstring)$/iu;
const XML_ATTRIBUTE = /\b([A-Za-z_][\w.:-]*)\s*=\s*(["'])([\s\S]*?)\2/gu;

function maskTypeOnlySecretNames(value, sourcePath) {
  if (!/\.(?:ts|tsx|mts|cts)$/iu.test(sourcePath || ""))
    return {text: value, restore: text => text};
  const scriptKind = /\.tsx$/iu.test(sourcePath) ? typescript.ScriptKind.TSX : typescript.ScriptKind.TS;
  const source = typescript.createSourceFile(sourcePath, value, typescript.ScriptTarget.Latest, false, scriptKind);
  const locations = [];
  const primitive = new Set([typescript.SyntaxKind.StringKeyword,
    typescript.SyntaxKind.NumberKeyword, typescript.SyntaxKind.BooleanKeyword,
    typescript.SyntaxKind.UnknownKeyword, typescript.SyntaxKind.AnyKeyword]);
  const visit = node => {
    if ((typescript.isParameter(node) || typescript.isPropertySignature(node)) &&
        node.type && primitive.has(node.type.kind) && typescript.isIdentifier(node.name) &&
        SECRET_FIELD.test(node.name.text))
      locations.push({start: node.name.getStart(source), end: node.name.end, name: node.name.text});
    typescript.forEachChild(node, visit);
  };
  visit(source);
  if (!locations.length) return {text: value, restore: text => text};
  const replacements = [];
  let text = value;
  for (const item of locations.sort((a, b) => b.start - a.start)) {
    let token;
    do { token = `VSC_TYPED_FIELD_${crypto.randomBytes(12).toString("hex")}`; }
    while (text.includes(token));
    text = `${text.slice(0, item.start)}${token}${text.slice(item.end)}`;
    replacements.push({token, name: item.name});
  }
  return {text, restore: output => replacements.reduce((current, item) =>
    current.replaceAll(item.token, item.name), output)};
}

function normalizedPath(value) {
  if (typeof value !== "string" || !value || value !== value.normalize("NFC") || value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/u.test(value) || Buffer.byteLength(value, "utf8") > 1024) throw new TypeError("Invalid source relative path.");
  const parts = value.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || /[\u0000-\u001f\u007f]/u.test(part))) throw new TypeError("Invalid source relative path.");
  return value;
}

// Authored snapshots must address the actual filename. Legacy imports retain
// their canonical path contract; this helper does not rewrite either name.
function actualSourcePath(value) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 1024)
    throw new TypeError("Invalid source relative path.");
  normalizedPath(value.normalize("NFC"));
  return value;
}
function classifyAuthoredSourcePath(value) {
  return classifySourcePath(actualSourcePath(value).normalize("NFC"));
}
function shouldIgnoreAuthoredDirectory(value) {
  return shouldIgnoreSourceDirectory(actualSourcePath(value).normalize("NFC"));
}
function authoredDeniedPathProof(value, category, sessionKey) {
  actualSourcePath(value);
  const result = deniedPathProof(value.normalize("NFC"), category, sessionKey);
  return {...result, hmacPrefix: sessionHmac(sessionKey, value)};
}

function shouldIgnoreSourceDirectory(value) {
  return normalizedPath(value).toLowerCase().split("/").some(part => IGNORED_DIRECTORIES.has(part));
}

function shouldIgnoreLegacyDirectory(value) {
  return normalizedPath(value).toLowerCase().split("/").some(part =>
    LEGACY_IGNORED_DIRECTORIES.has(part));
}

function classifyLegacySourcePath(value) {
  const relative = normalizedPath(value);
  if (relative.toLowerCase().split("/").slice(0, -1).some(part =>
      LEGACY_IGNORED_DIRECTORIES.has(part))) return {kind: "ignored", category: "directory"};
  const current = classifySourcePath(relative);
  if (current.kind === "denied") return current;
  const basename = relative.toLowerCase().split("/").at(-1);
  const extension = basename.includes(".") ? `.${basename.split(".").at(-1)}` : "";
  if (LEGACY_SOURCE_EXTENSIONS.has(extension)) return {kind: "source", category: extension};
  if (CONFIG_EXTENSIONS.has(extension) || [".env.example", "package-lock.json", "yarn.lock",
    "pnpm-lock.yaml", "poetry.lock", "cargo.lock"].includes(basename))
    return {kind: "config", category: extension || "manifest"};
  if (LEGACY_UNSUPPORTED.has(extension)) return {kind: "unsupported-executable", category: extension};
  return {kind: "ignored", category: "unreferenced-text"};
}

function classifySourcePath(value) {
  const relativePath = normalizedPath(value), parts = relativePath.toLowerCase().split("/");
  if (parts.slice(0, -1).some(part => IGNORED_DIRECTORIES.has(part))) return {kind: "ignored", category: "directory"};
  const basename = parts.at(-1);
  if (parts.slice(0, -1).some(part => part.startsWith("credentials") || part.startsWith("secrets")))
    return {kind: "denied", category: "credentials"};
  if (basename === ".env" || basename.startsWith(".env.") && basename !== ".env.example") return {kind: "denied", category: "environment"};
  if (basename === ".npmrc" || basename === ".pypirc" || basename.startsWith("credentials") || basename.startsWith("secrets") || /^id_(?:rsa|ed25519)/u.test(basename)) return {kind: "denied", category: "credentials"};
  if (parts.some(part => [".aws", ".azure", "gcloud"].includes(part))) return {kind: "denied", category: "cloud-profile"};
  const extension = basename.includes(".") ? `.${basename.split(".").at(-1)}` : "";
  if ([".pem", ".key", ".pfx", ".p12"].includes(extension)) return {kind: "denied", category: "private-key"};
  if (BINARY_EXTENSIONS.has(extension)) return {kind: "denied", category: "binary"};
  if (SOURCE_EXTENSIONS.has(extension)) return {kind: "source", category: extension};
  if (CONFIG_EXTENSIONS.has(extension) || [".env.example", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "poetry.lock", "cargo.lock"].includes(basename)) return {kind: "config", category: extension || "manifest"};
  if (TEXT_EXTENSIONS.has(extension)) return {kind: "config", category: extension};
  // An unfamiliar suffix is a candidate until its content is inspected.
  // File names alone cannot tell whether it is a new language or binary data.
  return {kind: "candidate", category: extension || "extensionless"};
}

function sessionHmac(key, value) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new TypeError("A 32-byte session HMAC key is required.");
  return crypto.createHmac("sha256", key).update(value).digest("hex").slice(0, 24);
}

function deniedPathProof(relativePath, category, sessionKey) {
  normalizedPath(relativePath);
  if (typeof category !== "string" || !/^[a-z-]+$/u.test(category)) throw new TypeError("Invalid denied path category.");
  return {category, hmacPrefix: sessionHmac(sessionKey, relativePath)};
}

function xmlLocalName(name) { return name.slice(name.lastIndexOf(":") + 1); }

function redactYamlSecretBlocks(source, placeholder) {
  const lines = (source.match(/[^\r\n]*(?:\r\n|\n|\r|$)/gu) || []).filter(Boolean);
  const output = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const body = line.replace(/(?:\r\n|\n|\r)$/u, "");
    const header = /^([ \t]*)(["']?)([A-Za-z_][\w-]*)\2([ \t]*:[ \t]*)([|>].*)$/u.exec(body);
    if (!header || !SECRET_FIELD.test(header[3])) { output.push(line); continue; }
    const prefix = header[1] + header[2] + header[3] + header[2] + header[4];
    let secret = line.slice(prefix.length);
    let lineEndings = line.slice(body.length);
    while (index + 1 < lines.length) {
      const next = lines[index + 1];
      const nextBody = next.replace(/(?:\r\n|\n|\r)$/u, "");
      const indentation = /^[ \t]*/u.exec(nextBody)[0];
      if (nextBody.trim() && indentation.length <= header[1].length) break;
      index += 1;
      secret += next;
      lineEndings += next.slice(nextBody.length);
    }
    output.push(prefix + placeholder("assignment", secret) + lineEndings);
  }
  return output.join("");
}

function redactTripleQuotedSecrets(source, placeholder) {
  const opening = /\b(password|passwd|secret|token|api[_-]?key|client[_-]?secret|private[_-]?key|connectionstring)\b(["']?[ \t]*[=:][ \t]*)("""|''')/giu;
  const chunks = [];
  let cursor = 0, found;
  while ((found = opening.exec(source))) {
    const delimiter = found[3], start = opening.lastIndex;
    let end = start;
    while ((end = source.indexOf(delimiter, end)) >= 0) {
      let escapes = 0;
      for (let index = end - 1; index >= start && source[index] === "\\"; index -= 1) escapes += 1;
      if (escapes % 2 === 0) break;
      end += delimiter.length;
    }
    if (end < 0) {
      const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error;
    }
    const secret = source.slice(start, end);
    chunks.push(source.slice(cursor, found.index), found[1], found[2], placeholder("assignment", secret),
      "\n".repeat((secret.match(/\n/gu) || []).length));
    cursor = end + delimiter.length;
    opening.lastIndex = end + delimiter.length;
  }
  return chunks.length ? chunks.join("") + source.slice(cursor) : source;
}

function rejectUnclosedSecretQuotes(source) {
  const opening = /\b(?:password|passwd|secret|token|api[_-]?key|client[_-]?secret|private[_-]?key|connectionstring)\b["']?[ \t]*[=:][ \t]*(["'])/giu;
  let found;
  while ((found = opening.exec(source))) {
    const quote = found[1];
    let closed = false;
    for (let index = opening.lastIndex; index < source.length && source[index] !== "\r" && source[index] !== "\n"; index += 1) {
      if (source[index] === "\\") { index += 1; continue; }
      if (source[index] === quote) { closed = true; break; }
    }
    if (!closed) { const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error; }
  }
}

function rejectAmbiguousSecretValues(source) {
  // A scalar replacement cannot safely cover YAML mappings, aliases, anchors,
  // tags or a value deferred to the next line. Fail before any model input.
  const ambiguous = /\b(?:password|passwd|secret|token|api[_-]?key|client[_-]?secret|private[_-]?key|connectionstring)\b["']?[ \t]*:[ \t]*(?:[!&*]|(?:#[^\r\n]*)?(?:\r\n|\n|\r|$))/imu;
  if (ambiguous.test(source)) {
    const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error;
  }
}

function rejectCompositeSecretAssignments(source, markerPrefix) {
  const assignments = /\b(?:password|passwd|secret|token|api[_-]?key|client[_-]?secret|private[_-]?key|connectionstring)\b["']?[ \t]*[=:][ \t]*/giu;
  for (const match of source.matchAll(assignments)) {
    let index = match.index + match[0].length;
    const quote = source[index];
    if (quote === "\r" || quote === "\n") {
      const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error;
    }
    if (quote !== '"' && quote !== "'") {
      // A scalar redactor only covers the first unquoted token. Any expression
      // continuing after it could leave a later literal in the model input.
      const redactedTemplate = quote === "`" && source.startsWith(markerPrefix, index + 1);
      if (redactedTemplate) index += 1;
      if (source.startsWith(markerPrefix, index)) {
        const markerEnd = new RegExp(`^${markerPrefix}(\\d+)\\uE002`, "u").exec(source.slice(index));
        if (!markerEnd) { const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error; }
        index += markerEnd[0].length;
      } else while (/[A-Za-z0-9_.$-]/u.test(source[index] || "")) index += 1;
      if (redactedTemplate) {
        if (source[index] !== "`") { const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error; }
        index += 1;
      }
      if (index === match.index + match[0].length) {
        const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error;
      }
      let crossedLine = false;
      while (index < source.length) {
        if (/\s/u.test(source[index])) {
          crossedLine ||= source[index] === "\r" || source[index] === "\n";
          index += 1;
        } else if (source.startsWith("/*", index)) {
          const end = source.indexOf("*/", index + 2);
          if (end < 0) { const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error; }
          crossedLine ||= /[\r\n]/u.test(source.slice(index, end + 2));
          index = end + 2;
        } else if (source.startsWith("//", index) || source[index] === "#") {
          while (index < source.length && source[index] !== "\r" && source[index] !== "\n") index += 1;
        } else break;
      }
      const continuation = new Set(["+", ".", "*", "/", "?", "&", "|", "=", ":", "'", '"', "`", "(", "[", "-"]);
      if (source[index] && (crossedLine ? continuation.has(source[index]) : !/[,;}>]/u.test(source[index]))) {
        const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error;
      }
      continue;
    }
    index += 1;
    while (index < source.length) {
      if (source[index] === "\\") { index += 2; continue; }
      if (source[index++] === quote) break;
    }
    if (source[index - 1] !== quote) continue;
    while (index < source.length) {
      if (/\s/u.test(source[index])) { index += 1; continue; }
      if (source.startsWith("/*", index)) {
        const end = source.indexOf("*/", index + 2);
        if (end < 0) { const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error; }
        index = end + 2; continue;
      }
      if (source.startsWith("//", index) || source[index] === "#") {
        while (index < source.length && source[index] !== "\r" && source[index] !== "\n") index += 1;
        continue;
      }
      break;
    }
    if (["+", ".", "'", '"', "`", "[", "("].includes(source[index])) {
      const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error;
    }
  }
}

function redactXmlNamedValues(source, placeholder) {
  const tagStart = /<[A-Za-z][\w.:-]*(?=\s|\/|>)/gu;
  const chunks = [];
  let cursor = 0, found;
  while ((found = tagStart.exec(source))) {
    const start = found.index;
    let quote = null, end = -1;
    for (let index = tagStart.lastIndex; index < source.length; index += 1) {
      const character = source[index];
      if (quote) { if (character === quote) quote = null; }
      else if (character === '"' || character === "'") quote = character;
      else if (character === ">") { end = index; break; }
    }
    if (end < 0) break;
    const tag = source.slice(start, end + 1);
    const attributes = [...tag.matchAll(XML_ATTRIBUTE)];
    const namedSecret = attributes.some(item => /^(?:key|name)$/iu.test(xmlLocalName(item[1])) &&
      SECRET_FIELD.test(item[3]));
    if (namedSecret) {
      const redacted = tag.replace(XML_ATTRIBUTE, (attribute, name, quoteMark, value) => {
        if (xmlLocalName(name).toLowerCase() !== "value") return attribute;
        const opening = attribute.indexOf(quoteMark);
        return attribute.slice(0, opening + 1) + placeholder("xml", value) +
          "\n".repeat((value.match(/\n/gu) || []).length) +
          attribute.slice(attribute.lastIndexOf(quoteMark));
      });
      chunks.push(source.slice(cursor, start), redacted);
      cursor = end + 1;
    }
    tagStart.lastIndex = end + 1;
  }
  return chunks.length ? chunks.join("") + source.slice(cursor) : source;
}

function xmlTagEnd(source, start) {
  let quote = null;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (quote) { if (character === quote) quote = null; }
    else if (character === '"' || character === "'") quote = character;
    else if (character === ">") return index;
  }
  return -1;
}

function redactXmlSecretElements(source, placeholder) {
  const chunks = [];
  let cursor = 0, position = 0, opening = -1, name = null, depth = 0;
  while (position < source.length) {
    const start = source.indexOf("<", position);
    if (start < 0) break;
    const head = /^<(\/?)([A-Za-z][\w.:-]*)(?=[\s/>])/u.exec(source.slice(start, start + 128));
    if (!head) { position = start + 1; continue; }
    const end = xmlTagEnd(source, start + head[0].length);
    if (end < 0) {
      if (opening >= 0 || SECRET_FIELD.test(xmlLocalName(head[2]))) {
        const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error;
      }
      break;
    }
    const tagName = head[2].toLowerCase(), closing = Boolean(head[1]);
    const selfClosing = /\/\s*>$/u.test(source.slice(start, end + 1));
    if (opening < 0 && !closing && SECRET_FIELD.test(xmlLocalName(tagName))) {
      opening = start; name = tagName; depth = selfClosing ? 0 : 1;
    } else if (opening >= 0 && tagName === name) {
      if (closing) depth -= 1;
      else if (!selfClosing) depth += 1;
    }
    if (opening >= 0 && depth === 0) {
      const element = source.slice(opening, end + 1);
      chunks.push(source.slice(cursor, opening), placeholder("xml", element),
        "\n".repeat((element.match(/\n/gu) || []).length));
      cursor = end + 1; opening = -1; name = null;
    }
    position = end + 1;
  }
  if (opening >= 0) { const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error; }
  return chunks.length ? chunks.join("") + source.slice(cursor) : source;
}

function redactSourceText(value, sessionKey, {sourcePath = null} = {}) {
  if (typeof value !== "string") throw new TypeError("Source text must be a string.");
  const typeNames = maskTypeOnlySecretNames(value, sourcePath);
  let text = typeNames.text, count = 0;
  let markerPrefix;
  do { markerPrefix = `\uE000${crypto.randomBytes(16).toString("hex")}\uE001`; }
  while (value.includes(markerPrefix));
  const placeholders = [];
  const placeholder = (kind, secret) => {
    count += 1;
    placeholders.push(`<REDACTED:${kind}:${sessionHmac(sessionKey, Buffer.from(secret, "utf8"))}>`);
    return `${markerPrefix}${placeholders.length - 1}\uE002`;
  };
  text = text.replace(/-----BEGIN ((?:[A-Z0-9-]+ )*PRIVATE KEY)-----[\s\S]*?-----END \1-----/gu,
    match => `${placeholder("private-key", match)}${"\n".repeat((match.match(/\n/gu) || []).length)}`);
  if (/-----\s*(?:BEGIN|END)\s+(?:[A-Z0-9-]+\s+)*PRIVATE KEY\b/iu.test(text)) {
    const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error;
  }
  text = redactXmlSecretElements(text, placeholder);
  text = redactYamlSecretBlocks(text, placeholder);
  text = redactTripleQuotedSecrets(text, placeholder);
  // Scalar redaction does not parse language-specific string prefixes. Failing
  // closed prevents it from replacing only the prefix and exposing the value.
  if (/\b(?:password|passwd|secret|token|api[_-]?key|client[_-]?secret|private[_-]?key|connectionstring)\b["']?\s*[=:]\s*(?:[rRbBuUfF]{1,3}|\$@|@\$|[$@])(?=["'])/iu.test(text)) {
    const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error;
  }
  rejectAmbiguousSecretValues(text);
  rejectUnclosedSecretQuotes(text);
  text = text.replace(/\b(Authorization|Cookie)(\s*:\s*)([^\r\n]+)/giu, (_match, name, separator, secret) => `${name}${separator}${placeholder(name.toLowerCase(), secret)}`);
  text = text.replace(/\b(password|passwd|secret|token|api[_-]?key|client[_-]?secret|private[_-]?key|connectionstring)\b(["']?\s*[=:]\s*)`([\s\S]*?)`/giu,
    (_match, name, separator, secret) => `${name}${separator}\`${placeholder("assignment", secret)}\`${"\n".repeat((secret.match(/\n/gu) || []).length)}`);
  // A collection under a secret key can contain several nested values. Never pass it
  // through as plain source text when the scalar redactor cannot cover it completely.
  if (/\b(?:password|passwd|secret|token|api[_-]?key|client[_-]?secret|private[_-]?key|connectionstring)\b["']?\s*[=:]\s*[\[({]/iu.test(text)) {
    const error = new Error("PRIVACY_BLOCKED"); error.code = "PRIVACY_BLOCKED"; throw error;
  }
  text = text.replace(/\b(password|passwd|secret|token|api[_-]?key|client[_-]?secret|private[_-]?key|connectionstring)\b(["']?\s*[=:]\s*)(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s"'`,;<>}\uE000\r\n]+))/giu,
    (_match, name, separator, doubleQuoted, singleQuoted, unquoted) => {
      if (doubleQuoted !== undefined) return `${name}${separator}"${placeholder("assignment", doubleQuoted)}"`;
      if (singleQuoted !== undefined) return `${name}${separator}'${placeholder("assignment", singleQuoted)}'`;
      return `${name}${separator}${placeholder("assignment", unquoted)}`;
    });
  // Validate the expression after scalar replacement so a secret field
  // nested inside an already hidden connection string cannot cause a false alarm.
  rejectCompositeSecretAssignments(text, markerPrefix);
  text = redactXmlNamedValues(text, placeholder);
  text = text.replace(/\b(?:eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/gu, match => placeholder("token", match));
  text = text.replace(/\bBearer\s+([A-Za-z0-9._~+/-]{16,})\b/giu, (_match, secret) => `Bearer ${placeholder("bearer", secret)}`);
  text = text.replace(new RegExp(`${markerPrefix}(\\d+)\uE002`, "gu"), (_match, index) =>
    placeholders[Number(index)]);
  return {text: typeNames.restore(text), count, attentionRequired: count > 0};
}

module.exports = {SOURCE_POLICY_VERSION, classifySourcePath, classifyLegacySourcePath,
  deniedPathProof, normalizedPath, redactSourceText, shouldIgnoreSourceDirectory,
  shouldIgnoreLegacyDirectory, actualSourcePath, classifyAuthoredSourcePath,
  shouldIgnoreAuthoredDirectory, authoredDeniedPathProof};
