const path = require("path");
const fs = require("fs/promises");
const { _electron: electron } = require("playwright-core");

function stamp() { return new Date().toISOString().replace(/[:.]/g, "-"); }
function projectPayload() {
  const nodes = Array.from({length: 30}, (_, index) => ({
    id: `test-node-${index + 1}`,
    title: `Тестовая капсула ${index + 1}`,
    category: index % 2 ? "Тест" : "Архитектура",
    type: index % 3 ? "text" : "core",
    description: `Описание тестовой капсулы ${index + 1}.`,
    x: 80 + (index % 6) * 230,
    y: 90 + Math.floor(index / 6) * 155,
    width: 190,
    height: 105,
    details: [],
    attachments: []
  }));
  const connections = Array.from({length: 29}, (_, index) => ({
    id: `test-link-${index + 1}`,
    from: nodes[index].id,
    to: nodes[index + 1].id,
    type: "relation"
  }));
  return {version: 1, canvas: {width: 2200, height: 1300, zoom: 1, panX: 0, panY: 0}, nodes, layouts: [], connections};
}

async function exists(file) { try { await fs.access(file); return true; } catch (_) { return false; } }

async function main() {
  const root = path.resolve(__dirname, "..");
  const runRoot = path.join(root, "artifacts", "full-test-runs", `lifecycle-${stamp()}`);
  const projectRoot = path.join(runRoot, "projects", "P00-empty-to-idea");
  const screenshotRoot = path.join(runRoot, "screenshots");
  await fs.mkdir(projectRoot, {recursive: true});
  await fs.mkdir(screenshotRoot, {recursive: true});
  const env = {...process.env, VSC_UI_AUTOMATION: "1"};
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({executablePath: require("electron"), args: [root], cwd: root, env});
  const mainWindow = await app.firstWindow();
  const errors = [];
  app.on("window", page => page.on("pageerror", error => errors.push(error.stack || error.message)));
  mainWindow.on("pageerror", error => errors.push(error.stack || error.message));
  try {
    await mainWindow.waitForFunction(() => Boolean(window.desktopAPI?.tasks?.connectProject));
    const firstCenterPromise = app.waitForEvent("window");
    const initial = await mainWindow.evaluate(async selectedProject => {
      const connected = await window.desktopAPI.tasks.connectProject(selectedProject);
      const beforeSave = await window.desktopAPI.tasks.overview();
      const payload = JSON.stringify({
        version: 1,
        canvas: {width: 2200, height: 1300, zoom: 1, panX: 0, panY: 0},
        nodes: Array.from({length: 30}, (_, index) => ({id:`test-node-${index + 1}`,title:`Тестовая капсула ${index + 1}`,category:index % 2 ? "Тест" : "Архитектура",type:index % 3 ? "text" : "core",description:`Описание тестовой капсулы ${index + 1}.`,x:80+(index%6)*230,y:90+Math.floor(index/6)*155,width:190,height:105,details:[],attachments:[]})),
        layouts: [],
        connections: Array.from({length:29}, (_, index) => ({id:`test-link-${index + 1}`,from:`test-node-${index + 1}`,to:`test-node-${index + 2}`,type:"relation"}))
      });
      const saved = await window.desktopAPI.saveProject({projectRoot:selectedProject, projectJson:payload, files:[]});
      const reconnected = await window.desktopAPI.tasks.connectProject(selectedProject);
      const template = await window.desktopAPI.tasks.saveModelTemplate({name:"Lifecycle custom",groups:{analysis:{modelId:"gpt-5.6-luna",reasoningEffort:"medium"},implementation:{modelId:"gpt-5.6-terra",reasoningEffort:"high"},review:{modelId:"gpt-5.6-sol",reasoningEffort:"high"}}});
      const created = [];
      for (const level of ["idea", "work", "full"]) {
        created.push(await window.desktopAPI.tasks.create({title:`${level} lifecycle task`,description:`Проверка сохранения уровня ${level}.`,status:"queued",executionLevel:level,modelTemplateId:template.id,verification:level === "idea" ? "none" : "standard",capsuleIds:["test-node-1"]}));
      }
      await window.desktopAPI.tasks.pause(created[2].id);
      await window.desktopAPI.tasks.setQueuePaused(true);
      const overview = await window.desktopAPI.tasks.overview();
      const detail = await window.desktopAPI.tasks.detail(created[1].id);
      await window.desktopAPI.tasks.openCenter();
      return {connected, beforeSave, saved, reconnected, template, created, overview, detail};
    }, projectRoot);

    const center = await firstCenterPromise;
    await center.waitForURL(/task-center\.html/);
    await center.setViewportSize({width: 1440, height: 900});
    await center.waitForSelector(".task-card");
    await center.locator(".task-card").filter({hasText: "work lifecycle task"}).click();
    await center.locator("#tabs [data-tab='stages']").click();
    await center.waitForSelector(".stage");
    await center.screenshot({path: path.join(screenshotRoot, "task-center-lifecycle.png"), fullPage: false});
    const centerState = await center.evaluate(() => ({
      cards: document.querySelectorAll(".task-card").length,
      tabs: document.querySelectorAll("#tabs [data-tab]").length,
      stages: document.querySelectorAll(".stage").length,
      selected: document.querySelector(".task-card.selected h3")?.textContent || null,
      queuePausedLabel: document.getElementById("toggleQueue")?.textContent || null
    }));
    await center.close();
    const secondCenterPromise = app.waitForEvent("window");
    await mainWindow.evaluate(() => window.desktopAPI.tasks.openCenter());
    const secondCenter = await secondCenterPromise;
    await secondCenter.waitForURL(/task-center\.html/);
    await secondCenter.waitForSelector(".task-card");
    await secondCenter.close();

    const windowChecks = await app.evaluate(({BrowserWindow}) => {
      const window = BrowserWindow.getAllWindows().find(item => item.getTitle().includes("Visual Structure Canvas"));
      window.minimize();
      const minimized = window.isMinimized();
      window.restore();
      const restored = !window.isMinimized() && window.isVisible();
      window.maximize();
      const maximized = window.isMaximized();
      window.unmaximize();
      return {minimized, restored, maximized, windowCount: BrowserWindow.getAllWindows().length};
    });

    const projectJsonPath = path.join(projectRoot, "capsules", "project.json");
    const systemRoot = path.join(projectRoot, "Система памяти и управления");
    const required = [
      path.join(projectRoot, "capsules"),
      projectJsonPath,
      path.join(systemRoot, "AGENTS.md"),
      path.join(systemRoot, ".visual-structure-canvas", "tasks"),
      path.join(systemRoot, ".visual-structure-canvas", "settings", "dispatcher.json")
    ];
    const savedProject = JSON.parse(await fs.readFile(projectJsonPath, "utf8"));
    const report = {
      runRoot, projectRoot,
      initial: {
        systemFilesAdded: initial.connected.copiedSystemFiles,
        projectExistedBeforeSave: Boolean(initial.connected.hasProject),
        taskCountBeforeSave: initial.beforeSave.tasks.length
      },
      saved: {nodes: savedProject.nodes.length, connections: savedProject.connections.length},
      tasks: {
        statuses: initial.overview.tasks.map(task => ({title: task.title, status: task.status, level: task.executionLevel, verification: task.verification})),
        queuePaused: initial.overview.dispatcher.queuePaused,
        workStageCount: initial.detail.process.stages.length,
        workMemoryCount: initial.detail.memory.length
      },
      centerState, windowChecks,
      requiredFiles: Object.fromEntries(await Promise.all(required.map(async item => [item, await exists(item)]))),
      errors
    };
    const failures = [];
    if (report.initial.projectExistedBeforeSave) failures.push("An empty project unexpectedly contained canvas data before save.");
    if (report.saved.nodes !== 30 || report.saved.connections !== 29) failures.push("Saved canvas lost nodes or connections.");
    if (!report.tasks.queuePaused || report.tasks.workStageCount !== 8 || report.tasks.workMemoryCount < 3) failures.push("Task projection or dispatcher state is incomplete.");
    if (centerState.cards !== 3 || centerState.tabs !== 8 || centerState.stages !== 8 || !/work lifecycle task/.test(centerState.selected || "")) failures.push("Task Center lifecycle view is incomplete.");
    if (!windowChecks.minimized || !windowChecks.restored || !windowChecks.maximized) failures.push("Window lifecycle is incomplete.");
    if (Object.values(report.requiredFiles).some(value => !value)) failures.push("Required project structure is incomplete.");
    if (errors.length) failures.push(`Renderer errors: ${errors.join(" | ")}`);
    report.failures = failures;
    report.verdict = failures.length ? "FAILED" : "PASSED";
    await fs.writeFile(path.join(runRoot, "lifecycle-report.json"), JSON.stringify(report, null, 2), "utf8");
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (failures.length) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch(error => { process.stderr.write(`${error.stack || error.message}\n`); process.exitCode = 1; });
