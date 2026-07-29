const {EventEmitter} = require("events");
const {constants: defaultFsConstants} = require("fs");
const {userError} = require("./errors");

class ProjectContextService extends EventEmitter {
  constructor({fs, path, fsConstants = defaultFsConstants}) {
    super();
    this.fs = fs;
    this.path = path;
    this.fsConstants = fsConstants;
    this.context = {currentProjectPath: null, currentProjectDirectory: null, codexWorkingDirectory: null};
  }

  getContext() {
    return {...this.context};
  }

  async setProjectPath(projectPath, {codexWorkingDirectory = null} = {}) {
    const normalized = await this.validateProjectPath(projectPath);
    const codexDirectory = codexWorkingDirectory ? await this.validateProjectPath(codexWorkingDirectory) : normalized;
    const relative = this.path.relative(normalized, codexDirectory);
    if (relative.startsWith("..") || this.path.isAbsolute(relative)) throw userError("invalid_codex_working_directory", "Рабочая папка Codex должна находиться внутри выбранного проекта.", `Codex cwd escapes project: ${codexDirectory}`);
    if (this.context.currentProjectDirectory === normalized && this.context.codexWorkingDirectory === codexDirectory) return this.getContext();
    this.context = {currentProjectPath: normalized, currentProjectDirectory: normalized, codexWorkingDirectory: codexDirectory};
    this.emit("changed", this.getContext());
    return this.getContext();
  }

  clear() {
    if (!this.context.currentProjectDirectory) return this.getContext();
    this.context = {currentProjectPath: null, currentProjectDirectory: null, codexWorkingDirectory: null};
    this.emit("changed", this.getContext());
    return this.getContext();
  }

  async verifyCurrentProject() {
    if (!this.context.currentProjectDirectory) return this.getContext();
    await this.validateProjectPath(this.context.currentProjectDirectory);
    return this.getContext();
  }

  async validateProjectPath(projectPath) {
    if (typeof projectPath !== "string" || !this.path.isAbsolute(projectPath)) {
      throw userError("invalid_project_path", "Не удалось определить рабочую папку проекта.", "Project path is not an absolute path.");
    }
    const normalized = this.path.resolve(projectPath);
    try {
      const info = await this.fs.stat(normalized);
      if (!info.isDirectory()) throw new Error("Project path is not a directory.");
      await this.fs.access(normalized, this.fsConstants.R_OK);
    } catch (error) {
      throw userError("project_unavailable", "Папка открытого проекта недоступна для чтения.", `${normalized}: ${error.message}`);
    }
    return normalized;
  }
}

module.exports = {ProjectContextService};
