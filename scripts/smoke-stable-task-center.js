const path = require("path");
const fs = require("fs/promises");
const { _electron: electron } = require("playwright-core");

async function main() {
  const root = path.resolve(__dirname, "..");
  const manifest = JSON.parse(await fs.readFile(path.join(root, "releases", "stable-release.json"), "utf8"));
  const executable = path.join(root, ...manifest.executable.split("/"));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const projectRoot = path.join(root, "artifacts", "stable-task-center-smoke", `project-${stamp}`);
  const screenshotRoot = path.join(root,"artifacts","screenshots","stable-task-center",stamp);
  await fs.mkdir(projectRoot, {recursive: true});
  await fs.mkdir(screenshotRoot,{recursive:true});
  const env = {...process.env, VSC_UI_AUTOMATION:"1"};
  delete env.ELECTRON_RUN_AS_NODE;
  const application = await electron.launch({executablePath:executable,cwd:path.dirname(executable),env});
  const mainWindow = await application.firstWindow();
  const errors = [];
  application.on("window", page => page.on("pageerror", error => errors.push(error.stack || error.message)));
  try {
    await mainWindow.waitForFunction(() => Boolean(window.desktopAPI?.tasks?.connectProject), null, {timeout:30000});
    await mainWindow.evaluate(async selectedProject => {
      await window.desktopAPI.tasks.connectProject(selectedProject);
    },projectRoot);
    const centerPromise = application.waitForEvent("window");
    await mainWindow.evaluate(()=>window.desktopAPI.tasks.openCenter());
    const center = await centerPromise;
    await center.waitForURL(/task-center\.html/);
    await center.waitForSelector("#tabs");
    const emptyUi=await center.evaluate(()=>({tabs:document.querySelectorAll("#tabs [data-tab]").length,disabled:document.querySelectorAll("#tabs [data-tab]:disabled").length,emptyVisible:!document.getElementById("emptyState").hidden,detailHidden:document.getElementById("taskDetail").hidden}));
    await center.screenshot({path:path.join(screenshotRoot,"01-empty-tabs.png")});
    const result = await mainWindow.evaluate(async () => {
      const task = await window.desktopAPI.tasks.create({
        title:"Проверка стабильной сборки",description:"Проверить встроенный Центр управления без запуска Codex.",
        status:"draft",executionLevel:"work",modelTemplateId:"builtin-ordinary",verification:"standard"
      });
      const detail = await window.desktopAPI.tasks.detail(task.id);
      return {taskId:task.id,stageCount:detail.process.stages.length};
    });
    await center.waitForSelector(".task-card");
    await center.locator(".task-card").click();
    await center.waitForFunction(()=>document.querySelectorAll("#tabs [data-tab]:disabled").length===0);
    await center.screenshot({path:path.join(screenshotRoot,"02-selected-tabs.png")});
    const ui = await center.evaluate(() => ({
      tabs:document.querySelectorAll("#tabs [data-tab]").length,
      cards:document.querySelectorAll(".task-card").length,
      newTask:Boolean(document.getElementById("newTask")),
      queueControlRemoved:!document.getElementById("toggleQueue")
    }));
    if(emptyUi.tabs!==8||emptyUi.disabled!==8||!emptyUi.emptyVisible||!emptyUi.detailHidden)throw new Error(`Stable empty UI mismatch: ${JSON.stringify(emptyUi)}`);
    if (result.stageCount !== 8 || ui.tabs !== 8 || ui.cards !== 1 || !ui.newTask || !ui.queueControlRemoved) throw new Error(`Stable UI mismatch: ${JSON.stringify({result,ui})}`);
    if (errors.length) throw new Error(errors.join("\n"));
    process.stdout.write(`${JSON.stringify({releaseId:manifest.releaseId,executable,projectRoot,result,emptyUi,ui,errors,screenshots:[path.join(screenshotRoot,"01-empty-tabs.png"),path.join(screenshotRoot,"02-selected-tabs.png")]},null,2)}\n`);
  } finally {
    await application.close();
  }
}

main().catch(error => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
