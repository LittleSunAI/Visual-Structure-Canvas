const {userError} = require("./errors");
const path = require("path");

class PermissionPolicyService {
  constructor({projectContextService}) { this.projectContextService = projectContextService; }

  build(accessMode, options = {}) {
    const context = this.projectContextService.getContext();
    const projectRoot = context.currentProjectDirectory;
    const requestedWorkingDirectory = options.cwd ? path.resolve(options.cwd) : null;
    if (requestedWorkingDirectory && projectRoot) {
      const relative = path.relative(path.resolve(projectRoot), requestedWorkingDirectory);
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        throw userError("invalid_task_working_directory", "Рабочая папка задачи должна находиться внутри выбранного проекта.", `Task cwd escapes project: ${requestedWorkingDirectory}`);
      }
    }
    const codexWorkingDirectory = requestedWorkingDirectory || context.codexWorkingDirectory || projectRoot;
    if ((accessMode === "readOnly" || accessMode === "workspaceWrite") && !projectRoot) {
      throw userError("project_required", "Сначала откройте проект для выбранного режима доступа.", "A project path is required for the requested access mode.");
    }
    if (accessMode === "workspaceWrite") return {
      accessMode, cwd: codexWorkingDirectory, approvalPolicy: "on-request",
      sandboxPolicy: {type: "workspaceWrite", writableRoots: [projectRoot], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true},
      threadSandbox: "workspace-write",
      developerInstructions: `The selected product project root is ${projectRoot}. Your Codex working directory is its managed control plane at ${codexWorkingDirectory}. Load the applicable AGENTS.md, project .codex configuration, and repo skills normally. Product changes belong under the selected product project root; control-plane lifecycle records belong under the Codex working directory. Never write outside the selected project. Network access is disabled.`
    };
    if (accessMode === "fullAccess") return {
      accessMode, cwd: codexWorkingDirectory || undefined, approvalPolicy: "on-request",
      sandboxPolicy: {type: "dangerFullAccess"}, threadSandbox: "danger-full-access",
      developerInstructions: "Full access was explicitly granted for this app session only. Ask for approval for risky actions."
    };
    if (accessMode === "readOnly") return {
      accessMode, cwd: codexWorkingDirectory, approvalPolicy: "never",
      sandboxPolicy: {type: "readOnly", networkAccess: false}, threadSandbox: "read-only",
      developerInstructions: `The selected product project root is ${projectRoot}. Your Codex working directory is its managed control plane at ${codexWorkingDirectory}. Load the applicable AGENTS.md, project .codex configuration, and repo skills normally. You may inspect the entire selected project but must not modify, create, delete, or rename files. Network access is disabled.`
    };
    return {
      accessMode: "none", cwd: undefined, approvalPolicy: "never",
      sandboxPolicy: {type: "readOnly", networkAccess: false}, threadSandbox: "read-only",
      developerInstructions: "You have no access to the open project. Work only from the user's text and explicitly attached files. Do not inspect other filesystem locations."
    };
  }
}

module.exports = {PermissionPolicyService};
