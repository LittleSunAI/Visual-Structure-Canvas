const path=require("path");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");
const {ProjectWorkspaceService}=require("../project-workspace-service");
const {LlmActivityService}=require("../llm-activity-service");

async function main(){
  const root=path.resolve(__dirname,".."),stamp=new Date().toISOString().replace(/[:.]/g,"-"),projectRoot=path.join(root,"artifacts","llm-task-center-ui",`project-${stamp}`),outputRoot=path.join(root,"artifacts","screenshots","llm-task-center",stamp);
  await fs.mkdir(projectRoot,{recursive:true});await fs.mkdir(outputRoot,{recursive:true});
  const workspace=new ProjectWorkspaceService({templatePath:path.join(root,"system-template-codex")}),activity=new LlmActivityService({workspaceService:workspace});
  const task=await activity.start(projectRoot,{title:"Расшифровка файлов и папок: src",description:"Создать понятные названия и описания выбранной области.",operationType:"code-map-description",operationLabel:"Расшифровка файлов и папок",source:"code-map",modelId:"gpt-5.4-mini",reasoningEffort:"low",total:8,current:"src/app.js"});
  await activity.progress(projectRoot,task.id,{total:8,completed:8,current:"src/view.js",usage:{inputTokens:1200,outputTokens:300,totalTokens:1500}},{force:true});
  await activity.finish(projectRoot,task.id,{status:"completed",total:8,completed:8,usage:{inputTokens:1200,outputTokens:300,totalTokens:1500},modelId:"gpt-5.4-mini",reasoningEffort:"low",summary:"Расшифровка завершена: 8 объектов."});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath:require("electron"),args:[root],cwd:root,env});
  const errors=[];application.on("window",page=>page.on("pageerror",error=>errors.push(error.stack||error.message)));
  try{
    const mainWindow=await application.firstWindow();await mainWindow.waitForFunction(()=>Boolean(window.desktopAPI?.tasks?.connectProject));await mainWindow.evaluate(project=>window.desktopAPI.tasks.connectProject(project),projectRoot);
    const centerPromise=application.waitForEvent("window");await mainWindow.evaluate(()=>window.desktopAPI.tasks.openCenter());const center=await centerPromise;await center.waitForURL(/task-center\.html/);await center.setViewportSize({width:1360,height:840});await center.waitForSelector(".task-card");
    await center.locator(".task-card").filter({hasText:"Расшифровка файлов"}).click();await center.waitForFunction(()=>document.getElementById("detailTitle")?.textContent?.includes("Расшифровка"));
    const taskUi=await center.evaluate(()=>({startDisabled:document.getElementById("startTask")?.disabled,pauseDisabled:document.getElementById("pauseTask")?.disabled,stopDisabled:document.getElementById("stopTask")?.disabled,metrics:[...document.querySelectorAll(".metric-card")].map(item=>item.textContent.trim()),cards:document.querySelectorAll(".task-card").length}));
    await center.locator('[data-tab="stages"]').click();await center.waitForSelector(".stage");const stages=await center.locator(".stage").count();
    await center.locator('[data-tab="models"]').click();await center.waitForSelector(".panel h2");const modelsText=await center.locator("#tabContent").innerText();
    const screenshot=path.join(outputRoot,"llm-task.png");await center.screenshot({path:screenshot,fullPage:false});
    if(!taskUi.startDisabled||!taskUi.pauseDisabled||!taskUi.stopDisabled||taskUi.cards!==1||!taskUi.metrics.some(value=>value.includes("8 из 8"))||stages!==1||!modelsText.includes("Модель запроса")||!modelsText.includes("gpt-5.4-mini")||errors.length)throw new Error(`Invalid tracked LLM UI: ${JSON.stringify({taskUi,stages,modelsText,errors})}`);
    const report={ok:true,projectRoot,outputRoot,taskUi,stages,modelsText,screenshot,errors};await fs.writeFile(path.join(outputRoot,"report.json"),JSON.stringify(report,null,2),"utf8");process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{await application.close();}
}
main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
