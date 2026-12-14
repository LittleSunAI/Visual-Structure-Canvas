const {EventEmitter} = require("events");
const {execFile, spawn} = require("child_process");
const fs = require("fs/promises");
const path = require("path");
const {CODEX_CONFIG} = require("./config");
const {withChromeDevToolsMcp} = require("./browser-mcp");
const {userError} = require("./errors");

const PARENT_CODEX_CONTEXT_KEYS = [
  "CODEX_APP_TOOLS_PIPE_PATH",
  "CODEX_CI",
  "CODEX_INTERNAL_ORIGINATOR_OVERRIDE",
  "CODEX_PERMISSION_PROFILE",
  "CODEX_SAGE_BACKFILL_TRACKER_TAB_REUSE",
  "CODEX_SESSION_ID",
  "CODEX_THREAD_ID"
];

function appServerEnvironment(environment = process.env) {
  const result = {...environment};
  for (const key of PARENT_CODEX_CONTEXT_KEYS) delete result[key];
  delete result.VSC_CANVAS_ROOT;
  return result;
}

// Same supported Windows preference as Codex Desktop. MXC retains the chosen
// permissions and automatically falls back to the configured legacy sandbox
// when device/policy support is absent. Never override explicit caller flags.
function windowsSandboxLaunchArgs(args,platform=process.platform){
  const result=[...args];if(platform!=='win32')return result;
  if(result.some(arg=>String(arg).includes('features.prefer_mxc=')||String(arg).includes('features.prefer_mxc =')))return result;
  if(result.some((arg,index)=>['--enable','--disable'].includes(arg)&&result[index+1]==='prefer_mxc'))return result;
  return [...result,'-c','features.prefer_mxc=true'];
}
function windowsSandboxThreadConfig(config,commandArgs=[],platform=process.platform){
  const result={...config};if(platform!=='win32'||Object.hasOwn(result,'features.prefer_mxc'))return result;
  let preference=true;
  for(const [index,arg]of commandArgs.entries()){
    const explicit=String(arg).match(/^features\.prefer_mxc\s*=\s*(true|false)$/u);if(explicit)preference=explicit[1]==='true';
    if(['--enable','--disable'].includes(arg)&&commandArgs[index+1]==='prefer_mxc')preference=arg==='--enable';
  }
  // A resumed thread otherwise retains the old sandbox implementation in its
  // saved config, even when the current App Server uses the new preference.
  return {...result,'features.prefer_mxc':preference};
}

function runFile(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(command, args, {windowsHide: true, timeout: timeoutMs}, (error, stdout, stderr) => {
      if (error) reject(error);
      else resolve({stdout, stderr});
    });
  });
}

function terminateWindowsProcessTree(pid, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile("taskkill.exe", ["/pid", String(pid), "/t", "/f"], {windowsHide:true, timeout:timeoutMs}, (error, stdout, stderr) => {
      if (!error || /not found|no running instance|не найден|экземпляр не запущен/iu.test(`${stdout}\n${stderr}`)) resolve();
      else reject(error);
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
    const candidates = stdout.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    // npm creates an extensionless Unix shim before codex.cmd on Windows.
    // child_process.execFile cannot launch that shim, so prefer a native executable.
    if (process.platform === "win32") return candidates.find(value => /\.exe$/i.test(value)) || null;
    return candidates[0] || null;
  } catch (error) {
    return null;
  }
}

async function findBundledDesktopCodex(runtimeDirectory = null) {
  if (process.platform !== "win32") return null;
  const directory = runtimeDirectory || (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "OpenAI", "Codex", "bin"));
  if (!directory) return null;
  let entries;
  try {
    entries = await fs.readdir(directory, {withFileTypes: true});
  } catch (error) {
    return null;
  }
  const candidates = await Promise.all(entries
    .filter(entry => entry.isDirectory())
    .map(async entry => {
      const candidate = path.join(directory, entry.name, "codex.exe");
      try {
        const stat = await fs.stat(candidate);
        return {candidate, modifiedAt: stat.mtimeMs};
      } catch (error) {
        return null;
      }
    }));
  return candidates
    .filter(Boolean)
    .sort((left, right) => right.modifiedAt - left.modifiedAt)[0]
    ?.candidate || null;
}

class CodexProcessManager extends EventEmitter {
  constructor({config = CODEX_CONFIG, workingDirectory, terminateProcessTree = terminateWindowsProcessTree}) {
    super();
    this.config = config;
    this.workingDirectory = workingDirectory;
    this.process = null;
    this.executable = null;
    this.version = null;
    this.isStopping = false;
    this.startPromise = null;
    this.browserMcpEnabled = true;
    this.terminateProcessTree = terminateProcessTree;
  }

  async findInstallation() {
    // Canvas is a Desktop Codex client. On Windows it must use the runtime
    // shipped with ChatGPT Desktop, never a PATH installation or VS Code
    // extension copy that may be on a different release channel.
    let executable = null;
    let source = null;
    if (this.config.command === "codex" && process.platform === "win32") {
      executable = await findBundledDesktopCodex();
      source = executable ? "ChatGPT Desktop Codex runtime" : null;
    } else {
      executable = await findOnPath(this.config.command);
      source = executable ? "PATH" : null;
    }
    if (!executable) throw userError("not_installed", "Не найден Codex Desktop. Откройте или обновите приложение ChatGPT Desktop и повторите проверку.", "ChatGPT Desktop Codex runtime was not found.");
    let versionOutput;
    try {
      ({stdout: versionOutput} = await runFile(executable, ["--version"], this.config.startupTimeoutMs));
    } catch (error) {
      throw userError("version_check_failed", "Не удалось определить версию Codex.", error.message);
    }
    const version = parseVersion(versionOutput);
    const minimum = parseVersion(this.config.minimumVersion);
    if (!version || !minimum || compareVersions(version, minimum) < 0) {
      throw userError("unsupported_version",`Нужна версия Codex не ниже ${this.config.minimumVersion}.`,`Found version: ${versionOutput.trim()}`,true,{key:"codex.error.unsupported_version.496187a0529b",args:{minimumVersion:String(this.config.minimumVersion)}});
    }
    this.executable = executable;
    this.version = version.raw;
    this.emit("log", {event: "Codex executable found", version: this.version, source});
    return {executable, version: this.version};
  }

  async start({browserMcp = this.browserMcpEnabled} = {}) {
    if (this.process && !this.process.killed) return this.process;
    if (this.startPromise) return this.startPromise;
    if (!this.executable) await this.findInstallation();
    this.isStopping = false;
    this.emit("log", {event: "Codex process starting"});
    this.startPromise = new Promise((resolve, reject) => {
      let settled = false;
      const baseArgs=windowsSandboxLaunchArgs(this.config.commandArgs);
      const commandArgs = browserMcp ? withChromeDevToolsMcp(baseArgs) : baseArgs;
      const child = spawn(this.executable, commandArgs, {
        cwd: this.workingDirectory,
        env: appServerEnvironment(),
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
        this.browserMcpEnabled = browserMcp;
        this.emit("log", {event: "Codex process started"});
        resolve(child);
      });
      child.stderr.on("data", chunk => this.emit("stderr", String(chunk).trim()));
      child.on("exit", (code, signal) => {
        const wasStopping = this.isStopping;
        if (this.process === child) this.process = null;
        this.emit("log", {event: "Codex process stopped", code, signal, pid: child.pid});
        this.emit("exit", {code, signal, wasStopping, pid: child.pid});
      });
    }).finally(() => { this.startPromise = null; });
    return this.startPromise;
  }

  disableBrowserMcpForSession() {
    this.browserMcpEnabled = false;
    this.emit("log", {event: "Browser MCP disabled for current Codex session"});
  }

  async stop() {
    const child = this.process;
    if (!child) return;
    this.isStopping = true;
    await new Promise(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(forceTimer);
        if (this.process === child) this.process = null;
        resolve();
      };
      const forceTimer = setTimeout(() => {
        if (!child.killed) child.kill();
        finish();
      }, this.config.shutdownTimeoutMs);
      child.once("exit", finish);
      if (process.platform === "win32" && Number.isInteger(child.pid) && child.pid > 0) {
        this.terminateProcessTree(child.pid, this.config.shutdownTimeoutMs).catch(() => child.kill()).finally(() => {
          if (!settled && child.exitCode !== null) finish();
        });
      } else child.kill();
    });
  }
}

module.exports = {CodexProcessManager, appServerEnvironment,windowsSandboxLaunchArgs,windowsSandboxThreadConfig, compareVersions, findBundledDesktopCodex, parseVersion, terminateWindowsProcessTree};
