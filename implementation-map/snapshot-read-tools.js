"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const {actualSourcePath} = require("./source-policy");

const tools = Object.freeze([
  {type:"function",name:"map_snapshot_list",description:"List files in the prepared, redacted source snapshot. Only this snapshot is available. Use offset to continue a long list.",inputSchema:{type:"object",properties:{offset:{type:"integer",minimum:0}},required:[],additionalProperties:false}},
  {type:"function",name:"map_snapshot_read",description:"Read source or prior documentation from the prepared snapshot by its relative path. Returns at most 24000 characters; use nextOffset as offset to continue. No live project access, execution or writes.",inputSchema:{type:"object",properties:{path:{type:"string"},offset:{type:"integer",minimum:0}},required:["path"],additionalProperties:false}}
]);

function fail(code) { throw Object.assign(new Error(code), {code}); }

// Windows' elevated shell rejects deny-root profiles. These two bounded host
// reads keep that profile intact and never grant a shell broader filesystem access.
function createSnapshotReader(root, signal) {
  if (!path.isAbsolute(root || "")) throw new TypeError("Snapshot root must be absolute.");
  root = path.resolve(root);
  const check = () => { if (signal?.aborted) fail("CANCELLED"); };
  async function checked(relative) {
    check();
    actualSourcePath(relative);
    if ((await fs.realpath(root)) !== root) fail("SNAPSHOT_STALE");
    let target = root;
    for (const part of relative.split("/")) {
      target = path.join(target, part);
      if ((await fs.lstat(target)).isSymbolicLink()) fail("SNAPSHOT_STALE");
    }
    const resolved = await fs.realpath(target);
    const inside = path.relative(root, resolved);
    if (!inside || inside.startsWith(".." + path.sep) || inside === ".." || path.isAbsolute(inside)) fail("SNAPSHOT_STALE");
    check();
    return target;
  }
  let sourceReadCount = 0;
  return {root, tools, get sourceReadCount() { return sourceReadCount; }, async handleTool(name, args = {}) {
    check();
    if (name === "map_snapshot_list") {
      const offset = args.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0) fail("INVALID_SNAPSHOT_REQUEST");
      const files = [], pending = [""];
      while (pending.length) {
        check();
        const relative = pending.shift();
        const directory = relative ? await checked(relative) : root;
        if (!relative && (await fs.realpath(root)) !== root) fail("SNAPSHOT_STALE");
        for (const entry of await fs.readdir(directory, {withFileTypes:true})) {
          if (entry.isSymbolicLink()) fail("SNAPSHOT_STALE");
          const name = relative ? relative + "/" + entry.name : entry.name;
          actualSourcePath(name);
          if (entry.isDirectory()) pending.push(name);
          else if (entry.isFile()) files.push(name);
          if (files.length + pending.length > 50000) fail("RESOURCE_LIMIT");
        }
      }
      files.sort();
      return {files:files.slice(offset, offset + 200),total:files.length,nextOffset:offset + 200 < files.length ? offset + 200 : null};
    }
    if (name !== "map_snapshot_read") fail("UNKNOWN_SNAPSHOT_TOOL");
    const offset = args.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) fail("INVALID_SNAPSHOT_REQUEST");
    const target = await checked(args.path);
    const handle = await fs.open(target, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024) fail("RESOURCE_LIMIT");
      const buffer = await handle.readFile();
      if (buffer.length > 8 * 1024 * 1024) fail("RESOURCE_LIMIT");
      check();
      const text = buffer.toString("utf8");
      if (text.includes("\0")) fail("INVALID_SNAPSHOT_REQUEST");
      if (!args.path.startsWith(".vsc-")) sourceReadCount += 1;
      return {path:args.path,offset,totalCharacters:text.length,text:text.slice(offset,offset+24000),nextOffset:offset+24000 < text.length ? offset+24000 : null};
    } finally { await handle.close(); }
  }};
}

module.exports = {createSnapshotReader, SNAPSHOT_READ_TOOLS:tools};
