"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');

function emptyData() {
  return {schemaVersion: 1, threads: {}};
}

function normalizedData(value) {
  if (value?.schemaVersion !== 1 || !value.threads || typeof value.threads !== "object" || Array.isArray(value.threads)) throw Object.assign(new Error("Native usage source is invalid; automatic replacement is forbidden."), {code: "USAGE_SOURCE_INVALID"});
  const threads = Object.fromEntries(Object.entries(value.threads).map(([threadId, entry]) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || !Array.isArray(entry.tasks)) throw Object.assign(new Error("Native usage thread is invalid; automatic replacement is forbidden."), {code: "USAGE_SOURCE_INVALID"});
    return [threadId, {...entry, tasks: entry.tasks.map(task => task && typeof task === "object" ? {...task} : task)}];
  }));
  return {...value, threads};
}

async function writeJsonAtomic(file, value) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  let renamed = false;
  try {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        await fs.rename(temporary, file);
        renamed = true;
        break;
      } catch (error) {
        const transient = process.platform === "win32" && ["EPERM", "EBUSY", "EACCES"].includes(error?.code);
        if (!transient || attempt === 7) throw error;
        await new Promise(resolve => setTimeout(resolve, 15 * (2 ** attempt)));
      }
    }
  } finally {
    if (!renamed) await fs.rm(temporary, {force: true}).catch(() => {});
  }
}

class UsageStatisticsStore {
  constructor({filePathForProject, maxTasksPerThread = 120,readonlyRootForProject=null}) {
    if (typeof filePathForProject !== "function") throw new Error("UsageStatisticsStore needs a project file provider.");
    this.filePathForProject = filePathForProject;
    this.readonlyRootForProject=readonlyRootForProject;
    this.maxTasksPerThread = Math.max(10, Number(maxTasksPerThread) || 120);
    this.buckets = new Map();
    this.loads = new Map();
    this.writeQueues = new Map();
  }

  key(projectRoot) {
    return projectRoot ? path.resolve(projectRoot).toLowerCase() : "__global__";
  }

  async readReadonly(projectRoot,{threadIds,taskBinding=null,signal,maxBytes=8*1024*1024}={}){
    if(taskBinding!==null&&(!taskBinding||Object.keys(taskBinding).length!==2||!['taskId','runId'].every(key=>typeof taskBinding[key]==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(taskBinding[key]))))throw new TypeError('Statistics read needs exact native task/run binding.');
    if(threadIds!==undefined&&(!Array.isArray(threadIds)||threadIds.length>100||threadIds.some(id=>typeof id!=='string'||!id||id.length>250||/[\r\n\0]/u.test(id))))throw new TypeError('Statistics read needs exact bounded native thread identities.');
    if(threadIds===undefined&&taskBinding===null)throw new TypeError('Statistics read needs a native scope.');
    const filename=path.resolve(this.filePathForProject(projectRoot)),root=path.resolve(this.readonlyRootForProject?this.readonlyRootForProject(projectRoot):path.dirname(filename)),relative=path.relative(root,filename);
    if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Native statistics escaped its owner.');
    let canonicalRoot=null;try{canonicalRoot=await fs.realpath(root);}catch(error){if(error.code!=='ENOENT')throw error;}
    const key=value=>process.platform==='win32'?value.toLowerCase():value;
    const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink())throw new Error('Native statistics source is linked.');}catch(error){if(error.code!=='ENOENT')throw error;}}
      if(canonicalRoot!==null){if(key(await fs.realpath(root))!==key(canonicalRoot))throw new Error('Native statistics owner changed.');const actual=await fs.realpath(filename).catch(error=>error.code==='ENOENT'?null:Promise.reject(error));if(actual!==null&&key(actual)!==key(path.resolve(canonicalRoot,relative)))throw new Error('Native statistics escaped its canonical owner.');}
    };
    await check();const value=await new AtomicJsonStore({filePath:filename}).readBounded(null,{signal,maxBytes});await check();
    if(value===null)return {records:[],coverage:{complete:false,storeAbsent:true,reason:'USAGE_NOT_RECORDED'}};
    if(value.schemaVersion!==1||!value.threads||typeof value.threads!=='object'||Array.isArray(value.threads))throw new Error('Saved native statistics schema is invalid.');
    const records=[],issues=[],selected=new Set(threadIds===undefined?Object.keys(value.threads):threadIds);
    selectedThreads:for(const threadId of selected){const entry=value.threads[threadId];if(entry===undefined){issues.push({threadId,code:'USAGE_THREAD_NOT_RECORDED'});continue;}if(!entry||!Array.isArray(entry.tasks)){issues.push({threadId,code:'USAGE_THREAD_INVALID'});continue;}
      for(const task of entry.tasks){if(taskBinding&&(task?.taskId!==taskBinding.taskId||task?.runId!==taskBinding.runId))continue;if(!task||task.threadId!==threadId||typeof task.turnId!=='string'||!task.turnId){issues.push({threadId,code:'USAGE_TURN_INVALID'});continue;}
        if(records.length>=10000){issues.push({code:'USAGE_RECORD_LIMIT'});break selectedThreads;}const {_internal,...visible}=task;records.push(visible);
      }
    }
    return {records,coverage:{complete:!issues.length,issues,history:'retained-native',maxTasksPerThread:this.maxTasksPerThread,fullLifetimeKnown:false}};
  }

  async load(projectRoot) {
    const key = this.key(projectRoot);
    if (this.buckets.has(key)) return this.buckets.get(key);
    if (this.loads.has(key)) return this.loads.get(key);
    const operation = (async () => {
      let data = emptyData();
      try { data = normalizedData(JSON.parse(await fs.readFile(this.filePathForProject(projectRoot), "utf8"))); } catch (error) { if (error.code !== "ENOENT") throw error; }
      this.buckets.set(key, data);
      return data;
    })().finally(() => this.loads.delete(key));
    this.loads.set(key, operation);
    return operation;
  }

  async list(projectRoot, threadId) {
    if (!threadId) return [];
    const data = await this.load(projectRoot);
    return (data.threads[String(threadId)]?.tasks || []).map(task => JSON.parse(JSON.stringify(task)));
  }

  cachedList(projectRoot, threadId) {
    if (!threadId) return [];
    const data = this.buckets.get(this.key(projectRoot));
    return (data?.threads?.[String(threadId)]?.tasks || []).map(task => JSON.parse(JSON.stringify(task)));
  }

  cachedThreads(projectRoot) {
    const data = this.buckets.get(this.key(projectRoot));
    return JSON.parse(JSON.stringify(data?.threads || {}));
  }

  async upsert(projectRoot, task) {
    if (!task?.threadId || !task?.turnId) return null;
    const data = await this.load(projectRoot);
    const thread = data.threads[String(task.threadId)] ||= {tasks: []};
    const index = thread.tasks.findIndex(item => item.turnId === task.turnId);
    const incoming=JSON.parse(JSON.stringify(task));
    if (index >= 0) {
      const merged={...thread.tasks[index],...incoming};
      if(JSON.stringify(merged)===JSON.stringify(thread.tasks[index]))return JSON.parse(JSON.stringify(thread.tasks[index]));
      thread.tasks[index]=merged;
    } else thread.tasks.unshift(incoming);
    thread.tasks.sort((left, right) => Date.parse(right.startedAt || 0) - Date.parse(left.startedAt || 0));
    if (thread.tasks.length > this.maxTasksPerThread) thread.tasks.length = this.maxTasksPerThread;
    await this.save(projectRoot);
    return JSON.parse(JSON.stringify(thread.tasks.find(item => item.turnId === task.turnId)));
  }

  async removeThread(projectRoot, threadId) {
    const data = await this.load(projectRoot);
    if(!Object.prototype.hasOwnProperty.call(data.threads,String(threadId)))return false;
    delete data.threads[String(threadId)];
    await this.save(projectRoot);
    return true;
  }

  async save(projectRoot) {
    const key = this.key(projectRoot);
    const file = this.filePathForProject(projectRoot);
    const data = await this.load(projectRoot);
    const previous = this.writeQueues.get(key) || Promise.resolve();
    const operation = previous.catch(() => {}).then(() => writeJsonAtomic(file, data));
    const tracked = operation.finally(() => {
      if (this.writeQueues.get(key) === tracked) this.writeQueues.delete(key);
    });
    this.writeQueues.set(key, tracked);
    await tracked;
  }
}

module.exports = {UsageStatisticsStore, writeJsonAtomic};
