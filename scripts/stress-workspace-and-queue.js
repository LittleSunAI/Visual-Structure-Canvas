const path = require("path");
const fs = require("fs/promises");
const { performance } = require("perf_hooks");
const { _electron: electron } = require("playwright-core");

function stamp() { return new Date().toISOString().replace(/[:.]/g, "-"); }
async function exists(file) { try { await fs.access(file); return true; } catch (_) { return false; } }

function buildCanvas(nodeCount = 500) {
  const nodes = Array.from({ length: nodeCount }, (_, index) => ({
    id: `stress-node-${index + 1}`,
    title: `Stress capsule ${index + 1}`,
    category: index % 4 === 0 ? "Architecture" : "Test",
    type: index % 5 === 0 ? "core" : "text",
    description: `Persistent stress-test capsule ${index + 1}.`,
    x: 60 + (index % 20) * 190,
    y: 60 + Math.floor(index / 20) * 125,
    width: 165,
    height: 90,
    details: [],
    attachments: []
  }));
  const connections = Array.from({ length: nodeCount - 1 }, (_, index) => ({
    id: `stress-link-${index + 1}`,
    from: nodes[index].id,
    to: nodes[index + 1].id,
    type: "relation"
  }));
  return { version: 1, canvas: { width: 4200, height: 3300, zoom: 1, panX: 0, panY: 0 }, nodes, layouts: [], connections };
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const runRoot = path.join(root, "artifacts", "full-test-runs", `stress-${stamp()}`);
  const projectRoot = path.join(runRoot, "projects", "P05-stress-workspace");
  await fs.mkdir(projectRoot, { recursive: true });
  const env = { ...process.env, VSC_UI_AUTOMATION: "1" };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath: require("electron"), args: [root], cwd: root, env });
  const mainWindow = await app.firstWindow();
  const errors = [];
  app.on("window", page => page.on("pageerror", error => errors.push(error.stack || error.message)));
  mainWindow.on("pageerror", error => errors.push(error.stack || error.message));
  try {
    await mainWindow.waitForFunction(() => Boolean(window.desktopAPI?.tasks?.connectProject));
    const started = performance.now();
    const result = await mainWindow.evaluate(async ({ projectRoot, canvas }) => {
      const timings = {};
      let mark = performance.now();
      const installed = await window.desktopAPI.tasks.connectProject(projectRoot);
      timings.installMs = Math.round(performance.now() - mark);
      mark = performance.now();
      await window.desktopAPI.saveProject({ projectRoot, projectJson: JSON.stringify(canvas), files: [] });
      timings.saveCanvasMs = Math.round(performance.now() - mark);
      mark = performance.now();
      await window.desktopAPI.tasks.connectProject(projectRoot);
      timings.reopenMs = Math.round(performance.now() - mark);
      mark = performance.now();
      const created = [];
      for (let index = 0; index < 120; index += 1) {
        created.push(await window.desktopAPI.tasks.create({
          title: `Stress task ${String(index + 1).padStart(3, "0")}`,
          description: "Queued persistence and projection stress test.",
          status: "queued",
          executionLevel: index % 3 === 0 ? "idea" : index % 3 === 1 ? "work" : "full",
          modelTemplateId: index % 3 === 0 ? "builtin-simple" : index % 3 === 1 ? "builtin-ordinary" : "builtin-complex",
          verification: index % 4 === 0 ? "none" : index % 4 === 1 ? "quick" : index % 4 === 2 ? "standard" : "full",
          capsuleIds: ["stress-node-1"]
        }));
      }
      timings.createTasksMs = Math.round(performance.now() - mark);
      await window.desktopAPI.tasks.pause(created[11].id);
      await window.desktopAPI.tasks.stop(created[22].id);
      await window.desktopAPI.tasks.setQueuePaused(true);
      mark = performance.now();
      const overview = await window.desktopAPI.tasks.overview();
      const detail = await window.desktopAPI.tasks.detail(created[119].id);
      timings.readProjectionMs = Math.round(performance.now() - mark);
      return { installed, created, overview, detail, timings };
    }, { projectRoot, canvas: buildCanvas() });

    const centerPromise = app.waitForEvent("window");
    await mainWindow.evaluate(() => window.desktopAPI.tasks.openCenter());
    const center = await centerPromise;
    await center.waitForURL(/task-center\.html/);
    await center.setViewportSize({ width: 1440, height: 920 });
    await center.waitForSelector(".task-card");
    await center.locator(".task-card").filter({ hasText: "Stress task 120" }).click();
    await center.locator("#tabs [data-tab='stages']").click();
    await center.waitForSelector(".stage");
    await center.waitForFunction(() => document.querySelector(".task-card.selected h3")?.textContent === "Stress task 120");
    const centerState = await center.evaluate(() => ({
      cards: document.querySelectorAll(".task-card").length,
      tabs: document.querySelectorAll("#tabs [data-tab]").length,
      stages: document.querySelectorAll(".stage").length,
      selected: document.querySelector(".task-card.selected h3")?.textContent || null
    }));
    await center.screenshot({ path: path.join(runRoot, "task-center-stress.png"), fullPage: false });
    await center.close();

    const reloaded = JSON.parse(await fs.readFile(path.join(projectRoot, "capsules", "project.json"), "utf8"));
    const taskRoot = path.join(projectRoot, "Система памяти и управления", ".visual-structure-canvas", "tasks");
    const report = {
      runRoot,
      projectRoot,
      durationMs: Math.round(performance.now() - started),
      timings: result.timings,
      canvas: { nodes: reloaded.nodes.length, connections: reloaded.connections.length },
      queue: {
        taskCount: result.overview.tasks.length,
        queuePaused: result.overview.dispatcher.queuePaused,
        paused: result.overview.tasks.find(item => item.id === result.created[11].id)?.status,
        stopped: result.overview.tasks.find(item => item.id === result.created[22].id)?.status,
        selectedStageCount: result.detail.process.stages.length
      },
      ui: centerState,
      files: { taskRoot: await exists(taskRoot), screenshot: await exists(path.join(runRoot, "task-center-stress.png")) },
      errors
    };
    const failures = [];
    if (report.canvas.nodes !== 500 || report.canvas.connections !== 499) failures.push("Large canvas lost nodes or links.");
    if (report.queue.taskCount !== 120 || !report.queue.queuePaused || report.queue.paused !== "paused" || report.queue.stopped !== "interrupted") failures.push("Queue state was not persisted correctly under load.");
    if (report.queue.selectedStageCount !== 8 || report.ui.cards !== 120 || report.ui.tabs !== 8 || report.ui.stages !== 8 || !/120/.test(report.ui.selected || "")) failures.push("Task Center failed to render the loaded queue.");
    if (report.timings.installMs > 2000) failures.push(`Initial project preparation is too slow: ${report.timings.installMs} ms.`);
    if (report.timings.reopenMs > 1000) failures.push(`Repeated project opening is too slow: ${report.timings.reopenMs} ms.`);
    if (report.timings.createTasksMs > 5000) failures.push(`Creating 120 tasks is too slow: ${report.timings.createTasksMs} ms.`);
    if (report.timings.readProjectionMs > 500) failures.push(`Task projection is too slow: ${report.timings.readProjectionMs} ms.`);
    if (!report.files.taskRoot || !report.files.screenshot) failures.push("Stress artifacts are missing.");
    if (errors.length) failures.push(`Renderer errors: ${errors.join(" | ")}`);
    report.failures = failures;
    report.verdict = failures.length ? "FAILED" : "PASSED";
    await fs.writeFile(path.join(runRoot, "stress-report.json"), JSON.stringify(report, null, 2), "utf8");
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (failures.length) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch(error => { process.stderr.write(`${error.stack || error.message}\n`); process.exitCode = 1; });
