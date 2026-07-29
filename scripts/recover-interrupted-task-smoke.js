const path = require("path");
const fs = require("fs/promises");
const { _electron: electron } = require("playwright-core");

function stamp() { return new Date().toISOString().replace(/[:.]/g, "-"); }

async function launch(root) {
  const env = { ...process.env, VSC_UI_AUTOMATION: "1" };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath: require("electron"), args: [root], cwd: root, env });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.desktopAPI?.tasks?.connectProject));
  return { app, page };
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const projectRoot = path.resolve(process.argv[2] || path.join(root, "artifacts", "full-test-runs", `recovery-${stamp()}`, "projects", "P06-recovery"));
  await fs.mkdir(projectRoot, { recursive: true });
  let first = await launch(root);
  let created;
  try {
    created = await first.page.evaluate(async selectedProject => {
      await window.desktopAPI.tasks.connectProject(selectedProject);
      const task = await window.desktopAPI.tasks.create({
        title: "recovery-interrupted-task",
        description: "Synthetic in-flight task used only to verify restart recovery.",
        status: "queued",
        executionLevel: "work",
        verification: "standard"
      });
      return window.desktopAPI.tasks.update(task.id, {
        status: "running",
        execution: { attempts: 1, phase: "analysis", stages: {} }
      });
    }, projectRoot);
  } finally {
    await first.app.close();
  }

  const second = await launch(root);
  try {
    const result = await second.page.evaluate(async selectedProject => {
      await window.desktopAPI.tasks.connectProject(selectedProject);
      const overview = await window.desktopAPI.tasks.overview();
      return overview.tasks.map(task => ({ id: task.id, title: task.title, status: task.status, phase: task.activeStage, error: task.error }));
    }, projectRoot);
    const task = result.find(item => item.id === created.id);
    // A work-level task returns to the explicit approval stage after restart;
    // idea-level tasks would return directly to execution because they have no approval stage.
    if (!task || task.status !== "waiting" || task.phase !== "approval" || !/закрыто|перезапущено/i.test(task.error || "")) {
      throw new Error(`Interrupted task was not safely recovered: ${JSON.stringify({ task, result })}`);
    }
    const report = { projectRoot, beforeRestart: { id: created.id, status: created.status, phase: created.execution?.phase }, afterRestart: task, verdict: "PASSED" };
    await fs.writeFile(path.join(path.dirname(path.dirname(projectRoot)), "recovery-report.json"), JSON.stringify(report, null, 2), "utf8");
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await second.app.close();
  }
}

main().catch(error => { process.stderr.write(`${error.stack || error.message}\n`); process.exitCode = 1; });
