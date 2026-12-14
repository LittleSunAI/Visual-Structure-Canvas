"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

const locks = new Map();

function withLock(key, operation) {
  const normalized = path.resolve(key).toLowerCase();
  const prior = locks.get(normalized) || Promise.resolve();
  const next = prior.catch(() => {}).then(operation);
  const tracked = next.finally(() => { if (locks.get(normalized) === tracked) locks.delete(normalized); });
  locks.set(normalized, tracked);
  return tracked;
}

async function readJson(file, fallback = null) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) { if (error?.code === "ENOENT") return fallback; throw error; }
}

async function readText(file, fallback = "") {
  try { return await fs.readFile(file, "utf8"); }
  catch (error) { if (error?.code === "ENOENT") return fallback; throw error; }
}

async function writeAtomic(file, content, options = {}) {
  const root=require('./deletion-fence').workspaceRootFor(file);
  const operation=async()=>{if(root)await require('./deletion-fence').assertNotDeleted(root);return writeAtomicUnfenced(file,content,options);};
  return root?withLock(root+'.delete-fence',operation):operation();
}
async function writeAtomicUnfenced(file, content, {assertCurrent,beforeCommit} = {}) {
  if(assertCurrent!==undefined&&typeof assertCurrent!=='function')throw new TypeError('Native publication guard must be a trusted synchronous callback.');
  if(beforeCommit!==undefined&&typeof beforeCommit!=='function')throw new TypeError('Native publication guard must be a trusted callback.');
  return withLock(file, async () => {
    await fs.mkdir(path.dirname(file), {recursive: true});
    const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    await fs.writeFile(temporary, content, "utf8");
    let renamed = false;
    try {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try { await beforeCommit?.();assertCurrent?.();await fs.rename(temporary, file); renamed = true; break; }
        catch (error) {
          if (process.platform !== "win32" || !["EPERM", "EBUSY", "EACCES"].includes(error?.code) || attempt === 7) throw error;
          await new Promise(resolve => setTimeout(resolve, 15 * (2 ** attempt)));
        }
      }
    } finally { if (!renamed) await fs.rm(temporary, {force: true}).catch(() => {}); }
  });
}

function writeJsonAtomic(file, value, options) { return writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`, options); }
function sha256(content) { return crypto.createHash("sha256").update(content).digest("hex"); }
function now() { return new Date().toISOString(); }

module.exports = {withLock, readJson, readText, writeAtomic, writeJsonAtomic, sha256, now};
