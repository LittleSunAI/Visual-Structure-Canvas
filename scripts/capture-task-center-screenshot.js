const path = require("path");
const fs = require("fs/promises");
const { _electron: electron } = require("playwright-core");

async function main() {
  const applicationRoot = path.resolve(__dirname, "..");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const projectRoot = path.join(applicationRoot, "artifacts", "task-center-smoke", `project-${stamp}`);
  const outputRoot = path.join(applicationRoot, "artifacts", "screenshots", "task-center", stamp);
  await fs.mkdir(projectRoot, {recursive: true});
  await fs.mkdir(outputRoot, {recursive: true});

  const env = {...process.env, VSC_UI_AUTOMATION: "1"};
  delete env.ELECTRON_RUN_AS_NODE;
  const application = await electron.launch({
    executablePath: require("electron"),
    args: [applicationRoot],
    cwd: applicationRoot,
    env
  });
  const mainWindow = await application.firstWindow();
  const pageErrors = [];
  application.on("window", page => page.on("pageerror", error => pageErrors.push(error.stack || error.message)));

  try {
    await mainWindow.waitForFunction(() => Boolean(window.desktopAPI?.tasks?.connectProject));
    const prepared = await mainWindow.evaluate(async selectedProject => {
      await window.desktopAPI.tasks.connectProject(selectedProject);
      const tasks = [];
      tasks.push(await window.desktopAPI.tasks.create({
        title: "Уточнить формулировку идеи",
        description: "Сформулировать краткое и ясное название будущей капсулы.",
        status: "draft", executionLevel: "idea", modelTemplateId: "builtin-simple", verification: "none", priority: "low"
      }));
      tasks.push(await window.desktopAPI.tasks.create({
        title: "Собрать рабочий калькулятор",
        description: "Проанализировать структуру, подготовить план и дождаться подтверждения перед записью.",
        status: "queued", executionLevel: "work", modelTemplateId: "builtin-ordinary", verification: "standard", priority: "normal"
      }));
      await window.desktopAPI.tasks.updatePlan(tasks[1].id,{revision:0,steps:[
        {title:"Уточнить требования калькулятора",status:"pending"},
        {title:"Реализовать интерфейс и вычисления",status:"pending"},
        {title:"Проверить основные сценарии",status:"pending"}
      ]});
      tasks.push(await window.desktopAPI.tasks.create({
        title: "Обновить архитектуру проекта",
        description: "Полный маршрут с базовой линией, SPEC, ролями, доказательствами и финальной проверкой.",
        status: "queued", executionLevel: "full", modelTemplateId: "builtin-complex", verification: "full", priority: "high"
      }));
      tasks.push(await window.desktopAPI.tasks.create({title:"Заблокированная проверка",description:"Тестовое состояние ошибки с сохранённым доказательством.",status:"draft",executionLevel:"work",modelTemplateId:"builtin-ordinary",verification:"standard",priority:"high"}));
      await window.desktopAPI.tasks.update(tasks[3].id,{status:"failed",execution:{attempts:1,phase:"verification",error:"Автоматическая проверка обнаружила расхождение.",stages:{intake:{status:"completed"},context:{status:"completed"},analysis:{status:"completed"},plan:{status:"completed"},execution:{status:"completed"},verification:{status:"failed",error:"node --test завершился с ошибкой"}}}});
      tasks.push(await window.desktopAPI.tasks.create({title:"Выполняющаяся задача",description:"Тестовое живое состояние этапа выполнения.",status:"draft",executionLevel:"work",modelTemplateId:"builtin-simple",verification:"quick",priority:"normal"}));
      await window.desktopAPI.tasks.update(tasks[4].id,{status:"running",execution:{attempts:1,phase:"execution",startedAt:new Date().toISOString(),stages:{intake:{status:"completed"},context:{status:"completed"},analysis:{status:"completed"},plan:{status:"completed"},execution:{status:"running",startedAt:new Date().toISOString(),modelId:"gpt-5.6-luna",reasoningEffort:"medium"}}}});
      await window.desktopAPI.tasks.pause(tasks[2].id);
      await window.desktopAPI.tasks.setQueuePaused(true);
      const overview = await window.desktopAPI.tasks.overview();
      const detail = await window.desktopAPI.tasks.detail(tasks[1].id);
      return {
        taskIds: tasks.map(task => task.id),
        statuses: overview.tasks.map(task => task.status),
        stageCount: detail.process.stages.length,
        memoryCount: detail.memory.length,
        queuePaused: overview.dispatcher.queuePaused
      };
    }, projectRoot);

    const failedReceipt=path.join(projectRoot,"Система памяти и управления",".visual-structure-canvas","task-workspaces",prepared.taskIds[3],"receipts","execution-result.json");
    await fs.mkdir(path.dirname(failedReceipt),{recursive:true});
    await fs.writeFile(failedReceipt,JSON.stringify({schemaVersion:1,taskCardId:prepared.taskIds[3],internalTaskId:null,status:"failed",changedFiles:[],checks:[{name:"Модульные тесты",actor:"ai",command:"node --test",status:"failed",details:"Один сценарий не прошёл."}],summary:"Проверка заблокировала завершение."},null,2),"utf8");

    const taskCenterPromise = application.waitForEvent("window");
    await mainWindow.evaluate(()=>window.desktopAPI.tasks.openCenter());
    const taskCenter = await taskCenterPromise;
    await taskCenter.waitForURL(/task-center\.html/);
    await taskCenter.setViewportSize({width: 1440, height: 900});
    await taskCenter.waitForSelector(".task-card", {timeout: 30000});
    await taskCenter.locator(".task-card").filter({hasText:"Собрать рабочий калькулятор"}).click();
    await taskCenter.waitForSelector(".metric-card");
    await taskCenter.screenshot({path:path.join(outputRoot, "01-task.png"), fullPage:false});
    await taskCenter.locator('[data-tab="plan"]').click();
    await taskCenter.waitForSelector(".plan-step");
    await taskCenter.locator('[data-action="edit-plan"]').click();
    await taskCenter.locator("#planSteps").fill("1. Уточнить требования калькулятора\n2. Реализовать интерфейс и вычисления\n3. Проверить основные сценарии\n4. Зафиксировать результат");
    await taskCenter.locator("#savePlan").click();
    await taskCenter.waitForFunction(()=>document.querySelectorAll(".plan-step").length===4);
    await taskCenter.screenshot({path:path.join(outputRoot, "02-plan.png"), fullPage:false});
    await taskCenter.locator('[data-tab="stages"]').click();
    await taskCenter.waitForSelector(".stage");
    await taskCenter.screenshot({path:path.join(outputRoot, "03-stages.png"), fullPage:false});
    await taskCenter.locator('[data-tab="models"]').click();
    await taskCenter.waitForSelector(".model-route-row");
    await taskCenter.locator("#taskModelTemplate").selectOption("builtin-simple");
    await taskCenter.locator('[data-action="apply-model-route"]').click();
    await taskCenter.waitForFunction(() => document.getElementById("detailModel")?.textContent?.includes("luna"));
    await taskCenter.screenshot({path:path.join(outputRoot, "04-models.png"), fullPage:false});
    await taskCenter.locator('[data-tab="checks"]').click();
    await taskCenter.locator("#taskVerification").selectOption("quick");
    await taskCenter.locator('[data-action="save-verification"]').click();
    await taskCenter.waitForFunction(() => document.getElementById("detailVerification")?.textContent === "Быстрая");
    await taskCenter.locator('[data-tab="memory"]').click();
    await taskCenter.screenshot({path:path.join(outputRoot, "05-memory.png"), fullPage:false});
    await taskCenter.locator(".task-card").filter({hasText:"Заблокированная проверка"}).click();
    await taskCenter.locator('[data-tab="checks"]').click();await taskCenter.waitForSelector(".check-row");
    await taskCenter.screenshot({path:path.join(outputRoot,"06-failed-check.png"),fullPage:false});
    await taskCenter.locator(".task-card").filter({hasText:"Выполняющаяся задача"}).click();
    await taskCenter.locator('[data-tab="stages"]').click();await taskCenter.waitForSelector(".stage.running");
    await taskCenter.screenshot({path:path.join(outputRoot,"07-running-stage.png"),fullPage:false});
    await taskCenter.locator(".task-card").filter({hasText:"Уточнить формулировку идеи"}).click();
    await taskCenter.locator('[data-tab="plan"]').click();await taskCenter.waitForSelector(".empty-tab");
    await taskCenter.screenshot({path:path.join(outputRoot,"08-empty-plan.png"),fullPage:false});

    const uiState = await taskCenter.evaluate(() => ({
      cards: document.querySelectorAll(".task-card").length,
      tabs: document.querySelectorAll("#tabs [data-tab]").length,
      project: document.getElementById("projectName")?.textContent,
      queueButtonRemoved: !document.getElementById("toggleQueue")
    }));
    const performanceState=await taskCenter.evaluate(async()=>{
      await window.desktopAPI.tasks.overview();
      const samples=[];
      for(let index=0;index<8;index+=1){const started=performance.now();await window.desktopAPI.tasks.overview();samples.push(performance.now()-started);}
      samples.sort((a,b)=>a-b);return {samplesMs:samples.map(value=>Math.round(value*10)/10),medianMs:Math.round(samples[Math.floor(samples.length/2)]*10)/10,maxMs:Math.round(Math.max(...samples)*10)/10};
    });
    const persisted = await mainWindow.evaluate(async id => window.desktopAPI.tasks.detail(id), prepared.taskIds[1]);
    if (prepared.stageCount !== 8 || prepared.memoryCount < 3 || !prepared.queuePaused) throw new Error(`Invalid task projection: ${JSON.stringify(prepared)}`);
    if (uiState.cards !== 5 || uiState.tabs !== 8 || !uiState.project?.includes(projectRoot) || !uiState.queueButtonRemoved) throw new Error(`Invalid Task Center UI: ${JSON.stringify(uiState)}`);
    if(performanceState.medianMs>500||performanceState.maxMs>1500)throw new Error(`Task Center overview is unexpectedly slow: ${JSON.stringify(performanceState)}`);
    if (persisted.task.modelTemplateId !== "builtin-simple" || persisted.task.verification !== "quick") throw new Error(`Task settings were not persisted: ${JSON.stringify(persisted.task)}`);
    if (persisted.plan.steps.length !== 4 || persisted.plan.revision !== 2) throw new Error(`Versioned plan was not persisted: ${JSON.stringify(persisted.plan)}`);
    if (pageErrors.length) throw new Error(`Renderer errors:\n${pageErrors.join("\n\n")}`);

    const report = {projectRoot, outputRoot, prepared, persistedSettings:{modelTemplateId:persisted.task.modelTemplateId,verification:persisted.task.verification},plan:{revision:persisted.plan.revision,steps:persisted.plan.steps.length},uiState,performanceState,pageErrors,screenshots:["01-task.png","02-plan.png","03-stages.png","04-models.png","05-memory.png","06-failed-check.png","07-running-stage.png","08-empty-plan.png"]};
    await fs.writeFile(path.join(outputRoot, "smoke-report.json"), JSON.stringify(report, null, 2), "utf8");
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await application.close();
  }
}

main().catch(error => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
