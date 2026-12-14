"use strict";
const crypto = require("node:crypto"), fs = require("node:fs/promises"), path = require("node:path");
const HASH = /^[a-f0-9]{64}$/u;
function broken() { throw Object.assign(new Error("Saved role answer is unavailable."), {code: "RECOVERY_REQUIRED"}); }
/** Private journal storage only; old inline answers remain readable. */
class AuthoredResponseStore {
  constructor(root) { this.root = root; this.written = new Set(); }
  referenceIfSaved(response) {
    if(!response||typeof response!=='object')return null;
    try{const hash=Object.hasOwn(response,'savedAnswer')&&Object.keys(response).length===1&&HASH.test(response.savedAnswer)?response.savedAnswer:typeof response.text==='string'?crypto.createHash('sha256').update(JSON.stringify(response)).digest('hex'):null;
      return hash&&this.written.has(hash)?{savedAnswer:hash}:null;
    }catch{return null;}
  }
  async save(response) {
    const body = JSON.stringify(response), hash = crypto.createHash("sha256").update(body).digest("hex");
    if (!this.written.has(hash)) {
      await fs.mkdir(this.root, {recursive: true});
      const file = path.join(this.root, `${hash}.json`);
      // Publish a complete immutable answer before any checkpoint can refer to it.
      const temporary = `${file}.${process.pid}.${crypto.randomBytes(5).toString("hex")}.tmp`;
      try {
        await fs.writeFile(temporary, body, {flag: "wx"});
        try { await fs.link(temporary, file); }
        catch (error) {
          if (error.code !== "EEXIST") throw error;
          if (await fs.readFile(file, "utf8") !== body) broken();
        }
      } finally { await fs.rm(temporary, {force: true}); }
      this.written.add(hash);
    }
    return {savedAnswer: hash};
  }
  async load(response) {
    if (!response || !Object.hasOwn(response, "savedAnswer")) return response;
    if (Object.keys(response).length !== 1 || !HASH.test(response.savedAnswer)) broken();
    let body;
    try { body = await fs.readFile(path.join(this.root, `${response.savedAnswer}.json`), "utf8"); }
    catch (error) { if (error.code === "ENOENT") broken(); throw error; }
    if (crypto.createHash("sha256").update(body).digest("hex") !== response.savedAnswer) broken();
    let value; try { value = JSON.parse(body); } catch { broken(); }
    if (!value || typeof value.text !== "string") broken();
    this.written.add(response.savedAnswer);
    return value;
  }
  async loadReadonly(response,{signal,maxBytes=4*1024*1024}={}) {
    signal?.throwIfAborted();
    if(!response||!Object.hasOwn(response,'savedAnswer'))return response;
    if(Object.keys(response).length!==1||!HASH.test(response.savedAnswer))broken();
    const file=path.join(this.root,`${response.savedAnswer}.json`),check=async()=>{
      for(const item of [path.dirname(this.root),this.root,file])try{if((await fs.lstat(item)).isSymbolicLink())broken();}catch(error){if(error.code!=='ENOENT')throw error;}
    };
    await check();const stored=await new (require('../multi-project/atomic-json-store').AtomicJsonStore)({filePath:file}).readBounded(null,{signal,maxBytes,withSource:true});await check();
    if(!stored||stored.sha256!==`sha256:${response.savedAnswer}`||typeof stored.value?.text!=='string')broken();
    return stored.value;
  }
  async transform(session, save) {
    const result = structuredClone(session);
    for (const call of Object.values(result?.runState?.authoringJournal?.calls || {}))
      for (const field of ["response", "previousResponse"]) if (call?.[field])
        call[field] = save ? await this.save(call[field]) : await this.load(call[field]);
    return result;
  }
}
module.exports = {AuthoredResponseStore};
