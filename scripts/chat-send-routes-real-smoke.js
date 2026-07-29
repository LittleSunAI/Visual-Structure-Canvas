"use strict";

const path=require("path");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

const stamp=()=>new Date().toISOString().replace(/[:.]/g,"-");

async function waitForAssistant(page,previousCount,timeoutMs=300000){
  const started=Date.now();
  while(Date.now()-started<timeoutMs){
    const snapshot=await page.evaluate(async()=>{
      const state=await window.desktopAPI.codex.getChatState();
      return {
        phase:state.phase,
        error:state.error,
        assistants:(state.messages||[]).filter(item=>item.role==="assistant"&&!item.streaming).map(item=>item.text||"")
      };
    });
    if(snapshot.phase==="error")throw new Error(snapshot.error?.technicalMessage||snapshot.error?.userMessage||"Codex chat failed.");
    if(snapshot.assistants.length>previousCount&&!["connecting","sending","generating"].includes(snapshot.phase))return snapshot;
    await page.waitForTimeout(500);
  }
  throw new Error("Timed out waiting for a real Codex response.");
}

async function main(){
  const root=path.resolve(__dirname,"..");
  const artifactRoot=path.join(root,"artifacts","chat-send-routes-real",stamp());
  const projectRoot=path.join(artifactRoot,"project");
  const userData=path.join(artifactRoot,"user-data");
  await fs.mkdir(projectRoot,{recursive:true});
  await fs.mkdir(userData,{recursive:true});
  await fs.writeFile(path.join(projectRoot,"project.json"),JSON.stringify({version:1,canvas:{width:1400,height:900,zoom:1,panX:0,panY:0},nodes:[{id:"context-card",title:"Контекст проверки",category:"Тест",type:"core",description:"Капсула для проверки отправки контекста.",x:180,y:160,details:[],attachments:[]}],layouts:[],connections:[]},null,2),"utf8");
  const notePath=path.join(projectRoot,"notes.txt");
  await fs.writeFile(notePath,"Проверочное вложение без секретов.\n","utf8");
  const route={modelId:process.env.VSC_TEST_CHEAP_MODEL||"gpt-5.4-mini",reasoningEffort:process.env.VSC_TEST_CHEAP_REASONING||"low"};
  const env={...process.env,VSC_UI_AUTOMATION:"1",VSC_TEST_USER_DATA:userData};
  delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath:require("electron"),args:[root],cwd:root,env});
  const page=await application.firstWindow();
  const rendererErrors=[];
  page.on("pageerror",error=>rendererErrors.push(error.stack||error.message));
  try{
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.codex?.sendChatMessage&&window.ProductivitySuite?.reviewMessagePreflight));
    await page.evaluate(async ({project,route})=>{
      await openProject(project);
      await window.desktopAPI.codex.loadModels();
      await window.desktopAPI.codex.updateSettings(route);
      const mode=await window.desktopAPI.codex.getManagedMode();
      if(mode.enabled)await window.desktopAPI.codex.setManagedMode({enabled:false});
    },{project:projectRoot,route});
    await page.waitForFunction(project=>activeProjectPath===project,projectRoot);

    const initial=await page.evaluate(async()=>{
      const state=await window.desktopAPI.codex.getChatState();
      return {assistants:(state.messages||[]).filter(item=>item.role==="assistant"&&!item.streaming).length,messages:(state.messages||[]).length};
    });
    await page.locator("#codexChatInput").fill("Ответь только словом: готово");
    await page.locator("#codexChatSend").click();
    await page.waitForTimeout(180);
    const plainImmediate=await page.evaluate(()=>({
      overlays:document.querySelectorAll(".productivity-overlay").length,
      wrongDialog:[...document.querySelectorAll("#productivityDialogTitle")].some(item=>/расшифровк/i.test(item.textContent||""))
    }));
    if(plainImmediate.overlays||plainImmediate.wrongDialog)throw new Error(`Plain chat opened a preflight dialog: ${JSON.stringify(plainImmediate)}`);
    const plain=await waitForAssistant(page,initial.assistants);

    await page.evaluate(async file=>{
      await window.desktopAPI.codex.addAttachments([file]);
      window.dispatchEvent(new CustomEvent("canvas-selection-changed",{detail:{selectedCapsuleIds:["context-card"],nodes:[{id:"context-card",title:"Контекст проверки",category:"Тест",type:"core",description:"Капсула для проверки отправки контекста.",attachments:[]}],connections:[]}}));
    },notePath);
    await page.waitForFunction(()=>document.querySelectorAll("#codexAttachmentStrip .codex-attachment-chip").length>0);
    await page.locator("#codexChatInput").fill("Подтверди получение вложения и контекста одним коротким предложением.");
    await page.locator("#codexChatSend").click();
    await page.waitForTimeout(180);
    const contextImmediate=await page.evaluate(()=>({overlays:document.querySelectorAll(".productivity-overlay").length}));
    if(contextImmediate.overlays)throw new Error(`Safe attachment/context send opened an unnecessary dialog: ${JSON.stringify(contextImmediate)}`);
    const withContext=await waitForAssistant(page,plain.assistants.length);

    const beforeWarning=await page.evaluate(async()=>{const state=await window.desktopAPI.codex.getChatState();return {messages:(state.messages||[]).length};});
    await page.locator("#codexChatInput").fill("password='very-secret'");
    await page.locator("#codexChatSend").click();
    await page.waitForSelector("#productivityDialogTitle");
    const warning=await page.evaluate(()=>({title:document.querySelector("#productivityDialogTitle")?.textContent,primary:document.querySelector("[data-ai-start]")?.textContent,confirm:Boolean(document.querySelector("[data-ai-confirm]"))}));
    if(warning.title!=="Перед отправкой в Codex"||warning.primary!=="Отправить"||!warning.confirm)throw new Error(`Chat warning dialog is wrong: ${JSON.stringify(warning)}`);
    await page.locator("[data-ai-cancel]").click();
    await page.waitForTimeout(120);
    const warningCanceled=await page.evaluate(async()=>{const state=await window.desktopAPI.codex.getChatState();return {messages:(state.messages||[]).length,input:document.querySelector("#codexChatInput")?.value,overlays:document.querySelectorAll(".productivity-overlay").length};});
    if(warningCanceled.messages!==beforeWarning.messages||warningCanceled.input!=="password='very-secret'"||warningCanceled.overlays)throw new Error(`Canceling a warning changed or sent the message: ${JSON.stringify({beforeWarning,warningCanceled})}`);

    await page.locator("#codexManagedMode").click();
    await page.waitForFunction(()=>document.querySelector("#codexManagedMode")?.getAttribute("aria-pressed")==="true");
    await page.locator("#codexManagedProfile").selectOption("work");
    await page.locator("#codexModelTemplate").selectOption("builtin-simple");
    await page.locator("#codexVerificationProfile").selectOption("none");
    await page.locator("#codexManualVerification").selectOption("off");
    await page.waitForFunction(async()=>{
      const mode=await window.desktopAPI.codex.getManagedMode();
      return mode.enabled&&mode.executionLevel==="work"&&mode.modelTemplateId==="builtin-simple"&&mode.verification==="none"&&!mode.manualVerification;
    });
    await page.locator("#codexChatInput").fill("Создай только файл managed-proof.txt в корне тестового проекта и запиши в него одну строку: умная память работает. Другие файлы не изменяй.");
    await page.locator("#codexChatSend").click();
    await page.waitForSelector("#productivityDialogTitle");
    const managed=await page.evaluate(()=>({title:document.querySelector("#productivityDialogTitle")?.textContent,primary:document.querySelector("[data-ai-start]")?.textContent}));
    if(managed.title!=="Перед запуском задачи"||managed.primary!=="Запустить задачу")throw new Error(`Managed task dialog is wrong: ${JSON.stringify(managed)}`);
    await page.locator("[data-ai-start]").click();
    const managedTask=await page.evaluate(async()=>{
      const started=Date.now();
      while(Date.now()-started<420000){
        const overview=await window.desktopAPI.tasks.overview();
        const task=(overview.tasks||[]).find(item=>item.action==="codex"&&item.payload?.origin==="codex-chat-managed-mode")||(overview.tasks||[]).find(item=>item.action==="codex");
        if(task&&["waiting","completed","blocked","failed","paused","stopped"].includes(task.status))return {summary:task,detail:await window.desktopAPI.tasks.detail(task.id)};
        await new Promise(resolve=>setTimeout(resolve,700));
      }
      throw new Error("Timed out waiting for the managed task analysis.");
    });
    if(managedTask.summary.status!=="waiting")throw new Error(`Managed task did not wait for execution approval: ${JSON.stringify(managedTask.summary)}`);
    const managedExecution=await page.evaluate(async taskId=>{
      const result=await window.desktopAPI.tasks.approveExecution(taskId);
      return {summary:result,detail:await window.desktopAPI.tasks.detail(taskId)};
    },managedTask.summary.id);
    if(managedExecution.summary.status!=="completed")throw new Error(`Managed task execution did not complete: ${JSON.stringify(managedExecution.summary)}`);
    const managedProofPath=path.join(projectRoot,"managed-proof.txt");
    const managedProof=await fs.readFile(managedProofPath,"utf8").catch(()=>null);
    if(!managedProof||!/умная память работает/i.test(managedProof))throw new Error(`Managed task did not create the expected proof file: ${JSON.stringify({managedProofPath,managedProof})}`);

    const taskCenter=await page.evaluate(async()=>{
      const overview=await window.desktopAPI.tasks.overview();
      return (overview.tasks||[]).filter(item=>item.operationType==="codex-chat").map(item=>({id:item.id,status:item.status,modelId:item.modelId,reasoningEffort:item.reasoningEffort}));
    });
    if(taskCenter.filter(item=>item.status==="completed").length<2)throw new Error(`Real chat sends were not recorded in Task Center: ${JSON.stringify(taskCenter)}`);
    if(rendererErrors.length)throw new Error(`Renderer errors:\n${rendererErrors.join("\n\n")}`);
    const screenshot=path.join(artifactRoot,"chat-send-routes.png");
    await page.screenshot({path:screenshot,fullPage:false});
    const report={ok:true,projectRoot,plain:{answer:plain.assistants.at(-1),immediate:plainImmediate},withContext:{answer:withContext.assistants.at(-1),immediate:contextImmediate},warning:{dialog:warning,canceled:warningCanceled.messages===beforeWarning.messages},managed:{dialog:managed,analysis:{id:managedTask.summary.id,status:managedTask.summary.status,stages:managedTask.detail.stages?.map(item=>({id:item.id,status:item.status,modelId:item.modelId,reasoningEffort:item.reasoningEffort}))},execution:{status:managedExecution.summary.status,checks:managedExecution.detail.checks,result:managedExecution.detail.result},proof:managedProof.trim()},taskCenter,screenshot,rendererErrors};
    await fs.writeFile(path.join(artifactRoot,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{
    await application.close();
  }
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
