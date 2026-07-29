const fs = require("fs/promises");
const fsSync = require("fs");
const os = require("os");
const path = require("path");
const {spawnSync} = require("child_process");
const {ProjectWorkspaceService} = require("../project-workspace-service");

async function main() {
  const templatePath = path.resolve(
    process.argv[2] || path.join("dist", "win-unpacked", "resources", "app.asar.unpacked", "system-template-codex")
  );
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), "vsc-packaged-clean-"));
  const requiredDirectories = [
    "docs/agent-system/receipts",
    "docs/control-center/logs",
    "docs/control-center/pending-changes",
    "docs/control-center/requests",
    "docs/specs/archived",
    "docs/specs/completed",
    "docs/tasks/archived",
    "docs/tasks/completed"
  ];

  try {
    const workspace = new ProjectWorkspaceService({templatePath});
    const first = await workspace.loadProject(projectRoot);
    const second = await workspace.loadProject(projectRoot);
    const directories = {};
    for (const relativePath of requiredDirectories) {
      const fullPath = path.join(first.paths.system, ...relativePath.split("/"));
      directories[relativePath] = (await fs.stat(fullPath)).isDirectory();
    }
    const audit = spawnSync("python", ["-B", "scripts/system_audit.py"], {
      cwd: first.paths.system,
      encoding: "utf8",
      windowsHide: true
    });
    const report = {
      firstOpenCopiedSystemFiles: first.copiedSystemFiles,
      secondOpenCopiedSystemFiles: second.copiedSystemFiles,
      capsuleProjectCreated: first.hasProject,
      gitignorePresent: fsSync.existsSync(path.join(first.paths.system, ".gitignore")),
      gitattributesPresent: fsSync.existsSync(path.join(first.paths.system, ".gitattributes")),
      requiredDirectories: directories,
      auditExitCode: audit.status,
      auditOutput: String(audit.stdout || "").trim(),
      auditError: String(audit.stderr || "").trim()
    };
    console.log(JSON.stringify(report, null, 2));
    if (audit.status !== 0 || first.hasProject || second.copiedSystemFiles !== 0) process.exitCode = 1;
  } finally {
    const resolved = path.resolve(projectRoot);
    const tempRoot = path.resolve(os.tmpdir());
    if (!resolved.startsWith(tempRoot + path.sep) || !path.basename(resolved).startsWith("vsc-packaged-clean-")) {
      throw new Error(`Unsafe temporary cleanup target: ${resolved}`);
    }
    await fs.rm(resolved, {recursive: true, force: true});
  }
}

main().catch(error => {
  console.error(error.stack || error.message || String(error));
  process.exitCode = 1;
});
