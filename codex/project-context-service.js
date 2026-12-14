const {EventEmitter} = require("events");
const {constants: defaultFsConstants} = require("fs");
const {userError} = require("./errors");

class ProjectContextService extends EventEmitter {
  constructor({fs, path, fsConstants = defaultFsConstants}) {
    super();
    this.fs = fs;
    this.path = path;
    this.fsConstants = fsConstants;
    this.context = {currentProjectPath: null, currentProjectDirectory: null, workingRoot: null, codexWorkingDirectory: null};
    this.preparedContexts = new WeakSet();
  }

  getContext() {
    return {...this.context};
  }

  async setProjectPath(projectPath, {workingRoot = null, codexWorkingDirectory = null, allowExternalWorkingDirectory = false} = {}) {
    return this.commitPrepared(await this.prepareProjectPath(projectPath,{workingRoot,codexWorkingDirectory,allowExternalWorkingDirectory}));
  }

  async prepareProjectPath(projectPath, {workingRoot = null, codexWorkingDirectory = null, allowExternalWorkingDirectory = false} = {}) {
    const normalized = await this.validateProjectPath(projectPath);
    const workingDirectory = workingRoot ? await this.validateProjectPath(workingRoot) : normalized;
    const normalizedReal = await this.fs.realpath(normalized);
    const workingReal = await this.fs.realpath(workingDirectory);
    const workingRelative = this.path.relative(normalizedReal, workingReal);
    if (workingRelative.startsWith("..") || this.path.isAbsolute(workingRelative)) throw userError("invalid_project_working_root", "Рабочая папка должна находиться внутри выбранного проекта.", `Working root escapes project: ${workingDirectory}`);
    const codexDirectory = codexWorkingDirectory ? await this.validateProjectPath(codexWorkingDirectory) : normalized;
    const codexReal = await this.fs.realpath(codexDirectory);
    const relative = this.path.relative(normalizedReal, codexReal);
    if (!allowExternalWorkingDirectory && (relative.startsWith("..") || this.path.isAbsolute(relative))) throw userError("invalid_codex_working_directory", "Рабочая папка Codex должна находиться внутри выбранного проекта или в доверенном хранилище Canvas.", `Codex cwd escapes project: ${codexDirectory}`);
    const prepared=Object.freeze({currentProjectPath: normalized, currentProjectDirectory: normalized, workingRoot: workingDirectory, codexWorkingDirectory: codexDirectory});
    this.preparedContexts.add(prepared);
    return prepared;
  }

  commitPrepared(prepared) {
    if(!prepared||!this.preparedContexts.has(prepared))throw userError("invalid_project_context_commit","Не удалось безопасно переключить проект.","Project context was not prepared by this service.");
    this.preparedContexts.delete(prepared);
    if (this.context.currentProjectDirectory === prepared.currentProjectDirectory && this.context.workingRoot === prepared.workingRoot && this.context.codexWorkingDirectory === prepared.codexWorkingDirectory) return this.getContext();
    this.context = {...prepared};
    this.emit("changed", this.getContext());
    return this.getContext();
  }

  clear() {
    if (!this.context.currentProjectDirectory) return this.getContext();
    this.context = {currentProjectPath: null, currentProjectDirectory: null, workingRoot: null, codexWorkingDirectory: null};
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
