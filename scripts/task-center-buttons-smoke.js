const path=require("path");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

async function main(){
  const root=path.resolve(__dirname,"..");
  const stable=process.argv.includes("--stable");
  const manifest=stable?JSON.parse(await fs.readFile(path.join(root,"releases","stable-release.json"),"utf8")):null;
  const executable=stable?path.join(root,...manifest.executable.split("/")):require("electron");
  const projectRoot=path.join(root,"artifacts","task-center-buttons-smoke",`project-${Date.now()}`);
  await fs.mkdir(projectRoot,{recursive:true});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath:executable,args:stable?[]:[root],cwd:stable?path.dirname(executable):root,env});
  const errors=[];
  try{
    const mainWindow=await application.firstWindow();
    await mainWindow.waitForFunction(()=>Boolean(window.desktopAPI?.tasks?.connectProject),null,{timeout:30000});
    await mainWindow.evaluate(project=>window.desktopAPI.tasks.connectProject(project),projectRoot);
    const centerPromise=application.waitForEvent("window");await mainWindow.evaluate(()=>window.desktopAPI.tasks.openCenter());const center=await centerPromise;
    center.on("pageerror",error=>errors.push(error.stack||error.message));await center.waitForURL(/task-center\.html/);await center.waitForSelector("#newTask");
    const waitOpen=id=>center.waitForFunction(dialogId=>document.getElementById(dialogId)?.open,id);
    const waitClosed=id=>center.waitForFunction(dialogId=>!document.getElementById(dialogId)?.open,id);
    const closeChecks=[];
    for(const place of ["header","footer"]){
      await center.locator("#newTask").click();await waitOpen("taskDialog");
      await center.locator(`#taskDialog ${place} [data-dialog-close]`).click();await waitClosed("taskDialog");closeChecks.push(`task:${place}`);
    }
    await center.locator("#newTask").click();await waitOpen("taskDialog");await center.locator("#saveDraft").click();
    if(!await center.locator("#taskDialog").evaluate(dialog=>dialog.open))throw new Error("Empty task was saved unexpectedly.");
    if(!await center.locator("#toast").evaluate(toast=>!toast.hidden&&toast.textContent.includes("Заполните")))throw new Error("Task validation message is missing.");
    await center.locator("#title").fill("Проверка кнопок");await center.locator("#description").fill("Автоматическая проверка кнопок Центра управления.");await center.locator("#saveDraft").click();await waitClosed("taskDialog");await center.waitForSelector(".task-card");
    await center.locator("#newTask").click();await waitOpen("taskDialog");await center.locator("#title").fill("Проверка очереди");await center.locator("#description").fill("Безопасная проверка кнопки добавления в очередь.");await center.locator("#saveQueue").click();await waitClosed("taskDialog");await center.waitForFunction(()=>document.querySelectorAll(".task-card").length===2);
    await center.locator("#pauseTask").click();await center.waitForFunction(()=>document.getElementById("detailStatus")?.textContent==="На паузе");
    await center.locator("#stopTask").click();await center.waitForFunction(()=>document.getElementById("detailStatus")?.textContent==="Остановлена");
    for(const place of ["header","footer"]){
      await center.locator("#taskSettings").click();await waitOpen("taskSettingsDialog");
      await center.locator(`#taskSettingsDialog ${place} [data-dialog-close]`).click();await waitClosed("taskSettingsDialog");closeChecks.push(`settings:${place}`);
    }
    await center.locator("#taskSettings").click();await waitOpen("taskSettingsDialog");
    for(const tab of ["general","templates","tasks"]){await center.locator(`[data-settings-tab="${tab}"]`).click();if(!await center.locator(`[data-settings-page="${tab}"]`).evaluate(page=>!page.hidden))throw new Error(`Settings tab ${tab} did not open.`);}
    await center.locator("#saveTaskSettings").click();await center.waitForFunction(()=>document.getElementById("taskSettingsStatus")?.textContent.includes("сохранены"));await center.locator("#taskSettingsDialog [data-dialog-close]").first().click();await waitClosed("taskSettingsDialog");
    await center.locator('[data-tab="task"]').click();await center.locator("#editTaskTitle").fill("Проверка очереди — изменено");await center.locator('[data-action="save-task"]').click();await center.waitForFunction(()=>document.getElementById("detailTitle")?.textContent.includes("изменено"));
    await center.locator('[data-tab="plan"]').click();await center.locator('[data-action="edit-plan"]').click();await waitOpen("planDialog");await center.locator("#planDialog header [data-dialog-close]").click();await waitClosed("planDialog");closeChecks.push("plan:header");
    await center.locator('[data-action="edit-plan"]').click();await waitOpen("planDialog");await center.locator("#planDialog footer [data-dialog-close]").click();await waitClosed("planDialog");closeChecks.push("plan:footer");
    await center.locator('[data-action="edit-plan"]').click();await waitOpen("planDialog");await center.locator("#planSteps").fill("1. Проверить интерфейс\n2. Сохранить результат");await center.locator("#savePlan").click();await waitClosed("planDialog");await center.waitForFunction(()=>document.querySelectorAll(".plan-step").length===2);
    await center.locator('[data-tab="models"]').click();await center.locator('[data-action="new-template"]').click();await waitOpen("templateDialog");await center.locator("#templateDialog header [data-dialog-close]").click();await waitClosed("templateDialog");closeChecks.push("template:header");
    await center.locator('[data-action="new-template"]').click();await waitOpen("templateDialog");await center.locator("#templateDialog footer [data-dialog-close]").click();await waitClosed("templateDialog");closeChecks.push("template:footer");
    await center.locator('[data-action="new-template"]').click();await waitOpen("templateDialog");await center.locator("#templateName").fill("Шаблон проверки кнопок");await center.locator("#saveTemplate").click();await waitClosed("templateDialog");await center.waitForFunction(()=>!document.querySelector('[data-action="apply-model-route"]')?.disabled);await center.locator('[data-action="apply-model-route"]').click();await center.waitForFunction(()=>document.getElementById("modelRouteStatus")?.textContent.includes("Маршрут применён"));
    await center.locator('[data-tab="checks"]').click();await center.locator("#taskVerification").selectOption("quick");await center.locator('[data-action="save-verification"]').click();await center.waitForFunction(()=>document.getElementById("detailVerification")?.textContent==="Быстрая");
    await center.locator("#refresh").click();await center.waitForSelector(".task-card");
    if(closeChecks.length!==8)throw new Error(`Only ${closeChecks.length} close buttons were checked.`);
    if(errors.length)throw new Error(errors.join("\n\n"));
    process.stdout.write(`${JSON.stringify({ok:true,releaseId:manifest?.releaseId||"source",projectRoot,closeChecks,taskValidation:true,taskDraftSave:true,taskQueueSave:true,pause:true,stop:true,taskEdit:true,planSave:true,templateSave:true,modelRouteApply:true,verificationSave:true,settingsTabs:3,settingsSave:true,refresh:true,nativeDialogsCheckedByIpc:["attach-files","choose-project"],modelStartSkippedToAvoidExternalRequest:true,errors},null,2)}\n`);
  }finally{await application.close();}
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
