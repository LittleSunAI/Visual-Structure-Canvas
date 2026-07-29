const path = require("path");
const fs = require("fs/promises");
const { _electron: electron } = require("playwright-core");

async function main() {
  const applicationRoot = path.resolve(__dirname, "..");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const projectRoot = path.join(applicationRoot, "artifacts", "task-center-codex-smoke", `project-${stamp}`);
  const outputRoot = path.join(applicationRoot, "artifacts", "task-center-codex-smoke", `report-${stamp}`);
  await fs.mkdir(projectRoot, {recursive: true});
  await fs.mkdir(outputRoot, {recursive: true});
  await fs.writeFile(path.join(projectRoot, "README.md"), "# Mini project\n\nA tiny project used only to verify read-only Task Center analysis.\n", "utf8");

  const env = {...process.env, VSC_UI_AUTOMATION: "1"};
  delete env.ELECTRON_RUN_AS_NODE;
  const application = await electron.launch({executablePath:require("electron"),args:[applicationRoot],cwd:applicationRoot,env});
  const page = await application.firstWindow();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.stack || error.message));
  try {
    await page.waitForFunction(() => Boolean(window.desktopAPI?.tasks?.connectProject));
    const result = await page.evaluate(async root => {
      await window.desktopAPI.tasks.connectProject(root);
      const created = await window.desktopAPI.tasks.create({
        title: "Проверить README без изменений",
        description: "Прочитай README.md. Ничего не изменяй. Дай план из двух коротких пунктов, как сделать описание проекта понятнее.",
        status: "queued",
        executionLevel: "idea",
        modelTemplateId: "builtin-ordinary",
        verification: "none",
        accessMode: "readOnly",
        priority: "low"
      });
      const completedAnalysis = await window.desktopAPI.tasks.sendToCodex(created.id);
      const detail = await window.desktopAPI.tasks.detail(created.id);
      return {
        taskId: created.id,
        status: completedAnalysis.status,
        phase: completedAnalysis.execution?.phase,
        result: completedAnalysis.execution?.result || null,
        detailStatus: detail.summary.status,
        stages: detail.process.stages.map(stage => ({id:stage.id,status:stage.status,modelId:stage.modelId,usage:stage.usage}))
      };
    }, projectRoot);
    if (result.status !== "waiting" || result.phase !== "awaiting_user_confirmation") throw new Error(`Unexpected managed analysis state: ${JSON.stringify(result)}`);
    if (!result.result?.summary || result.result.summary.length < 10) throw new Error("Codex analysis did not return a useful summary.");
    if (pageErrors.length) throw new Error(`Renderer errors:\n${pageErrors.join("\n\n")}`);
    const report = {projectRoot,createdAt:new Date().toISOString(),result,pageErrors};
    await fs.writeFile(path.join(outputRoot, "report.json"), JSON.stringify(report, null, 2), "utf8");
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await application.close();
  }
}

main().catch(error => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
