"use strict";

const path = require("path");
const crypto = require("crypto");

const LEVELS = Object.freeze(["error", "important", "work", "diagnostic"]);
const LEVEL_WEIGHT = Object.freeze({error: 0, important: 1, work: 2, diagnostic: 3});
const DEFAULT_SETTINGS = Object.freeze({enabled: true, persistToFile: true, level: "work"});
const MAX_MEMORY_ENTRIES = 2000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ROTATED_SEGMENTS = 5;
const SENSITIVE_DATA_KEYS = new Set(["authorization","apikey","api_key","access_token","refreshtoken","refresh_token","token","secret","password","prompt","content","body","text","rawoutput","stdout","stderr","stack","filecontent","developerinstructions"]);
const SAFE_DATA_KEYS = new Set([
  "accessmode","action","activeoperations","activetaskid","activethreadid","activeturnid","arraybuffers","attachments","audiodurationseconds","availablecount","attempt","category","code","controlplaneroot","copied","copiedsystemfiles","count","counts","cpu","crashdumpid","createdat","delayms","developerinstructionhash","documents","durationms","error","exitcode","external","generation","haslocalcopy","heapdescriptors","heaptotal","heapused","httpstatus","id","idlewakeupspersecond","implementationpackageid","implementationsessionid","includechanged","instructionscope","instructionsources","jobid","kind","memory","messageid","metrics","mode","modelid","name","newpid","observedpermissionprofileid","observedruntimeworkspaceroots","observedworkingroot","oldpid","operationid","outputschemahash","ownerid","ownerkind","packageid","path","peakworkingsetsize","pendingrpc","percentcpuusage","phase","pid","privatebytes","process","processtype","projectid","provider","queue","queues","readableroots","reason","reasoningeffort","recoverable","repaired","requestedmodelid","requestedpermissionprofileid","requestedreasoningeffort","resolvedmodelid","resolvedreasoningeffort","retryafterms","revision","role","rootscope","rss","runid","scope","sessionid","sha256","sharedbytes","size","sizes","stage","status","stopped","tag","taskid","technicalmessage","threadid","turnid","txid","type","updatedat","uptimems","usage","value","version","windowtype","workingroot","workingsetsize","writableroots","writes"
]);

function safeLevel(value) { return LEVELS.includes(value) ? value : "work"; }
function redactText(value) {
  return String(value ?? "")
    .replace(/\bBearer\s+[^\s,;]+/giu, "Bearer [REDACTED]")
    .replace(/\bsk-[a-z0-9_-]{8,}\b/giu, "[REDACTED]")
    .replace(/\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b/giu, "[REDACTED]")
    .replace(/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)\s*[:=]\s*([^\s,;]+)/giu, "$1=[REDACTED]");
}
function cleanText(value, maximum = 1200) { return redactText(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").slice(0, maximum); }
function cleanData(value, depth = 0) {
  if (value === undefined || value === null) return null;
  if (depth > 4) return "[DEPTH_LIMIT]";
  if (typeof value === "string") return cleanText(value, 1200);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map(item => cleanData(item, depth + 1));
  if (typeof value !== "object") return cleanText(value, 200);
  const result = {};
  let omitted = 0;
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const key = cleanText(rawKey, 80);
    const normalized = key.replace(/[^a-z0-9_]/giu, "").toLowerCase();
    if (!key || SENSITIVE_DATA_KEYS.has(normalized) || !SAFE_DATA_KEYS.has(normalized)) { omitted += 1; continue; }
    result[key] = cleanData(rawValue, depth + 1);
  }
  if (omitted) result.omittedFields = omitted;
  return result;
}

class ApplicationLogService {
  constructor({fs, userDataPath, getProjectRoot = () => null, projectLogsDirectoryProvider = null, maxFileBytes = MAX_FILE_BYTES, maxRotatedSegments = MAX_ROTATED_SEGMENTS} = {}) {
    if (!fs) throw new Error("ApplicationLogService requires fs promises.");
    this.fs = fs;
    this.userDataPath = userDataPath;
    this.getProjectRoot = getProjectRoot;
    this.projectLogsDirectoryProvider = typeof projectLogsDirectoryProvider === "function" ? projectLogsDirectoryProvider : null;
    this.maxFileBytes = Math.max(1024, Number(maxFileBytes) || MAX_FILE_BYTES);
    this.maxRotatedSegments = Math.max(1, Math.min(20, Number(maxRotatedSegments) || MAX_ROTATED_SEGMENTS));
    this.settingsPath = path.join(userDataPath, "journal-settings.json");
    this.logsDirectory = path.join(userDataPath, "journal", "logs");
    this.settingsValue = {...DEFAULT_SETTINGS};
    this.entries = [];
    this.persistedEntries = new Map();
    this.historyLoadedDirectories = new Set();
    this.historyLoadPromises = new Map();
    this.listeners = new Set();
    this.writeChain = Promise.resolve();
    this.settingsChain = Promise.resolve();
    this.settingsLoad = null;
  }

  async load() {
    if(!this.settingsLoad)this.settingsLoad=(async()=>{try{const parsed=JSON.parse(await this.fs.readFile(this.settingsPath,"utf8"));this.settingsValue=this.normalizeSettings(parsed);}catch(error){if(error.code!=="ENOENT")throw error;this.settingsValue={...DEFAULT_SETTINGS};await this.saveSettings();}return this.settings();})();
    const pending=this.settingsLoad;
    try{return await pending;}catch(error){if(this.settingsLoad===pending)this.settingsLoad=null;throw error;}
  }

  normalizeSettings(patch = {}) {
    return {
      enabled: patch.enabled === undefined ? Boolean(this.settingsValue.enabled) : Boolean(patch.enabled),
      persistToFile: patch.persistToFile === undefined ? Boolean(this.settingsValue.persistToFile) : Boolean(patch.persistToFile),
      level: safeLevel(patch.level === undefined ? this.settingsValue.level : patch.level)
    };
  }

  settings() { return {...this.settingsValue, levels: LEVELS}; }
  async saveSettings() {
    await this.fs.mkdir(path.dirname(this.settingsPath), {recursive: true});
    const temporary=`${this.settingsPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try{await this.fs.writeFile(temporary,JSON.stringify(this.settings(),null,2),"utf8");await this.fs.rename(temporary,this.settingsPath);}catch(error){await this.fs.unlink(temporary).catch(()=>{});throw error;}
  }
  async updateSettings(patch = {}) {
    const operation=this.settingsChain.catch(()=>{}).then(async()=>{await this.load();const next=this.normalizeSettings(patch);if(JSON.stringify(next)===JSON.stringify(this.settingsValue))return this.settings();const before=this.settingsValue;this.settingsValue=next;try{await this.saveSettings();}catch(error){this.settingsValue=before;throw error;}this.emit({kind:"settings",settings:this.settings()});return this.settings();});this.settingsChain=operation;return operation;
  }

  shouldRecord(level) {
    return this.settingsValue.enabled && LEVEL_WEIGHT[safeLevel(level)] <= LEVEL_WEIGHT[this.settingsValue.level];
  }
  async record(input = {}) {
    const level = safeLevel(input.level);
    if (!this.shouldRecord(level)) return null;
    const entry = {
      id: `log_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      at: new Date().toISOString(),
      level,
      category: cleanText(input.category || "application", 80),
      action: cleanText(input.action || "event", 120),
      message: cleanText(input.message || "", 1200),
      projectRoot: input.global === true ? null : cleanText(input.projectRoot || this.getProjectRoot?.() || "", 800) || null,
      taskId: cleanText(input.taskId || "", 160) || null,
      capsuleId: cleanText(input.capsuleId || "", 160) || null,
      data: cleanData(input.data)
    };
    this.entries.push(entry);
    if (this.entries.length > MAX_MEMORY_ENTRIES) this.entries.splice(0, this.entries.length - MAX_MEMORY_ENTRIES);
    if (this.settingsValue.persistToFile) {
      this.writeChain = this.writeChain.then(() => this.appendToApplication(entry)).catch(() => {});
    }
    this.emit({kind: "entry", entry});
    return entry;
  }

  logPath(date = new Date(), projectRoot = null) {
    const day = date.toISOString().slice(0, 10);
    const directory = projectRoot && this.projectLogsDirectoryProvider
      ? path.resolve(this.projectLogsDirectoryProvider(projectRoot))
      : this.logsDirectory;
    return path.join(directory, `events-${day}.jsonl`);
  }
  async appendToApplication(entry) {
    const file = this.logPath(new Date(entry.at), entry.projectRoot);
    await this.fs.mkdir(path.dirname(file), {recursive: true});
    try {
      const info = await this.fs.stat(file);
      if (info.size >= this.maxFileBytes) await this.rotate(file);
    } catch (_) {}
    await this.fs.appendFile(file, `${JSON.stringify(entry)}\n`, "utf8");
  }
  segmentPath(file, index) { return file.replace(/\.jsonl$/i, `-${index}.jsonl`); }
  async rotate(file) {
    await this.fs.rm(this.segmentPath(file, this.maxRotatedSegments), {force: true}).catch(() => {});
    for (let index = this.maxRotatedSegments - 1; index >= 1; index -= 1) {
      const source = this.segmentPath(file, index), target = this.segmentPath(file, index + 1);
      await this.fs.rename(source, target).catch(error => { if (error?.code !== "ENOENT") throw error; });
    }
    await this.fs.rename(file, this.segmentPath(file, 1)).catch(error => { if (error?.code !== "ENOENT") throw error; });
  }

  list(filters = {}) {
    const limit = Math.max(1, Math.min(2000, Number(filters.limit) || 500));
    const text = String(filters.text || "").trim().toLowerCase();
    const level = filters.level && LEVELS.includes(filters.level) ? filters.level : "";
    const category = String(filters.category || "").trim().toLowerCase();
    const projectRoot = String(filters.projectRoot || "").trim();
    return this.entries.filter(entry => this.matchesFilters(entry, {text, level, category, projectRoot})).slice(-limit).reverse();
  }
  matchesFilters(entry, {text = "", level = "", category = "", projectRoot = ""} = {}) {
    if (level && entry.level !== level) return false;
    if (category && String(entry.category || "").toLowerCase() !== category) return false;
    if (projectRoot && entry.projectRoot !== projectRoot) return false;
    if (!text) return true;
    return `${entry.category} ${entry.action} ${entry.message} ${JSON.stringify(entry.data || "")}`.toLowerCase().includes(text);
  }
  async listWithHistory(filters = {}) {
    const limit = Math.max(1, Math.min(2000, Number(filters.limit) || 500));
    const text = String(filters.text || "").trim().toLowerCase();
    const level = filters.level && LEVELS.includes(filters.level) ? filters.level : "";
    const category = String(filters.category || "").trim().toLowerCase();
    const projectRoot = String(filters.projectRoot || "").trim();
    await this.loadPersistedHistory();
    const merged = new Map(this.persistedEntries);
    for (const entry of this.entries) merged.set(entry.id, entry);
    return [...merged.values()].filter(entry => this.matchesFilters(entry, {text, level, category, projectRoot})).sort((left, right) => String(right.at).localeCompare(String(left.at))).slice(0, limit);
  }
  async loadPersistedHistory() {
    const projectRoot = this.getProjectRoot?.() || null;
    const directories = [this.logsDirectory];
    if (projectRoot && this.projectLogsDirectoryProvider) directories.push(path.resolve(this.projectLogsDirectoryProvider(projectRoot)));
    await Promise.all([...new Set(directories)].map(async directory => {
      if (this.historyLoadedDirectories.has(directory)) return;
      if (!this.historyLoadPromises.has(directory)) {
        const operation = (async () => {
          try {
          const names = (await this.fs.readdir(directory).catch(() => [])).filter(name => /^events-.*\.jsonl$/i.test(name)).sort().slice(-20);
          for (const name of names) {
            const content = await this.fs.readFile(path.join(directory, name), "utf8");
            for (const line of content.split(/\r?\n/)) {
              if (!line.trim()) continue;
              try { const entry = JSON.parse(line); if (entry?.id && entry?.at) this.persistedEntries.set(entry.id, entry); } catch (_) {}
            }
          }
          } catch (_) {}
          this.historyLoadedDirectories.add(directory);
        })().finally(() => this.historyLoadPromises.delete(directory));
        this.historyLoadPromises.set(directory, operation);
      }
      await this.historyLoadPromises.get(directory);
    }));
    return this.persistedEntries;
  }
  // Compatibility for existing IPC consumers. History is now global to this application,
  // while projectRoot remains only an optional filter on individual entries.
  async listWithProjectHistory(filters = {}) { return this.listWithHistory(filters); }
  summary() {
    const counts = Object.fromEntries(LEVELS.map(level => [level, 0]));
    for (const entry of this.entries) counts[entry.level] += 1;
    return {settings: this.settings(), total: this.entries.length, counts, logsDirectory: this.logsDirectory};
  }
  clearMemory() { this.entries = []; this.emit({kind: "cleared"}); }
  async exportJson(file, entries = this.entries) {
    const payload = {schemaVersion: 1, exportedAt: new Date().toISOString(), summary: this.summary(), entries: Array.isArray(entries) ? entries : this.entries};
    await this.fs.mkdir(path.dirname(file), {recursive: true});
    await this.fs.writeFile(file, JSON.stringify(payload, null, 2), "utf8");
    return {file, count: payload.entries.length};
  }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit(change) { for (const listener of this.listeners) { try { listener(change); } catch (_) {} } }
}

module.exports = {ApplicationLogService, DEFAULT_SETTINGS, LEVELS, cleanData, cleanText};
