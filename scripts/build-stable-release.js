"use strict";

const fs = require("fs");
const path = require("path");
const {spawnSync} = require("child_process");
const asar = require("@electron/asar");
const {build, Platform, Arch} = require("electron-builder");

const root = path.resolve(__dirname, "..");
const packageJson = require(path.join(root, "package.json"));
const quickBuild = process.argv.includes("--quick");
const releasesDirectory = path.join(root, "releases");
const now = new Date();
const stamp = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("")
  + "-" + [String(now.getHours()).padStart(2, "0"), String(now.getMinutes()).padStart(2, "0"), String(now.getSeconds()).padStart(2, "0")].join("");
const releaseId = `v${packageJson.version}-${stamp}`;
const outputDirectory = path.join(releasesDirectory, releaseId);
const executableRelativePath = path.join("releases", releaseId, "win-unpacked", "Visual Structure Canvas.exe");
const executablePath = path.join(root, executableRelativePath);
const asarPath = path.join(outputDirectory, "win-unpacked", "resources", "app.asar");
const unpackedRoot = path.join(outputDirectory, "win-unpacked", "resources", "app.asar.unpacked");
const testFiles = [
  "productivity-service.test.js",
  "application-log-service.test.js",
  "project-workspace-service.test.js",
  "task-execution-service.test.js",
  "task-projection-service.test.js",
  "managed-task-executor.test.js",
  "managed-task-ui.test.js",
  "llm-activity-service.test.js",
  "idea-layout.test.js",
  "guided-tour.test.js",
  "code-map-service.test.js",
  "code-map-description-queue.test.js",
  "code-map-view-model.test.js",
  "code-map-ui.test.js",
  "ipc/code-map.test.js",
  "codex/connection-state.test.js",
  "codex/jsonl-rpc-client.test.js",
  "codex/process-manager.test.js",
  "codex/project-context-service.test.js",
  "codex/permission-policy-service.test.js",
  "codex/message-stream-service.test.js",
  "codex/turn-request-builder.test.js",
  "codex/thread-history-service.test.js",
  "codex/canvas-context-service.test.js"
];

function run(command, args) {
  const result = spawnSync(command, args, {cwd: root, stdio: "inherit", shell: false});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} failed with exit code ${result.status}.`);
}

function verifyRelease() {
  if (!fs.existsSync(executablePath)) throw new Error("Stable executable was not created.");
  if (!fs.existsSync(asarPath)) throw new Error("Application package was not created.");
  const main = asar.extractFile(asarPath, "main.js").toString("utf8");
  const index = asar.extractFile(asarPath, "index.html").toString("utf8");
  const journalPage = asar.extractFile(asarPath, "journal.html").toString("utf8");
  const journalWindowScript = asar.extractFile(asarPath, "ui/journal-window.js").toString("utf8");
  const journalService = asar.extractFile(asarPath, "application-log-service.js").toString("utf8");
  const taskCenter = asar.extractFile(asarPath, "task-center.html").toString("utf8");
  const taskCenterScript = asar.extractFile(asarPath, "ui/task-center.js").toString("utf8");
  const taskProjection = asar.extractFile(asarPath, "task-projection-service.js").toString("utf8");
  const llmActivity = asar.extractFile(asarPath, "llm-activity-service.js").toString("utf8");
  const ideaLayout = asar.extractFile(asarPath, "ui/idea-layout.js").toString("utf8");
  const guidedTour = asar.extractFile(asarPath, "ui/guided-tour.js").toString("utf8");
  const interfaceThemesCss = asar.extractFile(asarPath, "ui/interface-themes.css").toString("utf8");
  const interfaceThemesJs = asar.extractFile(asarPath, "ui/interface-themes.js").toString("utf8");
  const codeMapService = asar.extractFile(asarPath, "code-map-service.js").toString("utf8");
  const codeMapViewModel = asar.extractFile(asarPath, "ui/code-map-view-model.js").toString("utf8");
  const codeMapIpc = asar.extractFile(asarPath, "ipc/code-map.js").toString("utf8");
  const preload = asar.extractFile(asarPath, "preload.js").toString("utf8");
  const deleteConfirmationPage = asar.extractFile(asarPath, "delete-confirmation.html").toString("utf8");
  const deleteConfirmationPreload = asar.extractFile(asarPath, "delete-confirmation-preload.js").toString("utf8");
  const workspaceService = asar.extractFile(asarPath, "project-workspace-service.js").toString("utf8");
  const managedTaskExecutor = asar.extractFile(asarPath, "managed-task-executor.js").toString("utf8");
  const appIcon = asar.extractFile(asarPath, "assets/app-icon.png");
  const productivityService = asar.extractFile(asarPath, "productivity-service.js").toString("utf8");
  const productivitySuite = asar.extractFile(asarPath, "ui/productivity-suite.js").toString("utf8");
  if (!main.includes('loadFile(path.join(__dirname, "index.html"))')) throw new Error("Packaged application does not use a packaged main window path.");
  if (!index.includes("chat-panel-toggle-icon")) throw new Error("Packaged interface is not the current interface version.");
  if (!index.includes("openJournal") || !journalPage.includes("Окно независимое") || !journalWindowScript.includes("api.updateSettings") || !journalService.includes("listWithProjectHistory")) {
    throw new Error("Packaged application does not contain the application journal.");
  }
  if (!index.includes("workspace-view-switch") || !index.includes("toolbar-left") || !index.includes("toolbar-right") || !index.includes("codeMapLayer")) throw new Error("Packaged interface does not contain the centered map switch and code map foundation.");
  if (!index.includes("codeMapRightPanel") || !index.includes("codeMapExpansionPolicy") || !index.includes("codeMapEditorMonaco") || !index.includes("onDiagnosticsRequest") || !index.includes("runCodeMapFolderSearch") || !index.includes("codeMapSearchClose") || !journalPage.includes("runDiagnostics") || !journalWindowScript.includes("runCodeMapDiagnostics")) {
    throw new Error("Packaged interface does not contain the code-map workbench, source editor, and diagnostics.");
  }
  if (index.includes("codeMapDeleteModal") || !index.includes("requestTrashProjectItem") || !codeMapIpc.includes("code-map:request-trash-project-item") || !preload.includes("onItemTrashed") || !deleteConfirmationPage.includes('id="confirm"') || !deleteConfirmationPreload.includes("delete-confirmation:confirm") || !main.includes("openDeleteConfirmation") || !main.includes("shell.trashItem")) {
    throw new Error("Packaged application does not contain isolated confirmed recycle-bin deletion.");
  }
  if (!taskCenter.includes('value="idea"') || !taskCenter.includes('value="work"') || !taskCenter.includes('value="full"')) {
    throw new Error("Packaged interface does not contain the three independent execution levels.");
  }
  if (!taskCenter.includes('value="none"') || !taskCenter.includes('value="quick"') || !taskCenter.includes('value="standard"')) {
    throw new Error("Packaged interface does not contain the independent verification selector.");
  }
  if (!taskCenter.includes('data-tab="task"') || !taskCenter.includes('data-tab="plan"') || !taskCenter.includes('data-tab="stages"') || !taskCenter.includes('data-tab="checks"') || !taskCenter.includes('data-tab="models"') || !taskCenter.includes('data-tab="memory"') || !taskCenter.includes('data-tab="history"') || !taskCenter.includes('data-tab="result"')) {
    throw new Error("Packaged Task Center does not contain the adult task detail tabs.");
  }
  if (!taskCenterScript.includes("apply-model-route") || !taskCenterScript.includes("updateStageRoutes") || taskCenter.includes('id="toggleQueue"') || !taskProjection.includes("class TaskProjectionService")) {
    throw new Error("Packaged Task Center does not contain the compact task controls, model editing, and task projections.");
  }
  if(!main.includes("runTrackedChatMessage")||!main.includes("ensureDescriptionActivity")||!taskProjection.includes('task.action === "llm"')||!llmActivity.includes("class LlmActivityService")){
    throw new Error("Packaged application does not route real LLM requests into Task Center.");
  }
  if(!index.includes('id="ideaAutoLayout"')||!index.includes("arrangeIdeaCapsules")||!ideaLayout.includes("function arrangeIdeaCapsules")||!index.includes("layout-edge-handle")||!index.includes('data-layout-handle="n"')||!index.includes('data-layout-handle="e"')||!index.includes('data-layout-handle="s"')||!index.includes('data-layout-handle="w"')){
    throw new Error("Packaged application does not contain idea-capsule layout and four-sided drawing-area resizing.");
  }
  if(!index.includes('id="guidedTourHelp"')||!taskCenter.includes('id="taskCenterTourHelp"')||!guidedTour.includes("function computePlacement")||!guidedTour.includes("lastStepId")){
    throw new Error("Packaged application does not contain the contextual guided tutorial.");
  }
  if(!interfaceThemesCss.includes("--scroll-thumb-hover")||!interfaceThemesCss.includes("::-webkit-scrollbar-corner")||!interfaceThemesJs.includes('"--scroll-track"')||!interfaceThemesJs.includes('"--scroll-thumb-hover"')){
    throw new Error("Packaged application does not contain harmonized theme-aware scrollbars.");
  }
  if (!codeMapService.includes("class CodeMapService") || !codeMapService.includes("readSourceFile") || !codeMapService.includes("saveSourceFile")) {
    throw new Error("Packaged application does not contain the safe CodeMapService source workflow.");
  }
  if (!codeMapViewModel.includes("expandSingle") || !codeMapViewModel.includes("collapseSingle")) {
    throw new Error("Packaged application does not contain deterministic single-branch navigation.");
  }
  asar.extractFile(asarPath, path.join("node_modules", "monaco-editor", "min", "vs", "loader.js"));
  if (!workspaceService.includes("ensureInternalTaskForExecution") || !workspaceService.includes("execution_level")) {
    throw new Error("Packaged application does not contain the managed TASK-NNN lifecycle.");
  }
  if (!managedTaskExecutor.includes("readExecutionReceipt") || !managedTaskExecutor.includes("managedWorkflowCompletion")) {
    throw new Error("Packaged application does not enforce execution receipts and full workflow completion.");
  }
  if(!main.includes("sandbox:true")||!index.includes("Content-Security-Policy")||!productivityService.includes("class RecoveryService")||!productivityService.includes("class GitChangeService")||!productivityService.includes("class AiSafetyService")||!productivitySuite.includes("reviewAiPreflight")||!productivitySuite.includes("showCommandPalette")){
    throw new Error("Packaged application does not contain recovery, Git changes, AI safety, accessibility, and renderer hardening.");
  }
  if(!appIcon?.length||packageJson.build?.win?.icon!=="assets/app-icon.png")throw new Error("Packaged application does not contain its own application icon.");
  const roslynTool = path.join(unpackedRoot, "tools", "code-map-roslyn", "bin", "Release", "net8.0", "CodeMapRoslyn.dll");
  if (!fs.existsSync(roslynTool)) throw new Error("Packaged application does not contain the Roslyn code-map analyser.");
  const pythonTool = path.join(unpackedRoot, "tools", "code-map-python", "analyze.py");
  if (!fs.existsSync(pythonTool)) throw new Error("Packaged application does not contain the Python code-map analyser.");
  const routingTool = path.join(unpackedRoot, "system-template-codex", "scripts", "route_work.py");
  const packageManifest = path.join(unpackedRoot, "system-template-codex", "PACKAGE-MANIFEST.json");
  if (!fs.existsSync(routingTool) || !fs.readFileSync(routingTool, "utf8").includes("choose_task_process_profile")) {
    throw new Error("Packaged application does not contain execution-level process routing.");
  }
  if (!fs.existsSync(packageManifest)) throw new Error("Packaged application does not contain the memory-system manifest.");
}

function writeManifest() {
  const manifestPath = path.join(releasesDirectory, "stable-release.json");
  const temporaryPath = `${manifestPath}.tmp`;
  const manifest = {
    releaseId,
    executable: executableRelativePath.split(path.sep).join("/"),
    builtAt: now.toISOString(),
    version: packageJson.version
  };
  fs.writeFileSync(temporaryPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.renameSync(temporaryPath, manifestPath);
}

async function main() {
  fs.mkdirSync(releasesDirectory, {recursive: true});
  if (!quickBuild) {
    run("dotnet", ["build", "tools/code-map-roslyn/CodeMapRoslyn.csproj", "-c", "Release", "--nologo"]);
    run("python", ["system-template-codex/scripts/package_manifest.py"]);
    run(process.execPath, ["--test", ...testFiles]);
  } else console.log("Quick stable build: full test suite was intentionally skipped.");
  await build({
    targets: Platform.WINDOWS.createTarget(["dir"], Arch.x64),
    config: {...packageJson.build, directories: {...(packageJson.build?.directories || {}), output: outputDirectory}}
  });
  verifyRelease();
  writeManifest();
  console.log(`Stable release is ready: ${releaseId}`);
}

main().catch(error => {
  console.error(`Stable release was not created: ${error.message}`);
  process.exitCode = 1;
});
