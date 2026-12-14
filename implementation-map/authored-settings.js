"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const ROLES = Object.freeze(["outlineAuthor", "outlineReviewer", "matcher", "chapterAuthor",
  "chapterReviewer", "documentAuthor", "technicalAuditor", "editorialAuditor"]);
const ATTEMPTS = Object.freeze(["outline", "chapters", "technical", "editorial"]);
const EFFORTS = new Set(["auto", "low", "medium", "high", "xhigh", "max", "ultra"]);

function invalid() { const error = new TypeError("Invalid authored map settings."); error.code = "INVALID_REQUEST"; throw error; }
function plain(value) { return value !== null && typeof value === "object" && !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype; }
function exact(value, names) { if (!plain(value) || Object.keys(value).length !== names.length ||
  names.some(name => !Object.hasOwn(value, name))) invalid(); }

function validateAuthoredSettings(settings) {
  exact(settings, ["depth", "profiles", "attempts", "audits"]);
  if (!["quick", "deep"].includes(settings.depth)) invalid();
  exact(settings.profiles, ROLES);
  for (const profile of Object.values(settings.profiles)) {
    exact(profile, ["modelId", "reasoningEffort"]);
    if (typeof profile.modelId !== "string" ||
        profile.modelId !== "auto" && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(profile.modelId) ||
        !EFFORTS.has(profile.reasoningEffort)) invalid();
  }
  exact(settings.attempts, ATTEMPTS);
  for (const value of Object.values(settings.attempts))
    if (value !== "all" && (!Number.isInteger(value) || value < 1 || value > 10)) invalid();
  exact(settings.audits, ["technical", "editorial"]);
  if (typeof settings.audits.technical !== "boolean" ||
      typeof settings.audits.editorial !== "boolean") invalid();
  return structuredClone(settings);
}

function defaultAuthoredSettings() {
  const profile = () => ({modelId: "auto", reasoningEffort: "auto"});
  return {depth: "deep", profiles: Object.fromEntries(ROLES.map(role => [role, profile()])),
    attempts: Object.fromEntries(ATTEMPTS.map(role => [role, "all"])),
    audits: {technical: false, editorial: false}};
}

class AuthoredSettingsStore {
  constructor({storeRoot, projectId} = {}) {
    if (!path.isAbsolute(storeRoot || "") || typeof projectId !== "string" || !projectId)
      throw new TypeError("Invalid authored settings store.");
    this.file = path.join(storeRoot, "implementation-map", "authoring-settings.json");
    this.projectId = projectId;
  }
  decode(value) {
    if (!plain(value) || value.format !== "vsc.implementation.authoring-settings" ||
        value.schemaVersion !== 1 || value.projectId !== this.projectId) invalid();
    const settingsRevision = value.settingsRevision === undefined ? 0 : value.settingsRevision;
    if (!Number.isSafeInteger(settingsRevision) || settingsRevision < 0) invalid();
    return {settings: validateAuthoredSettings(value.settings), settingsRevision};
  }
  async readState() {
    try { return this.decode(JSON.parse(await fs.readFile(this.file, "utf8"))); }
    catch (error) { if (error?.code === "ENOENT") return {settings: defaultAuthoredSettings(), settingsRevision: 0}; throw error; }
  }
  async read() { return (await this.readState()).settings; }
  async readReadonlyState({signal,maxBytes=1024*1024}={}) {
    const check=async()=>{for(const item of [path.dirname(path.dirname(this.file)),path.dirname(this.file),this.file])try{if((await fs.lstat(item)).isSymbolicLink())invalid();}catch(error){if(error.code!=='ENOENT')throw error;}};
    await check();const value=await new (require('../multi-project/atomic-json-store').AtomicJsonStore)({filePath:this.file}).readBounded(null,{signal,maxBytes});await check();
    return value === null ? null : this.decode(value);
  }
  async readReadonly(options) { return (await this.readReadonlyState(options))?.settings ?? null; }
  async write(settings, {expectedSettingsRevision} = {}) {
    const checked = validateAuthoredSettings(settings);
    if (expectedSettingsRevision !== undefined && (!Number.isSafeInteger(expectedSettingsRevision) || expectedSettingsRevision < 0)) invalid();
    await fs.mkdir(path.dirname(this.file), {recursive: true});
    // The existing owner publishes one atomic file. This file lock also fences
    // separate native store instances; reads never create or acquire this lock.
    const release = await require("proper-lockfile").lock(this.file, {realpath: false,
      retries: {retries: 30, minTimeout: 10, maxTimeout: 100}, stale: 15000, update: 3000});
    try {
      const current = await this.readState();
      if (expectedSettingsRevision !== undefined && expectedSettingsRevision !== current.settingsRevision)
        throw Object.assign(new Error("Настройки карты уже изменились. Откройте их заново из Центра."), {code: "CONFLICT"});
      if (current.settingsRevision === Number.MAX_SAFE_INTEGER) invalid();
      const temporary = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      const payload = JSON.stringify({format: "vsc.implementation.authoring-settings",
        schemaVersion: 1, projectId: this.projectId, settings: checked, settingsRevision: current.settingsRevision + 1});
      await fs.writeFile(temporary, payload, {flag: "wx"});
      try { await fs.rename(temporary, this.file); }
      catch (error) { await fs.rm(temporary, {force: true}); throw error; }
      return checked;
    } finally { await release(); }
  }
}

module.exports = {ROLES, ATTEMPTS, validateAuthoredSettings, defaultAuthoredSettings,
  AuthoredSettingsStore};
