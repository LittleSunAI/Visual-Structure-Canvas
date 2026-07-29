const path = require("path");
const fs = require("fs/promises");
const { _electron: electron } = require("playwright-core");

function stamp() { return new Date().toISOString().replace(/[:.]/g, "-"); }
async function exists(file) { try { await fs.access(file); return true; } catch (_) { return false; } }

async function main() {
  const root = path.resolve(__dirname, "..");
  const runRoot = path.join(root, "artifacts", "full-test-runs", `real-ipc-${stamp()}`);
  const projectRoot = path.join(runRoot, "projects", "P04-real-idea-write");
  await fs.mkdir(projectRoot, {recursive: true});
  const env = {...process.env, VSC_UI_AUTOMATION: "1"};
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({executablePath: require("electron"), args: [root], cwd: root, env});
  const page = await app.firstWindow();
  const errors = [];
  const guardMs = 240000;
  page.on("pageerror", error => errors.push(error.stack || error.message));
  try {
    await page.waitForFunction(() => Boolean(window.desktopAPI?.tasks?.sendToCodex));
    const result = await page.evaluate(async ({selectedProject,guardMs}) => {
      await window.desktopAPI.tasks.connectProject(selectedProject);
      const task = await window.desktopAPI.tasks.create({
        title: "Создать безопасную заметку идеи",
        description: "Создай только файл idea-note.md в корне проекта. Запиши заголовок «Идея калькулятора» и два пункта: «четыре арифметические операции» и «обработка деления на ноль». Другие продуктовые файлы не меняй.",
        status: "queued",
        executionLevel: "idea",
        modelTemplateId: "builtin-simple",
        modelId: "gpt-5.6-luna",
        reasoningEffort: "low",
        verification: "none",
        accessMode: "workspaceWrite",
        priority: "low"
      });
      const runWithGuard = async invoke => {
        let guardFired = false;
        const timer = setTimeout(() => {
          guardFired = true;
          window.desktopAPI.tasks.stop(task.id).catch(() => {});
        }, guardMs);
        try { return {value: await invoke(), guardFired}; }
        finally { clearTimeout(timer); }
      };
      const analysis = await runWithGuard(() => window.desktopAPI.tasks.sendToCodex(task.id));
      const analysisDetail = await window.desktopAPI.tasks.detail(task.id);
      let execution = null;
      let executionDetail = null;
      if (analysis.value.status === "waiting" && !analysis.guardFired) {
        execution = await runWithGuard(() => window.desktopAPI.tasks.approveExecution(task.id));
        executionDetail = await window.desktopAPI.tasks.detail(task.id);
      }
      return {taskId:task.id,analysis,analysisDetail,execution,executionDetail};
    }, {selectedProject:projectRoot,guardMs});
    const notePath = path.join(projectRoot, "idea-note.md");
    const note = await exists(notePath) ? await fs.readFile(notePath, "utf8") : null;
    const report = {
      runRoot, projectRoot,
      analysis: {status:result.analysis.value.status, guardFired:result.analysis.guardFired, phase:result.analysis.value.execution?.phase || null},
      execution: result.execution ? {status:result.execution.value.status, guardFired:result.execution.guardFired, phase:result.execution.value.execution?.phase || null} : null,
      notePath, note,
      taskResult: result.executionDetail?.result || result.analysisDetail?.result || null,
      errors
    };
    const failures = [];
    if (report.analysis.guardFired) failures.push(`Analysis exceeded the ${Math.round(guardMs/1000)}-second guard.`);
    if (report.analysis.status !== "waiting") failures.push(`Analysis did not reach waiting: ${report.analysis.status}.`);
    if (!report.execution) failures.push("Approved execution was not reached.");
    else if (report.execution.guardFired) failures.push(`Execution exceeded the ${Math.round(guardMs/1000)}-second guard.`);
    else if (report.execution.status !== "completed") failures.push(`Execution did not complete: ${report.execution.status}.`);
    if (!note || !/Идея калькулятора/.test(note) || !/деления на ноль/i.test(note)) failures.push("Expected idea-note.md content was not created.");
    if (errors.length) failures.push(`Renderer errors: ${errors.join(" | ")}`);
    report.failures = failures;
    report.verdict = failures.length ? "FAILED" : "PASSED";
    await fs.writeFile(path.join(runRoot, "real-task-write-report.json"), JSON.stringify(report, null, 2), "utf8");
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (failures.length) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch(error => { process.stderr.write(`${error.stack || error.message}\n`); process.exitCode = 1; });
