const {EventEmitter} = require("events");

function parseProjectJson(projectJson) {
  const state = JSON.parse(projectJson);
  if (!Array.isArray(state?.nodes) || !state?.canvas || typeof state.canvas !== "object") {
    throw new Error("Invalid project structure");
  }
  return state;
}

class ProjectJsonWatchService extends EventEmitter {
  constructor({fs, fsSync, path, debounceMs = 450, retryDelayMs = 300, maxRetries = 4} = {}) {
    super();
    Object.assign(this, {fs, fsSync, path, debounceMs, retryDelayMs, maxRetries});
    this.watcher = null;
    this.projectRoot = null;
    this.projectJsonPath = null;
    this.lastKnownProjectJson = "";
    this.loadProjectJson = null;
    this.timer = null;
    this.attempt = 0;
  }

  watch(projectRoot, projectJson = "", projectJsonPath = null, allowedStorageRoot = null, loadProjectJson = null) {
    const root = this.path.resolve(projectRoot);
    const target = this.path.resolve(projectJsonPath || this.path.join(root, "project.json"));
    const storageRoot = allowedStorageRoot ? this.path.resolve(allowedStorageRoot) : null;
    const inside = (owner, candidate) => candidate === owner || candidate.startsWith(owner + this.path.sep);
    if (!inside(root, target) && !(storageRoot && inside(storageRoot, target))) throw new Error("Unsafe project JSON path");
    if (this.projectRoot !== root || this.projectJsonPath !== target) {
      this.stop();
      this.projectRoot = root;
      this.projectJsonPath = target;
      const watchedDirectory = this.path.dirname(target);
      const watchedFileName = this.path.basename(target).toLowerCase();
      this.watcher = this.fsSync.watch(watchedDirectory, {persistent: false}, (_eventType, filename) => {
        if (String(filename || "").toLowerCase() === watchedFileName) this.schedule();
      });
      this.watcher.on?.("error", error => this.emit("watch-error", error));
    }
    this.loadProjectJson = typeof loadProjectJson === "function" ? loadProjectJson : null;
    this.markKnown(projectJson);
  }

  markKnown(projectJson = "") {
    this.lastKnownProjectJson = String(projectJson || "");
    this.attempt = 0;
  }

  schedule(delay = this.debounceMs) {
    if (!this.projectJsonPath) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.readChange(), delay);
  }

  async readChange() {
    const watchedPath = this.projectJsonPath;
    const watchedRoot = this.projectRoot;
    if (!watchedPath || !watchedRoot) return;
    try {
      const loaded = this.loadProjectJson ? await this.loadProjectJson() : await this.fs.readFile(watchedPath, "utf8");
      const projectJson = typeof loaded === "string" ? loaded : String(loaded?.projectJson || "");
      const state = parseProjectJson(projectJson);
      if (watchedPath !== this.projectJsonPath || watchedRoot !== this.projectRoot) return;
      if (projectJson === this.lastKnownProjectJson) return;
      this.lastKnownProjectJson = projectJson;
      this.attempt = 0;
      this.emit("changed", {projectRoot: watchedRoot, projectJson, state});
    } catch (error) {
      if (watchedPath !== this.projectJsonPath || watchedRoot !== this.projectRoot) return;
      this.attempt += 1;
      if (this.attempt <= this.maxRetries) this.schedule(this.retryDelayMs);
      else this.emit("invalid", {projectRoot: watchedRoot, error});
    }
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    this.watcher?.close?.();
    this.watcher = null;
    this.projectRoot = null;
    this.projectJsonPath = null;
    this.lastKnownProjectJson = "";
    this.loadProjectJson = null;
    this.attempt = 0;
  }
}

module.exports = {ProjectJsonWatchService, parseProjectJson};
