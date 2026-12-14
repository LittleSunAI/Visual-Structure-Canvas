"use strict";
const fs = require("fs/promises");

// The installed App Server restores tools from rollout metadata. Its resume
// schema does not accept dynamicTools. Read only the first metadata record;
// unavailable/foreign metadata cannot justify replacing a conversation.
async function threadHasDynamicTool(thread, name) {
  if (!thread?.path || !thread.id) return null;
  let file;
  try {
    file = await fs.open(thread.path, "r");
    let text = "";
    const chunk = Buffer.alloc(32768);
    while (text.length < 1024 * 1024) {
      const {bytesRead} = await file.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      text += chunk.subarray(0, bytesRead).toString("utf8");
      if (text.includes("\n")) break;
    }
    const record = JSON.parse(text.split("\n", 1)[0]);
    if (record.type !== "session_meta" || record.payload?.id !== thread.id || !Array.isArray(record.payload.dynamic_tools)) return null;
    return record.payload.dynamic_tools.some(tool => tool.name === name);
  } catch { return null; }
  finally { await file?.close(); }
}
module.exports = {threadHasDynamicTool};
