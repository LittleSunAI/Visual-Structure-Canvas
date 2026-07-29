"use strict";

const path = require("path");
const crypto = require("crypto");

const LEVELS = Object.freeze(["error", "important", "work", "diagnostic"]);
const LEVEL_WEIGHT = Object.freeze({error: 0, important: 1, work: 2, diagnostic: 3});
const DEFAULT_SETTINGS = Object.freeze({enabled: true, persistToFile: true, level: "work"});
const MAX_MEMORY_ENTRIES = 2000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

function safeLevel(value) { return LEVELS.includes(value) ? value : "work"; }
function cleanText(value, maximum = 1200) { return String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").slice(0, maximum); }
function cleanData(value) {
  if (value === undefined || value === null) return null;
  try {
    const text = JSON.stringify(value);
    return text.length <= 12000 ? JSON.parse(text) : {truncated: true, preview: text.slice(0, 12000)};
  } catch (_) {
    return {unserializable: true, preview: cleanText(value, 12000)};
  }
}

class ApplicationLogService {
  constructor({fs, userDataPath, getProjectRoot = () => null} = {}) {
    if (!fs) throw new Error("ApplicationLogService requires fs promises.");
    this.fs = fs;
    this.userDataPath = userDataPath;
    this.getProjectRoot = getProjectRoot;
    this.settingsPath = path.join(userDataPath, "journal-settings.json");
    this.logsDirectory = path.join(userDataPath, "journal", "logs");
    this.settingsValue = {...DEFAULT_SETTINGS};
    this.entries = [];
    this.persistedEntries = new Map();
    this.historyLoaded = false;
    this.historyLoadPromise = null;
    this.listeners = new Set();
    this.writeChain = Promise.resolve();
  }

  async load() {
    try {
      const parsed = JSON.parse(await this.fs.readFile(this.settingsPath, "utf8"));
      this.settingsValue = this.normalizeSettings(parsed);
    } catch (_) {
      this.settingsValue = {...DEFAULT_SETTINGS};
      await this.saveSettings();
    }
    return this.settings();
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
    await this.fs.writeFile(this.settingsPath, JSON.stringify(this.settings(), null, 2), "utf8");
  }
  async updateSettings(patch = {}) {
    this.settingsValue = this.normalizeSettings(patch);
    await this.saveSettings();
    this.emit({kind: "settings", settings: this.settings()});
    return this.settings();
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
      projectRoot: cleanText(input.projectRoot || this.getProjectRoot?.() || "", 800) || null,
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

  logPath(date = new Date()) {
    const day = date.toISOString().slice(0, 10);
    return path.join(this.logsDirectory, `events-${day}.jsonl`);
  }
  async appendToApplication(entry) {
    const file = this.logPath(new Date(entry.at));
    await this.fs.mkdir(path.dirname(file), {recursive: true});
    let target = file;
    try {
      const info = await this.fs.stat(file);
      if (info.size >= MAX_FILE_BYTES) target = file.replace(/\.jsonl$/i, `-${Date.now()}.jsonl`);
    } catch (_) {}
    await this.fs.appendFile(target, `${JSON.stringify(entry)}\n`, "utf8");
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
    if (this.historyLoaded) return this.persistedEntries;
    if (this.historyLoadPromise) return this.historyLoadPromise;
    this.historyLoadPromise = (async () => {
      try {
        const names = (await this.fs.readdir(this.logsDirectory)).filter(name => /^events-.*\.jsonl$/i.test(name)).sort().slice(-20);
        for (const name of names) {
          const content = await this.fs.readFile(path.join(this.logsDirectory, name), "utf8");
          for (const line of content.split(/\r?\n/)) {
            if (!line.trim()) continue;
            try { const entry = JSON.parse(line); if (entry?.id && entry?.at) this.persistedEntries.set(entry.id, entry); } catch (_) {}
          }
        }
      } catch (_) {}
      this.historyLoaded = true;
      return this.persistedEntries;
    })().finally(() => { this.historyLoadPromise = null; });
    return this.historyLoadPromise;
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

module.exports = {ApplicationLogService, DEFAULT_SETTINGS, LEVELS};
