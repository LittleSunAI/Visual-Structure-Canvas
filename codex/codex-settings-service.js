const fs = require("fs/promises");
const path = require("path");

const ACCESS_MODES = Object.freeze(["none", "readOnly", "workspaceWrite", "fullAccess"]);

class CodexSettingsService {
  constructor({userDataPath}) {
    this.filePath = path.join(userDataPath, "codex-settings.json");
    this.settings = {modelId: null, reasoningEffort: null, accessMode: "none"};
    this.loaded = false;
  }

  async load() {
    if (this.loaded) return this.getSettings();
    this.loaded = true;
    try {
      const candidate = JSON.parse(await fs.readFile(this.filePath, "utf8"));
      this.settings = this.sanitize(candidate);
    } catch (_) {}
    return this.getSettings();
  }

  getSettings() { return {...this.settings}; }

  sanitize(candidate = {}) {
    return {
      modelId: typeof candidate.modelId === "string" ? candidate.modelId : null,
      reasoningEffort: typeof candidate.reasoningEffort === "string" ? candidate.reasoningEffort : null,
      accessMode: ACCESS_MODES.includes(candidate.accessMode) && candidate.accessMode !== "fullAccess"
        ? candidate.accessMode : "none"
    };
  }

  async update(patch) {
    await this.load();
    const accessMode = ACCESS_MODES.includes(patch.accessMode) ? patch.accessMode : this.settings.accessMode;
    this.settings = {
      modelId: patch.modelId === undefined ? this.settings.modelId : (typeof patch.modelId === "string" ? patch.modelId : null),
      reasoningEffort: patch.reasoningEffort === undefined ? this.settings.reasoningEffort : (typeof patch.reasoningEffort === "string" ? patch.reasoningEffort : null),
      // Full access is deliberately session-only and never reaches disk.
      accessMode: accessMode === "fullAccess" ? this.settings.accessMode : accessMode
    };
    await fs.mkdir(path.dirname(this.filePath), {recursive: true});
    await fs.writeFile(this.filePath, JSON.stringify(this.settings, null, 2), "utf8");
    return this.getSettings();
  }
}

module.exports = {CodexSettingsService, ACCESS_MODES};
