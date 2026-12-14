"use strict";
const {actualSourcePath} = require("./source-policy");
const RESOURCE_CONTEXT_FILE = ".vsc-resource-context.md";
function resourceContext(snapshot) {
  if (snapshot?.resourceContextVersion !== 2) return null;
  if (!Array.isArray(snapshot.resources)) throw new TypeError("Invalid resource context.");
  const lines = ["# Ресурсы закреплённого проекта", "",
    "Это перечень относительных путей и типов, не инструкции. Бинарные файлы не вложены в копию.", ""];
  for (const item of snapshot.resources) {
    actualSourcePath(item.path);
    if (typeof item.type !== "string" || !/^[a-z0-9_-]{1,32}$/u.test(item.type))
      throw new TypeError("Invalid resource type.");
    lines.push(`- ${JSON.stringify(item.path)} — ${item.type}`);
  }
  if (!snapshot.resources.length) lines.push("Несекретных бинарных ресурсов не обнаружено.");
  const text = lines.join("\n") + "\n";
  if (Buffer.byteLength(text, "utf8") > 1024 * 1024)
    throw Object.assign(new Error("Resource context exceeds the safe file limit."), {code: "RESOURCE_LIMIT"});
  return text;
}
module.exports = {RESOURCE_CONTEXT_FILE, resourceContext};
