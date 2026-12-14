"use strict";

const fs = require("fs/promises");
const os = require("os");
const path = require("path");

const WINDOWS_DEVICE_NAME = /^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[1-9\u00B9\u00B2\u00B3]|LPT[1-9\u00B9\u00B2\u00B3])(?:\..*)?$/iu;
const WINDOWS_INVALID_CHARACTER = /[<>:"/\\|?*]/u;

function windowsPathNameIssue(value) {
  const name = String(value || "");
  if (!name || name === "." || name === "..") return null;
  if (WINDOWS_DEVICE_NAME.test(name)) return "RESERVED_DEVICE_NAME";
  if (/[. ]$/u.test(name)) return "TRAILING_DOT_OR_SPACE";
  if (WINDOWS_INVALID_CHARACTER.test(name)) return "INVALID_CHARACTER";
  return null;
}

async function inspectWindowsProjectRoot(projectRoot, {platform = process.platform, readdir = fs.readdir} = {}) {
  if (platform !== "win32") return {compatible:true,issues:[]};
  const entries = await readdir(projectRoot,{withFileTypes:true});
  const issues = entries
    .map(entry => ({name:String(entry?.name || ""),reason:windowsPathNameIssue(entry?.name)}))
    .filter(issue => issue.reason);
  return {compatible:issues.length === 0,issues};
}

function codexSandboxStatePath({env = process.env, homedir = os.homedir} = {}) {
  const configuredHome = String(env.CODEX_HOME || "").trim();
  const codexHome = configuredHome ? path.resolve(configuredHome) : path.join(homedir(), ".codex");
  return path.join(codexHome, ".sandbox", "deny_read_acl_state.json");
}

function analyzeWindowsSandboxState(bytes) {
  const content = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || "");
  if (!content.length) return {healthy:false,reason:"EMPTY"};
  if (content.every(byte => byte === 0)) return {healthy:false,reason:"NUL_BYTES"};
  try {
    const state = JSON.parse(content.toString("utf8"));
    return state && typeof state === "object" && !Array.isArray(state)
      ? {healthy:true,reason:null}
      : {healthy:false,reason:"INVALID_SHAPE"};
  } catch (_) {
    return {healthy:false,reason:"INVALID_JSON"};
  }
}

async function inspectWindowsSandboxState({
  platform = process.platform,
  env = process.env,
  homedir = os.homedir,
  readFile = fs.readFile
} = {}) {
  if (platform !== "win32") return {healthy:true,reason:null};
  const statePath = codexSandboxStatePath({env,homedir});
  try {
    return {...analyzeWindowsSandboxState(await readFile(statePath)),statePath};
  } catch (error) {
    if (error?.code === "ENOENT") return {healthy:true,reason:null,statePath};
    return {healthy:false,reason:"UNREADABLE",statePath};
  }
}

module.exports = {
  analyzeWindowsSandboxState,
  codexSandboxStatePath,
  inspectWindowsProjectRoot,
  inspectWindowsSandboxState,
  windowsPathNameIssue
};
