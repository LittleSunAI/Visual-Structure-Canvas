"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {readNativeBytes,readBoundedBuffer,createNativeReadBudget}=require('../multi-project/bounded-file-read');

const TYPES = new Set(["message", "file", "check", "error", "control", "note"]);
const OWNER_TYPES = new Set(["project-workflow", "project-check", "idea-architect"]);
const MAX_TEXT = 8000;

function digest(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function identity(value, name) {
  const text = String(value || "");
  if (!text || text.length > 250 || /[\r\n\0]/u.test(text)) throw new Error(`Invalid journal ${name}.`);
  return text;
}
function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return Boolean(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
function readError(message,code='WORK_JOURNAL_READ_INVALID'){return Object.assign(new Error(message),{code});}
const sourceIdentity=stat=>({dev:stat.dev,ino:stat.ino,size:stat.size,mtimeMs:stat.mtimeMs,ctimeMs:stat.ctimeMs});

class WorkJournalStore {
  constructor({dataRoot, onAppend = null, projectRootProvider = null} = {}) {
    if (!path.isAbsolute(String(dataRoot || ""))) throw new Error("Work journal needs an absolute dataRoot.");
    this.root = path.join(path.resolve(dataRoot), "work-journal");
    this.onAppend = onAppend;
    this.projectRootProvider = projectRootProvider;
    this.queues = new Map();
    this.seen = new Map();
    this.incompleteTail = new Set();
  }

  file(projectId, ownerType, ownerId) {
    const project = identity(projectId, "projectId");
    if (!OWNER_TYPES.has(ownerType)) throw new Error("Invalid journal ownerType.");
    const owner = identity(ownerId, "ownerId");
    return path.join(this.root, digest(project), ownerType, `${digest(owner)}.jsonl`);
  }

  async append(input) {
    const projectId = identity(input?.projectId, "projectId");
    const ownerType = String(input?.ownerType || "");
    const ownerId = identity(input?.ownerId, "ownerId");
    const sourceId = identity(input?.sourceId, "sourceId");
    const file = this.file(projectId, ownerType, ownerId);
    const record = {
      schemaVersion:"WorkJournalEntry.v1",
      id:digest(`${projectId}\0${ownerType}\0${ownerId}\0${sourceId}`),
      projectId, ownerType, ownerId, sourceId,
      type:TYPES.has(input.type) ? input.type : "note",
      importance:input.importance === "key" ? "key" : "detail",
      at:String(input.at || new Date().toISOString()),
      text:String(input.text || "").slice(0, MAX_TEXT),
      role:input.role ? String(input.role).slice(0, 80) : null,
      stage:input.stage ? String(input.stage).slice(0, 80) : null,
      threadId:input.threadId ? String(input.threadId) : null,
      turnId:input.turnId ? String(input.turnId) : null,
      files:Array.isArray(input.files) ? input.files.slice(0, 100).map(item => ({
        path:String(item.path || "").slice(0, 500),
        change:["added", "modified", "deleted"].includes(item.change) ? item.change : "modified",
        expectedDigest:item.expectedDigest ? String(item.expectedDigest) : null,
        versionId:item.versionId ? String(item.versionId) : null
      })) : []
    };
    const previous = this.queues.get(file) || Promise.resolve();
    const pending = previous.catch(() => {}).then(async () => {
      let seen = this.seen.get(file);
      if (!seen) {
        seen = new Set();
        try {
          const current = await fs.readFile(file, "utf8");
          if (current && !current.endsWith("\n")) this.incompleteTail.add(file);
          for (const line of current.split("\n")) {
            if (!line.trim()) continue;
            try { const old = JSON.parse(line); if (old.id) seen.add(old.id); } catch (_) {}
          }
        } catch (error) { if (error.code !== "ENOENT") throw error; }
        this.seen.set(file, seen);
      }
      if (seen.has(record.id)) return {record, added:false};
      await fs.mkdir(path.dirname(file), {recursive:true});
      await fs.appendFile(file, `${this.incompleteTail.has(file)?"\n":""}${JSON.stringify(record)}\n`, "utf8");
      this.incompleteTail.delete(file);
      seen.add(record.id);
      this.onAppend?.({projectId, ownerType, ownerId, id:record.id});
      return {record, added:true};
    });
    this.queues.set(file, pending);
    try { return await pending; }
    finally { if (this.queues.get(file) === pending) this.queues.delete(file); }
  }

  async page({projectId, ownerType, ownerId, filter = "all", density = "all", cursor = null, limit = 30} = {}) {
    const file = this.file(projectId, ownerType, ownerId);
    const requested = Math.max(1, Math.min(100, Number(limit) || 30));
    const selected = filter === "all" || TYPES.has(filter) ? filter : "all";
    const selectedDensity = ["key", "work", "all"].includes(density) ? density : "all";
    const included = item => selectedDensity === "all" || selectedDensity === "work" && item.type !== "file" || selectedDensity === "key" && (item.importance === "key" || !item.importance && ["message", "check", "error"].includes(item.type));
    let handle;
    try { handle = await fs.open(file, "r"); }
    catch (error) { if (error.code === "ENOENT") return {items:[], cursor:null}; throw error; }
    try {
      const size = (await handle.stat()).size;
      let position = cursor == null ? size : Math.max(0, Math.min(size, Number(cursor) || 0));
      let carry = Buffer.alloc(0);
      const items = [];
      while (position > 0) {
        const start = Math.max(0, position - 65536);
        const chunk = Buffer.alloc(position - start);
        await handle.read(chunk, 0, chunk.length, start);
        const data = Buffer.concat([chunk, carry]);
        let end = data.length;
        for (let i = data.length - 1; i >= 0; i--) {
          if (data[i] !== 10) continue;
          const line = data.subarray(i + 1, end).toString("utf8").trim();
          end = i;
          if (!line) continue;
          let item;
          try { item = JSON.parse(line); } catch (_) { continue; }
          if (item.projectId !== projectId || item.ownerType !== ownerType || item.ownerId !== ownerId) continue;
          if (selected !== "all" && item.type !== selected) continue;
          if (!included(item)) continue;
          items.push(item);
          if (items.length >= requested) return {items, cursor:start + i > 0 ? start + i : null};
        }
        carry = data.subarray(0, end);
        position = start;
      }
      if (carry.length) {
        try {
          const item = JSON.parse(carry.toString("utf8").trim());
          if (item.projectId === projectId && item.ownerType === ownerType && item.ownerId === ownerId && (selected === "all" || item.type === selected) && included(item)) items.push(item);
        } catch (_) {}
      }
      return {items, cursor:null};
    } finally { await handle.close(); }
  }

  // Independent passive cursor API. Does not populate seen/incompleteTail or
  // wait for append queues. Sparse filters have the same finite byte budget.
  async pageReadonly({projectId,ownerType,ownerId,filter='all',density='all',cursor=null,limit=30,signal,maxBytes=1024*1024,maxLineBytes=256*1024}={}){
    const file=this.file(projectId,ownerType,ownerId),relative=path.relative(this.root,file),key=value=>process.platform==='win32'?value.toLowerCase():value;
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(maxLineBytes)||maxLineBytes<1||maxLineBytes>1024*1024||!['all',...TYPES].includes(filter)||!['key','work','all'].includes(density))throw readError('Invalid native journal read options.');
    const budget=createNativeReadBudget(maxBytes);
    return budget.run(async()=>{
      signal?.throwIfAborted();let handle,base;
      const check=async()=>{if(key(await fs.realpath(this.root))!==key(base))throw readError('Native journal root changed.','WORK_JOURNAL_READ_CHANGED');let current=this.root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);if((await fs.lstat(current)).isSymbolicLink()||key(await fs.realpath(current))!==key(path.resolve(base,path.relative(this.root,current))))throw readError('Native journal namespace is linked.');}};
      try{base=await fs.realpath(this.root);await check();handle=await fs.open(file,'r');}catch(error){if(error.code==='ENOENT'&&cursor===null)return {items:[],cursor:null,coverage:{complete:false,code:'WORK_JOURNAL_NOT_RECORDED'},readIo:budget.snapshot()};throw error;}
      try{
        const before=sourceIdentity(await handle.stat());
        if(cursor!==null&&(!cursor||typeof cursor!=='object'||cursor.filter!==filter||cursor.density!==density||!Number.isSafeInteger(cursor.position)||cursor.position<1||cursor.position>before.size||JSON.stringify(cursor.source)!==JSON.stringify(before)))throw readError('Native journal cursor is stale.','WORK_JOURNAL_READ_CHANGED');
        const initialEnd=cursor?.position??before.size,items=[],issues=[];let position=initialEnd,remainingEnd=initialEnd,carry=Buffer.alloc(0),limited=false,rejected=0;
        const invalid=()=>{rejected++;if(issues.length<100)issues.push({code:'WORK_JOURNAL_ENTRY_INVALID'});};
        const include=item=>(filter==='all'||item.type===filter)&&(density==='all'||density==='work'&&item.type!=='file'||density==='key'&&(item.importance==='key'||!item.importance&&['message','check','error'].includes(item.type)));
        const parse=bytes=>{
          if(!bytes.length)return;
          if(bytes.length>maxLineBytes)throw readError('Native journal line exceeds its byte budget.','WORK_JOURNAL_READ_LIMIT');
          let item;try{item=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{invalid();return;}
          if(!item||item.schemaVersion!=='WorkJournalEntry.v1'||item.projectId!==projectId||item.ownerType!==ownerType||item.ownerId!==ownerId||typeof item.sourceId!=='string'||item.id!==digest(`${projectId}\0${ownerType}\0${ownerId}\0${item.sourceId}`)||!TYPES.has(item.type)||typeof item.text!=='string'||!Array.isArray(item.files)){invalid();return;}
          if(include(item))items.push(item);
        };
        while(position>0&&items.length<limit){
          signal?.throwIfAborted();const available=maxBytes-budget.snapshot().bytesRead;
          if(available<1){limited=true;break;}
          const length=Math.min(65536,position,available),start=position-length,chunk=Buffer.alloc(length),{bytesRead}=await readNativeBytes(handle,chunk,0,length,start);
          if(bytesRead!==length)throw readError('Native journal changed during read.','WORK_JOURNAL_READ_CHANGED');
          const data=Buffer.concat([chunk,carry]);
          if(!data.length||data.at(-1)!==10)throw readError('Native journal has an incomplete final line.');
          let end=data.length-1;
          for(let index=end-1;index>=0;index--)if(data[index]===10){parse(data.subarray(index+1,end));end=index;remainingEnd=start+index+1;if(items.length>=limit)break;}
          position=start;
          if(items.length>=limit)break;
          carry=data.subarray(0,end+1);
          if(carry.length>maxLineBytes+1)throw readError('Native journal line exceeds its byte budget.','WORK_JOURNAL_READ_LIMIT');
          if(position===0){parse(carry.subarray(0,carry.length-1));remainingEnd=0;}
        }
        if(limited&&remainingEnd===initialEnd)throw readError('Native journal page cannot advance within its read budget.','WORK_JOURNAL_READ_LIMIT');
        await check();const after=sourceIdentity(await handle.stat()),named=sourceIdentity(await fs.stat(file));
        if(JSON.stringify(before)!==JSON.stringify(after)||JSON.stringify(before)!==JSON.stringify(named))throw readError('Native journal changed during read.','WORK_JOURNAL_READ_CHANGED');
        return {items,cursor:remainingEnd>0?{position:remainingEnd,source:before,filter,density}:null,sourceRevision:before,coverage:{complete:!limited&&!rejected,scanLimited:limited,rejected,issues},readIo:budget.snapshot()};
      }finally{await handle.close();}
    });
  }

  async readFileReadonly({projectId,ownerType,ownerId,entryId,relativePath,versionId=null,projectRoot=null,cursor=null,signal,maxBytes=1024*1024,maxReadBytes=4*1024*1024}={}){
    identity(projectId,'projectId');identity(ownerId,'ownerId');
    if(!/^[a-f0-9]{64}$/u.test(String(entryId||''))||typeof relativePath!=='string'||!relativePath||relativePath.length>500||/[\0\r\n:]/u.test(relativePath)||path.isAbsolute(relativePath)||versionId!==null&&!/^[a-f0-9]{64}$/u.test(String(versionId)))throw readError('Exact native journal file reference is invalid.','TARGET_MISMATCH');
    const budget=createNativeReadBudget(maxReadBytes);
    return budget.run(async()=>{
      let reference=null,pageCursor=cursor,journalSource=null;
      for(let index=0;index<10&&!reference;index++){
        const page=await this.pageReadonly({projectId,ownerType,ownerId,filter:'file',cursor:pageCursor,limit:100,signal}),entry=page.items.find(item=>item.id===entryId);
        if(entry){reference=entry.files.find(item=>item.path===relativePath&&(versionId===null||item.versionId===versionId));journalSource=page.sourceRevision;break;}
        if(page.cursor===null)break;pageCursor=page.cursor;
      }
      if(!reference)throw readError('File is not in the selected bounded native journal page.','CENTER_DETAIL_UNAVAILABLE');
      if(versionId===null&&!path.isAbsolute(String(projectRoot||'')))throw readError('Current file needs its captured native project root.','CENTER_DETAIL_UNAVAILABLE');
      const root=versionId===null?path.resolve(projectRoot):this.root,target=versionId===null?path.resolve(root,relativePath):path.join(root,digest(projectId),'versions',versionId+'.txt');
      if(!inside(root,target))throw readError('Journal file escaped its captured native root.','TARGET_MISMATCH');
      const base=await fs.realpath(root),key=value=>process.platform==='win32'?value.toLowerCase():value,relative=path.relative(root,target);
      const check=async()=>{if(key(await fs.realpath(root))!==key(base))throw readError('Native file root changed.','WORK_JOURNAL_READ_CHANGED');let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);if((await fs.lstat(current)).isSymbolicLink()||key(await fs.realpath(current))!==key(path.resolve(base,path.relative(root,current))))throw readError('Native file namespace is linked.','TARGET_MISMATCH');}};
      await check();const handle=await fs.open(target,'r');let bytes;
      try{const before=await handle.stat();if(!before.isFile())throw readError('Native preview is not a file.');bytes=await readBoundedBuffer(handle,{signal,maxBytes});await check();const after=await handle.stat(),named=await fs.stat(target);if(JSON.stringify(sourceIdentity(before))!==JSON.stringify(sourceIdentity(after))||JSON.stringify(sourceIdentity(before))!==JSON.stringify(sourceIdentity(named))||bytes.length!==before.size)throw readError('Native file changed during read.','WORK_JOURNAL_READ_CHANGED');}finally{await handle.close();}
      const sha256=digest(bytes);if(versionId!==null&&sha256!==versionId)throw readError('Saved native file version is corrupt.');
      const binary=bytes.includes(0);let content=null;if(!binary){try{content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw readError('Native file is not valid UTF-8.');}}
      return {entryId,relativePath,versionId,kind:binary?'binary':'text',content,bytes:bytes.length,sha256,version:versionId===null?'current-owned-file':'saved-journal-version',matchesRecordedDigest:reference.expectedDigest?sha256===String(reference.expectedDigest).replace(/^sha256:/u,''):null,sourceRevision:{journal:journalSource,sha256},coverage:{complete:!binary,...(binary?{code:'WORK_JOURNAL_BINARY_PREVIEW_UNAVAILABLE'}:{})},readIo:budget.snapshot()};
    });
  }

  async saveVersion({projectId, root, relativePath, expectedDigest, maxBytes = 262144}) {
    const project = identity(projectId, "projectId");
    const base = await fs.realpath(path.resolve(root));
    const requested = path.resolve(base, String(relativePath || ""));
    if (!inside(base, requested)) return null;
    let actual;
    try { actual = await fs.realpath(requested); } catch (_) { return null; }
    if (!inside(base, actual)) return null;
    const stat = await fs.stat(actual);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const bytes = await fs.readFile(actual);
    if (bytes.includes(0) || digest(bytes) !== String(expectedDigest || "").replace(/^sha256:/u, "")) return null;
    const target = path.join(this.root, digest(project), "versions", `${digest(bytes)}.txt`);
    await fs.mkdir(path.dirname(target), {recursive:true});
    await fs.writeFile(target, bytes, {flag:"wx"}).catch(error => { if (error.code !== "EEXIST") throw error; });
    return digest(bytes);
  }

  async readFile({projectId, ownerType, ownerId, entryId, relativePath, versionId = null, maxBytes = 1048576}) {
    const project = identity(projectId, "projectId");
    if (!/^[a-f0-9]{64}$/u.test(String(entryId || ""))) throw new Error("Journal file reference is missing.");
    let reference = null, cursor = null;
    do {
      const page = await this.page({projectId:project, ownerType, ownerId, filter:"file", cursor, limit:100});
      const entry = page.items.find(item => item.id === entryId);
      if (entry) { reference = entry.files?.find(item => item.path === relativePath && (!versionId || item.versionId === versionId)); break; }
      cursor = page.cursor;
    } while (cursor !== null);
    if (!reference) throw new Error("File does not belong to this journal entry.");
    let target;
    if (versionId) {
      if (!/^[a-f0-9]{64}$/u.test(String(versionId))) throw new Error("Invalid saved version.");
      target = path.join(this.root, digest(project), "versions", `${versionId}.txt`);
    } else {
      if (!this.projectRootProvider) throw new Error("Project root is unavailable.");
      const base = await fs.realpath(path.resolve(await this.projectRootProvider(project)));
      const requested = path.resolve(base, String(relativePath || ""));
      if (!inside(base, requested)) throw new Error("File is outside the project.");
      target = await fs.realpath(requested);
      if (!inside(base, target)) throw new Error("File is outside the project.");
    }
    const stat = await fs.stat(target);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("File is unavailable or too large to preview.");
    const bytes = await fs.readFile(target);
    if (bytes.includes(0)) throw new Error("Binary file cannot be previewed as text.");
    if (versionId && digest(bytes) !== versionId) throw new Error("Saved version is damaged.");
    return {content:bytes.toString("utf8"), relativePath:String(relativePath || ""), versionId:versionId || null};
  }
}

module.exports = {WorkJournalStore};
