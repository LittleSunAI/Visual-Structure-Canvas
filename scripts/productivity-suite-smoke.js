"use strict";

const path=require("path");
const fs=require("fs/promises");
const {execFile}=require("child_process");
const {promisify}=require("util");
const {_electron:electron}=require("playwright-core");
const exec=promisify(execFile);
const stamp=()=>new Date().toISOString().replace(/[:.]/g,"-");

async function main(){
  const applicationRoot=path.resolve(__dirname,".."),packagedExecutable=process.argv[2]?path.resolve(process.argv[2]):null,artifactRoot=path.join(applicationRoot,"artifacts","productivity-suite-smoke",stamp()),projectRoot=path.join(artifactRoot,"project"),userData=path.join(artifactRoot,"user-data");
  await fs.mkdir(projectRoot,{recursive:true});await fs.mkdir(userData,{recursive:true});
  const initial={version:1,canvas:{width:1800,height:1200,zoom:1,panX:0,panY:0},nodes:[{id:"initial",title:"Начальная капсула",category:"Тест",type:"core",description:"Проверка",x:200,y:180,details:[],attachments:[]}],layouts:[],connections:[]};
  await fs.writeFile(path.join(projectRoot,"project.json"),JSON.stringify(initial,null,2),"utf8");await fs.writeFile(path.join(projectRoot,"sample.js"),"export function sample(){ return 1; }\n","utf8");
  const env={...process.env,VSC_UI_AUTOMATION:"1",VSC_TEST_USER_DATA:userData};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath:packagedExecutable||require("electron"),args:packagedExecutable?[]:[applicationRoot],cwd:applicationRoot,env}),page=await application.firstWindow(),errors=[];page.on("pageerror",error=>errors.push(error.stack||error.message));
  try{
    await page.waitForFunction(()=>Boolean(window.ProductivitySuite&&window.desktopAPI?.recovery));
    await page.evaluate(root=>openProject(root),projectRoot);await page.waitForFunction(root=>activeProjectPath===root,projectRoot);
    const run=args=>exec("git",args,{cwd:projectRoot,windowsHide:true});await run(["init"]);await run(["config","user.email","smoke@example.invalid"]);await run(["config","user.name","VSC Smoke"]);await run(["add","."]);await run(["commit","-m","initial"]);await fs.writeFile(path.join(projectRoot,"sample.js"),"export function sample(){ return 2; }\n","utf8");
    await page.evaluate(()=>{state.nodes.push({id:"draft",title:"Черновик",category:"Тест",type:"system",description:"Автосохранение",x:500,y:180,details:[],attachments:[]});renderNodes();});
    await page.waitForTimeout(2900);
    const recoveryBeforeRenderBurst=await page.evaluate(()=>window.desktopAPI.recovery.inspect({durableProjectJson:""}));
    await page.evaluate(()=>{for(let index=0;index<100;index++)renderNodes();});await page.waitForTimeout(2800);
    const recoveryAfterRenderBurst=await page.evaluate(()=>window.desktopAPI.recovery.inspect({durableProjectJson:""}));
    const recovery=await page.evaluate(()=>window.desktopAPI.recovery.inspect({durableProjectJson:JSON.stringify({version:1,canvas:{width:1800,height:1200,zoom:1,panX:0,panY:0},nodes:[{id:"initial",title:"Начальная капсула",category:"Тест",type:"core",description:"Проверка",x:200,y:180,details:[],attachments:[]}],layouts:[],connections:[]},null,2)}));
    await page.keyboard.press("Control+Shift+P");await page.waitForSelector(".command-dialog");const commandCount=await page.locator(".command-item").count();await page.keyboard.press("Escape");
    await page.evaluate(()=>window.ProductivitySuite.showGitChanges());await page.waitForSelector("#gitChangesWorkspace .git-change");await page.waitForFunction(()=>{const text=document.querySelector("#gitChangesWorkspace .git-diff")?.textContent||"";return text&&!text.includes("Загрузка сравнения");});const gitState=await page.evaluate(()=>({changes:document.querySelectorAll("#gitChangesWorkspace .git-change").length,diff:document.querySelector("#gitChangesWorkspace .git-diff")?.textContent||""}));await page.screenshot({path:path.join(artifactRoot,"git-changes.png")});await page.keyboard.press("Escape");
    const preflight=await page.evaluate(()=>window.desktopAPI.aiSafety.preflight({scope:{kind:"file",path:"sample.js"},mode:"code",modelId:"smoke",reasoningEffort:"low"}));
    const reviewPromise=page.evaluate(report=>window.ProductivitySuite.reviewAiPreflight(report),preflight);await page.waitForSelector("[data-ai-start]");const preflightUi=await page.evaluate(()=>({title:document.querySelector("#productivityDialogTitle")?.textContent,metrics:[...document.querySelectorAll(".productivity-metric")].map(item=>item.textContent)}));await page.screenshot({path:path.join(artifactRoot,"ai-preflight.png")});await page.locator("[data-ai-start]").click();const approval=await reviewPromise;
    const safeMessagePreflight=await page.evaluate(()=>window.desktopAPI.aiSafety.messagePreflight({text:"привет",modelId:"smoke",reasoningEffort:"low"}));
    const safeMessageReview=await page.evaluate(report=>window.ProductivitySuite.reviewMessagePreflight(report),safeMessagePreflight);
    const safeMessageOverlayCount=await page.locator(".productivity-overlay").count();
    await page.evaluate(report=>window.desktopAPI.aiSafety.approve({approvalId:report.approvalId,confirmed:false}),safeMessagePreflight);
    const warningMessagePreflight=await page.evaluate(()=>window.desktopAPI.aiSafety.messagePreflight({text:"password='very-secret'",modelId:"smoke",reasoningEffort:"low"}));
    const warningReviewPromise=page.evaluate(report=>window.ProductivitySuite.reviewMessagePreflight(report),warningMessagePreflight);
    await page.waitForSelector("[data-ai-confirm]");
    const warningMessageUi=await page.evaluate(()=>({title:document.querySelector("#productivityDialogTitle")?.textContent,primary:document.querySelector("[data-ai-start]")?.textContent,description:document.querySelector(".productivity-dialog-subtitle")?.textContent||document.querySelector("[aria-describedby]")?.textContent||""}));
    await page.locator("[data-ai-confirm]").check();await page.locator("[data-ai-start]").click();const warningMessageReview=await warningReviewPromise;
    await page.evaluate(report=>window.desktopAPI.aiSafety.approve({approvalId:report.approvalId,confirmed:true}),warningMessagePreflight);
    const taskPreflight=await page.evaluate(()=>window.desktopAPI.aiSafety.preflight({scope:{kind:"project",path:""},mode:"managed-task",modelId:"smoke",reasoningEffort:"low"}));
    const taskReviewPromise=page.evaluate(report=>window.ProductivitySuite.reviewManagedTaskPreflight(report),taskPreflight);
    await page.waitForSelector("[data-ai-start]");
    const taskPreflightUi=await page.evaluate(()=>({title:document.querySelector("#productivityDialogTitle")?.textContent,primary:document.querySelector("[data-ai-start]")?.textContent}));
    await page.locator("[data-ai-start]").click();const taskApproval=await taskReviewPromise;
    await page.evaluate(()=>window.ProductivitySuite.showHistory());await page.waitForSelector("#productivityDialogTitle");const historyTitle=await page.locator("#productivityDialogTitle").textContent();await page.keyboard.press("Escape");
    await page.evaluate(()=>window.ProductivitySuite.showAiSafetySettings());await page.waitForSelector("[data-ai-operation]");const aiSettings=await page.evaluate(()=>({operation:Number(document.querySelector("[data-ai-operation]").value),daily:Number(document.querySelector("[data-ai-daily]").value),project:Number(document.querySelector("[data-ai-project]").value),block:document.querySelector("[data-ai-block]").checked}));await page.keyboard.press("Escape");
    const keyboard=await page.evaluate(()=>{const nodes=[...document.querySelectorAll(".node[data-id]")];nodes[0]?.focus();return {focusable:nodes.every(node=>node.tabIndex===0),start:document.activeElement?.dataset.id||null};});await page.keyboard.press("ArrowRight");keyboard.after=await page.evaluate(()=>document.activeElement?.dataset.id||null);
    if(recoveryAfterRenderBurst.history.length!==recoveryBeforeRenderBurst.history.length)throw new Error(`Render-only burst created redundant recovery writes: ${recoveryBeforeRenderBurst.history.length} -> ${recoveryAfterRenderBurst.history.length}`);
    if(!recovery.recoverable)throw new Error("Idle autosave did not create a recoverable draft.");if(commandCount<8)throw new Error(`Command palette is incomplete: ${commandCount}`);if(gitState.changes<1||!/sample\.js/.test(gitState.diff))throw new Error(`Git workspace is incomplete: ${JSON.stringify(gitState)}`);if(!approval||preflight.included.length!==1||preflightUi.title!=="Перед запуском расшифровки")throw new Error(`AI preflight was not approved correctly: ${JSON.stringify({approval,preflight,preflightUi})}`);if(!safeMessageReview?.automatic||safeMessageOverlayCount!==0)throw new Error(`Safe chat message opened an unnecessary dialog: ${JSON.stringify({safeMessageReview,safeMessageOverlayCount})}`);if(warningMessageUi.title!=="Перед отправкой в Codex"||warningMessageUi.primary!=="Отправить"||!warningMessageReview?.confirmed)throw new Error(`Warning chat review is invalid: ${JSON.stringify({warningMessageUi,warningMessageReview})}`);if(taskPreflightUi.title!=="Перед запуском задачи"||taskPreflightUi.primary!=="Запустить задачу"||!taskApproval)throw new Error(`Managed task review is invalid: ${JSON.stringify({taskPreflightUi,taskApproval})}`);if(!/История/.test(historyTitle))throw new Error(`History dialog did not open: ${historyTitle}`);if(!aiSettings.block||aiSettings.operation<1000)throw new Error(`AI limits UI is invalid: ${JSON.stringify(aiSettings)}`);if(!keyboard.focusable||keyboard.start===keyboard.after)throw new Error(`Keyboard navigation is invalid: ${JSON.stringify(keyboard)}`);if(errors.length)throw new Error(errors.join("\n"));
    const report={ok:true,artifactRoot,recovery,commandCount,gitState:{changes:gitState.changes,diffHasSample:/sample\.js/.test(gitState.diff)},preflight:{included:preflight.included.length,excluded:preflight.excluded.length,blocked:preflight.blocked,ui:preflightUi},approval,messagePreflight:{safe:{automatic:safeMessageReview.automatic,overlayCount:safeMessageOverlayCount},warning:{ui:warningMessageUi,confirmed:warningMessageReview.confirmed}},taskPreflight:{ui:taskPreflightUi,approval:taskApproval},historyTitle,aiSettings,keyboard};await fs.writeFile(path.join(artifactRoot,"report.json"),JSON.stringify(report,null,2),"utf8");process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{await application.close();}
}
main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
