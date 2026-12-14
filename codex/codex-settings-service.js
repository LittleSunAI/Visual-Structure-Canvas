const fs = require("fs/promises");
const path = require("path");
const {AtomicJsonStore} = require("../multi-project/atomic-json-store");

const ACCESS_MODES = Object.freeze(["none", "readOnly", "workspaceWrite", "fullAccess"]);
const COMMENTARY_MODES = Object.freeze(["none", "concise", "detailed"]);

class CodexSettingsService {
  constructor({userDataPath}) {
    this.filePath = path.join(userDataPath, "codex-settings.json");
    this.settings = {modelId: null, reasoningEffort: null, accessMode: "workspaceWrite", commentaryMode: "concise"};
    this.loaded = false;
    this.loading = null;
    this.writeQueue = Promise.resolve();
  }

  async load() {
    if (this.loaded) return this.getSettings();
    if (!this.loading) this.loading = (async () => {
      let candidate;
      try { candidate = JSON.parse(await fs.readFile(this.filePath, "utf8")); }
      catch (error) { if (error?.code !== "ENOENT") throw error; }
      if (candidate) this.settings = this.sanitize(candidate);
      this.loaded = true;
    })();
    const pending = this.loading;
    try { await pending; } finally { if (this.loading === pending) this.loading = null; }
    return this.getSettings();
  }

  getSettings() { return {...this.settings}; }

  readReadonly({signal} = {}) {
    signal?.throwIfAborted();
    const {savedRevision} = require('../multi-project/control-center-read-utils');
    // Current loaded owner state is the future application default. Reading it
    // must not load a disk candidate or turn a constructor default into fact.
    const settings = this.loaded ? this.getSettings() : null;
    return {scope:'application-ordinary-defaults', settings, sourceRevision:savedRevision([this.loaded,settings]), coverage:{complete:this.loaded, source:'native-codex-settings-owner', issues:this.loaded ? [] : [{code:'ORDINARY_FUTURE_SETTINGS_NOT_LOADED'}]}};
  }

  sanitize(candidate = {}) {
    return {
      modelId: typeof candidate.modelId === "string" ? candidate.modelId : null,
      reasoningEffort: typeof candidate.reasoningEffort === "string" ? candidate.reasoningEffort : null,
      commentaryMode: COMMENTARY_MODES.includes(candidate.commentaryMode)
        ? candidate.commentaryMode
        : (COMMENTARY_MODES.includes(candidate.reasoningSummary) ? candidate.reasoningSummary : "concise"),
      accessMode: ACCESS_MODES.includes(candidate.accessMode) && candidate.accessMode !== "fullAccess"
        ? candidate.accessMode : "workspaceWrite"
    };
  }

  async update(patch) {
    const operation=this.writeQueue.catch(()=>{}).then(async()=>{
      await this.load();
      const current=this.settings,accessMode=ACCESS_MODES.includes(patch.accessMode)?patch.accessMode:current.accessMode;
      const next={
        modelId:patch.modelId===undefined?current.modelId:(typeof patch.modelId==="string"?patch.modelId:null),
        reasoningEffort:patch.reasoningEffort===undefined?current.reasoningEffort:(typeof patch.reasoningEffort==="string"?patch.reasoningEffort:null),
        commentaryMode:patch.commentaryMode===undefined?current.commentaryMode:(COMMENTARY_MODES.includes(patch.commentaryMode)?patch.commentaryMode:current.commentaryMode),
        // Full access is deliberately session-only and never reaches disk.
        accessMode:accessMode==="fullAccess"?current.accessMode:accessMode
      };
      if(JSON.stringify(next)!==JSON.stringify(current)){
        await new AtomicJsonStore({filePath:this.filePath}).write(next);
        this.settings=next;
      }
      return this.getSettings();
    });
    this.writeQueue=operation;return operation;
  }
}

module.exports = {CodexSettingsService, ACCESS_MODES, COMMENTARY_MODES};
