"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const {canonicalJson, canonicalDigest} = require("./canonical");
const {validatePlanClosure, validatePlanCoverage, validatePreconditions} = require("./plan-contract");
const {readBoundedBuffer}=require('../multi-project/bounded-file-read');

const FORMAT = "vsc.implementation-map.recovery/v1";
const MAX_BYTES = 256 * 1024 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SESSION = /^ims_[A-Za-z0-9._:-]{1,124}$/u;
const REQUEST = /^imc_[A-Za-z0-9._:-]{1,124}$/u;
const SHA = /^[a-f0-9]{64}$/u;

function fail(code) { const error = new Error(code); error.code = code; throw error; }
function exact(value, keys) {
  return value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function iso(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value)) return false;
  try { return new Date(value).toISOString() === value; } catch { return false; }
}
function version(value) { return typeof value === "string" && value.length > 0 && value.length <= 128 && value === value.normalize("NFC"); }

function compactRecoveryClosure(closure) {
  validatePlanClosure(closure);
  const compact = structuredClone(closure);
  const removeEvidenceDigest = compact.removeEvidence ? canonicalDigest(compact.removeEvidence) : null;
  const transitionEvidenceDigest = compact.transitionEvidence ? canonicalDigest(compact.transitionEvidence) : null;
  if (compact.removeEvidence) compact.removeEvidence = {
    outline: {mechanisms: [], globalDiagnostics: []}, deniedCount: 0, readTexts: [],
    decisions: Object.fromEntries(Object.keys(compact.removeEvidence.decisions).map(id => [id, {}]))
  };
  if (compact.transitionEvidence) compact.transitionEvidence = {
    outline: {mechanisms: [], relations: [], globalDiagnostics: []}, answers: [],
    unresolvedCandidateKeys: [], deniedCount: 0, profile: compact.transitionEvidence.profile
  };
  compact.draftContents = {};
  return {closure: compact, removeEvidenceDigest, transitionEvidenceDigest};
}

function validateRecoveryClosure(closure) {
  if (!closure || Object.getPrototypeOf(closure) !== Object.prototype ||
    !closure.input || !closure.plan || !closure.execution || !closure.draftManifest ||
    !closure.draftContents || Object.getPrototypeOf(closure.draftContents) !== Object.prototype ||
    Object.keys(closure.draftContents).length) fail("RECOVERY_REQUIRED");
  const {input, plan, execution, draftManifest} = closure;
  try {
    const {executionDigest, ...unsignedExecution} = execution;
    validatePreconditions(input.preconditions);
    validatePlanCoverage(plan, input);
    if (canonicalJson(plan.preconditions) !== canonicalJson(input.preconditions) ||
      canonicalJson(execution.preconditions) !== canonicalJson(input.preconditions) ||
      execution.command !== plan.command ||
      execution.planDigest !== canonicalDigest(plan) ||
      execution.draftManifestDigest !== canonicalDigest(draftManifest) ||
      executionDigest !== canonicalDigest(unsignedExecution))
      fail("RECOVERY_REQUIRED");
    if (!Array.isArray(draftManifest.entries) || !Number.isSafeInteger(draftManifest.totalBytes) ||
      draftManifest.totalBytes < 0) fail("RECOVERY_REQUIRED");
    if (!closure.certificate) validatePlanClosure(closure);
  } catch { fail("RECOVERY_REQUIRED"); }
}

function validatePinned(value, projectId) {
  const fields = ["format", "schemaVersion", "projectId", "sessionId", "requestId", "requestDigest", "command", "checkedAt", "codeSnapshot", "closure", "digest"];
  const optionalDigest = ["removeEvidenceDigest", "transitionEvidenceDigest"]
    .filter(key => value?.[key] !== undefined);
  const current = exact(value, [...fields, "tokenUsage", "startedAt", "effectiveModel", ...optionalDigest]);
  if (!(exact(value, [...fields, ...optionalDigest]) ||
      exact(value, [...fields, "tokenUsage", ...optionalDigest]) || current) ||
    value.format !== FORMAT || value.schemaVersion !== 1 || value.projectId !== projectId ||
    !SESSION.test(value.sessionId) || !REQUEST.test(value.requestId) || !SHA.test(value.requestDigest) ||
    !["full-update", "add-missing", "rebuild"].includes(value.command) ||
    !iso(value.checkedAt) ||
    !(exact(value.codeSnapshot, ["fingerprint", "diagnostics"]) ||
      exact(value.codeSnapshot, ["fingerprint", "diagnostics", "denied"])) ||
    !SHA.test(value.codeSnapshot.fingerprint) || !Array.isArray(value.codeSnapshot.diagnostics) ||
    value.codeSnapshot.denied !== undefined && (!Array.isArray(value.codeSnapshot.denied) ||
      value.codeSnapshot.denied.some(item => !exact(item, ["category", "hmacPrefix"]) ||
        !/^[a-z-]+$/u.test(item.category) || !/^[a-f0-9]{24}$/u.test(item.hmacPrefix))) ||
    !SHA.test(value.digest) || value.removeEvidenceDigest !== undefined &&
      (!SHA.test(value.removeEvidenceDigest) || !value.closure?.removeEvidence ||
        canonicalJson(value.closure.removeEvidence) !== canonicalJson({
          outline: {mechanisms: [], globalDiagnostics: []}, deniedCount: 0, readTexts: [],
          decisions: Object.fromEntries(Object.keys(value.closure.removeEvidence.decisions || {})
            .map(id => [id, {}]))
        })) ||
    value.closure?.removeEvidence && value.removeEvidenceDigest === undefined ||
    value.transitionEvidenceDigest !== undefined &&
      (!SHA.test(value.transitionEvidenceDigest) || !value.closure?.transitionEvidence ||
        canonicalJson(value.closure.transitionEvidence) !== canonicalJson({
          outline: {mechanisms: [], relations: [], globalDiagnostics: []}, answers: [],
          unresolvedCandidateKeys: [], deniedCount: 0, profile: value.closure.transitionEvidence.profile
        })) ||
    value.closure?.transitionEvidence && value.transitionEvidenceDigest === undefined ||
    value.tokenUsage !== undefined &&
      (!exact(value.tokenUsage, ["input", "output", "calls"]) ||
        Object.values(value.tokenUsage).some(number => !Number.isSafeInteger(number) || number < 0)) ||
    current && (!iso(value.startedAt) || value.startedAt > value.checkedAt ||
      !exact(value.effectiveModel, ["providerId", "modelId", "modelVersion", "adapterVersion", "capabilityDigest"]) ||
      !ID.test(value.effectiveModel.providerId) || !ID.test(value.effectiveModel.modelId) ||
      !version(value.effectiveModel.modelVersion) || !version(value.effectiveModel.adapterVersion) ||
      !SHA.test(value.effectiveModel.capabilityDigest) ||
      value.closure?.certificate &&
        value.effectiveModel.capabilityDigest !== value.closure.certificate.modelCapabilityDigest)) fail("RECOVERY_REQUIRED");
  const {digest, ...unsigned} = value;
  if (canonicalDigest(unsigned) !== digest || value.closure.sessionId !== value.sessionId ||
    value.closure.plan?.command !== value.command || value.closure.input?.projectId !== projectId ||
    value.closure.input?.code?.fingerprint !== value.codeSnapshot.fingerprint) fail("RECOVERY_REQUIRED");
  validateRecoveryClosure(value.closure);
  return value;
}

class RecoveryStore {
  constructor({storeRoot, projectId, keyProtection} = {}) {
    if (typeof storeRoot !== "string" || !path.isAbsolute(storeRoot) || !ID.test(projectId)) throw new TypeError("Invalid recovery store configuration.");
    this.root = path.resolve(storeRoot);
    this.file = path.join(this.root, "implementation-recovery.json");
    this.keyFile = path.join(this.root, "implementation-verification-key.pin");
    this.projectId = projectId;
    this.keyProtection = keyProtection;
  }

  async pinKey({sessionId, applyCommandId, sessionKey} = {}) {
    if (!SESSION.test(sessionId) || !REQUEST.test(applyCommandId) ||
      !Buffer.isBuffer(sessionKey) || sessionKey.length !== 32 ||
      !this.keyProtection?.isEncryptionAvailable?.()) fail("RECOVERY_REQUIRED");
    await fs.mkdir(this.root, {recursive: true});
    const root = await fs.lstat(this.root);
    if (!root.isDirectory() || root.isSymbolicLink()) fail("RECOVERY_REQUIRED");
    const prior = await this.readKey(sessionId, applyCommandId, {optional: true});
    if (prior) {
      if (!crypto.timingSafeEqual(prior, sessionKey)) fail("RECOVERY_REQUIRED");
      return;
    }
    const bound = canonicalJson({projectId: this.projectId, sessionId, applyCommandId,
      key: sessionKey.toString("base64")});
    let encrypted;
    try { encrypted = this.keyProtection.encryptString(bound); }
    catch { fail("RECOVERY_REQUIRED"); }
    if (!Buffer.isBuffer(encrypted) || !encrypted.length) fail("RECOVERY_REQUIRED");
    const handle = await fs.open(this.keyFile, "wx", 0o600).catch(() => fail("RECOVERY_REQUIRED"));
    try { await handle.writeFile(encrypted); await handle.sync(); }
    finally { await handle.close(); }
  }

  async readKey(sessionId, applyCommandId, {optional = false} = {}) {
    if (!SESSION.test(sessionId) || !REQUEST.test(applyCommandId) ||
      !this.keyProtection?.isEncryptionAvailable?.()) fail("RECOVERY_REQUIRED");
    let stat;
    try { stat = await fs.lstat(this.keyFile); }
    catch (error) { if (optional && error?.code === "ENOENT") return null; fail("RECOVERY_REQUIRED"); }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) fail("RECOVERY_REQUIRED");
    let parsed;
    try {
      const encrypted = await fs.readFile(this.keyFile);
      parsed = JSON.parse(this.keyProtection.decryptString(encrypted));
    } catch { fail("RECOVERY_REQUIRED"); }
    if (!exact(parsed, ["projectId", "sessionId", "applyCommandId", "key"]) ||
      parsed.projectId !== this.projectId || parsed.sessionId !== sessionId ||
      parsed.applyCommandId !== applyCommandId || typeof parsed.key !== "string" ||
      !/^[A-Za-z0-9+/]{43}=$/u.test(parsed.key)) fail("RECOVERY_REQUIRED");
    const key = Buffer.from(parsed.key, "base64");
    if (key.length !== 32 || key.toString("base64") !== parsed.key) fail("RECOVERY_REQUIRED");
    return key;
  }

  hasPending() {
    try {
      const root = fsSync.lstatSync(this.root);
      if (!root.isDirectory() || root.isSymbolicLink()) return true;
    } catch (error) { if (error.code === "ENOENT") return false; throw error; }
    try { fsSync.lstatSync(this.file); return true; }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
  }

  async read({maxBytes=MAX_BYTES,signal}={}) {
    let root;
    try { root = await fs.lstat(this.root); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (!root.isDirectory() || root.isSymbolicLink()) fail("RECOVERY_REQUIRED");
    let stat;
    try { stat = await fs.lstat(this.file); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) fail("RECOVERY_REQUIRED");
    const handle = await fs.open(this.file, fsSync.constants.O_RDONLY | (fsSync.constants.O_NOFOLLOW || 0));
    let buffer;
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size !== stat.size || opened.dev !== stat.dev || opened.ino !== stat.ino) fail("RECOVERY_REQUIRED");
      buffer = await readBoundedBuffer(handle,{maxBytes:Math.min(MAX_BYTES,maxBytes),signal});
      const after = await fs.lstat(this.file);
      if (buffer.length !== stat.size || !after.isFile() || after.isSymbolicLink() ||
        after.size !== stat.size || after.dev !== stat.dev || after.ino !== stat.ino) fail("RECOVERY_REQUIRED");
    } finally { await handle.close(); }
    let bytes;
    try{bytes=new TextDecoder('utf-8',{fatal:true}).decode(buffer);}catch{fail('RECOVERY_REQUIRED');}
    let parsed;
    try { parsed = JSON.parse(bytes); } catch { fail("RECOVERY_REQUIRED"); }
    try {
      if (canonicalJson(parsed) !== bytes) fail("RECOVERY_REQUIRED");
      return validatePinned(parsed, this.projectId);
    } catch { fail("RECOVERY_REQUIRED"); }
  }

  async pin({sessionId, requestId, requestDigest, command, checkedAt, codeSnapshot, closure,
    tokenUsage, startedAt, effectiveModel, sessionKey} = {}) {
    const compact = compactRecoveryClosure(closure);
    const unsigned = {format: FORMAT, schemaVersion: 1, projectId: this.projectId, sessionId,
      requestId, requestDigest, command, checkedAt, codeSnapshot: {fingerprint: codeSnapshot?.fingerprint,
        diagnostics: codeSnapshot?.diagnostics, denied: codeSnapshot?.denied}, closure: compact.closure,
      ...(compact.removeEvidenceDigest ? {removeEvidenceDigest: compact.removeEvidenceDigest} : {}),
      ...(compact.transitionEvidenceDigest ? {transitionEvidenceDigest: compact.transitionEvidenceDigest} : {}),
      ...(tokenUsage ? {tokenUsage} : {}),
      ...(startedAt && effectiveModel ? {startedAt, effectiveModel} : {})};
    const value = {...unsigned, digest: canonicalDigest(unsigned)};
    validatePinned(value, this.projectId);
    const bytes = canonicalJson(value);
    if (Buffer.byteLength(bytes, "utf8") > MAX_BYTES) fail("RESOURCE_LIMIT");
    const prior = await this.read();
    if (prior) {
      if (prior.digest !== value.digest) fail("RECOVERY_REQUIRED");
      await this.readKey(sessionId, closure.execution.applyCommandId);
      return prior;
    }
    // A crash after sealing the key but before publishing the closure leaves
    // no semantic publication to recover. The next attempt may replace it.
    await fs.rm(this.keyFile, {force: true});
    await this.pinKey({sessionId, applyCommandId: closure.execution.applyCommandId, sessionKey});
    await fs.mkdir(this.root, {recursive: true});
    const rootStat = await fs.lstat(this.root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) fail("RECOVERY_REQUIRED");
    const temp = path.join(this.root, `.pending-recovery-${crypto.randomUUID()}`);
    try {
      const handle = await fs.open(temp, "wx", 0o600);
      try { await handle.writeFile(bytes, "utf8"); await handle.sync(); } finally { await handle.close(); }
      try { await fs.link(temp, this.file); }
      catch (error) {
        if (error.code !== "EEXIST") throw error;
        const current = await this.read();
        if (current?.digest !== value.digest) fail("RECOVERY_REQUIRED");
      }
    } finally { await fs.rm(temp, {force: true}); }
    return value;
  }

  async clear(sessionId) {
    const current = await this.read();
    if (!current) { await fs.rm(this.keyFile, {force: true}); return; }
    if (current.sessionId !== sessionId) fail("RECOVERY_REQUIRED");
    await fs.unlink(this.file);
    await fs.rm(this.keyFile, {force: true});
  }
}

module.exports = {RecoveryStore, compactRecoveryClosure, MAX_BYTES};
