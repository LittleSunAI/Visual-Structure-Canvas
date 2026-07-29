const {EventEmitter} = require("events");
const {execFile, spawn} = require("child_process");
const fs = require("fs/promises");
const path = require("path");
const {CODEX_CONFIG} = require("./config");
const {userError} = require("./errors");

function runFile(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(command, args, {windowsHide: true, timeout: timeoutMs}, (error, stdout, stderr) => {
      if (error) reject(error);
      else resolve({stdout, stderr});
    });
  });
}

function parseVersion(value) {
  const match = String(value).match(/(\d+)\.(\d+)\.(\d+)(?:-([\w.]+))?/);
  if (!match) return null;
  return {raw: match[0], major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] || ""};
}

function compareVersions(left, right) {
  for (const key of ["major", "minor", "patch"]) {
    if (left[key] !== right[key]) return left[key] - right[key];
  }
  if (!left.prerelease && right.prerelease) return 1;
  if (left.prerelease && !right.prerelease) return -1;
  return left.prerelease.localeCompare(right.prerelease, undefined, {numeric: true});
}

async function findOnPath(command) {
  try {
    const {stdout} = await runFile("where.exe", [command], 5_000);
    return stdout.split(/\r?\n/).map(value => value.trim()).find(Boolean) || null;
  } catch (error) {
    return null;
  }
}

async function findBundledVsCodeCodex() {
  if (process.platform !== "win32" || !process.env.USERPROFILE) return null;
  const extensionsDirectory = path.join(process.env.USERPROFILE, ".vscode", "extensions");
  let entries;
  try {
    entries = await fs.readdir(extensionsDirectory, {withFileTypes: true});
  } catch (error) {
    return null;
  }
  const extensions = entries
    .filter(entry => entry.isDirectory() && /^openai\.chatgpt-.*-win32-/i.test(entry.name))
    .map(entry => entry.name)
    .sort()
    .reverse();
  for (const extension of extensions) {
    const candidate = path.join(extensionsDirectory, extension, "bin", "windows-x86_64", "codex.exe");
    try {
      await fs.access(candidate);
      return candidate;
    } catch (error) {}
  }
  return null;
}

class CodexProcessManager extends EventEmitter {
  constructor({config = CODEX_CONFIG, workingDirectory}) {
    super();
    this.config = config;
    this.workingDirectory = workingDirectory;
    this.process = null;
    this.executable = null;
    this.version = null;
    this.isStopping = false;
  }

  async findInstallation() {
    let executable = await findOnPath(this.config.command);
    let source = executable ? "PATH" : null;
    if (!executable && this.config.command === "codex") {
      executable = await findBundledVsCodeCodex();
      source = executable ? "VS Code ChatGPT extension" : null;
    }
    if (!executable) throw userError("not_installed", "Codex не установлен или не найден. Установите поддерживаемую версию Codex и повторите проверку.", "Codex was not found in PATH or the installed VS Code ChatGPT extension.");
    let versionOutput;
    try {
      ({stdout: versionOutput} = await runFile(executable, ["--version"], this.config.startupTimeoutMs));
    } catch (error) {
      throw userError("version_check_failed", "Не удалось определить версию Codex.", error.message);
    }
    const version = parseVersion(versionOutput);
    const minimum = parseVersion(this.config.minimumVersion);
    if (!version || !minimum || compareVersions(version, minimum) < 0) {
      throw userError("unsupported_version", `Нужна версия Codex не ниже ${this.config.minimumVersion}.`, `Found version: ${versionOutput.trim()}`);
    }
    this.executable = executable;
    this.version = version.raw;
    this.emit("log", {event: "Codex executable found", version: this.version, source});
    return {executable, version: this.version};
  }

  async start() {
    if (this.process && !this.process.killed) return this.process;
    if (!this.executable) await this.findInstallation();
    this.isStopping = false;
    this.emit("log", {event: "Codex process starting"});
    return new Promise((resolve, reject) => {
      let settled = false;
      const child = spawn(this.executable, this.config.commandArgs, {
        cwd: this.workingDirectory,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"]
      });
      const startupTimer = setTimeout(() => fail(userError("process_start_timeout", "Codex долго запускается. Повторите проверку.", "Codex App Server did not start in time.")), this.config.startupTimeoutMs);
      const fail = error => {
        if (settled) return;
        settled = true;
        clearTimeout(startupTimer);
        child.kill();
        reject(error);
      };
      child.once("error", error => fail(userError("command_not_found", "Не удалось запустить Codex.", error.message)));
      child.once("spawn", () => {
        if (settled) return;
        settled = true;
        clearTimeout(startupTimer);
        this.process = child;
        this.emit("log", {event: "Codex process started"});
        resolve(child);
      });
      child.stderr.on("data", chunk => this.emit("stderr", String(chunk).trim()));
      child.on("exit", (code, signal) => {
        const wasStopping = this.isStopping;
        this.process = null;
        this.emit("log", {event: "Codex process stopped", code, signal});
        this.emit("exit", {code, signal, wasStopping});
      });
    });
  }

  async stop() {
    const child = this.process;
    if (!child) return;
    this.isStopping = true;
    await new Promise(resolve => {
      const forceTimer = setTimeout(() => {
        if (!child.killed) child.kill();
        resolve();
      }, this.config.shutdownTimeoutMs);
      child.once("exit", () => {
        clearTimeout(forceTimer);
        resolve();
      });
      child.kill();
    });
  }
}

module.exports = {CodexProcessManager, compareVersions, findBundledVsCodeCodex, parseVersion};
