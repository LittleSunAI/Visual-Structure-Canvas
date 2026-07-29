"use strict";

const path=require("path");
const os=require("os");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

async function main(){
  const applicationRoot=path.resolve(__dirname,"..");
  const stableMode=process.argv.includes("--stable");
  const manifest=stableMode?JSON.parse(await fs.readFile(path.join(applicationRoot,"releases","stable-release.json"),"utf8")):null;
  const executablePath=stableMode?path.join(applicationRoot,...manifest.executable.split("/")):require("electron");
  const projectRoot=await fs.mkdtemp(path.join(os.tmpdir(),"vsc-task-settings-"));
  const artifactRoot=path.join(applicationRoot,"artifacts","task-settings-smoke",new Date().toISOString().replace(/[:.]/g,"-"));
  const userData=path.join(artifactRoot,"user-data");
  await fs.mkdir(artifactRoot,{recursive:true});
  const environment={...process.env,VSC_UI_AUTOMATION:"1"};delete environment.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath,args:stableMode?[`--user-data-dir=${userData}`]:[applicationRoot,`--user-data-dir=${userData}`],cwd:stableMode?path.dirname(executablePath):applicationRoot,env:environment});
  const page=await application.firstWindow(),rendererErrors=[];
  page.on("pageerror",error=>rendererErrors.push(`main: ${error.stack||error.message}`));
  try{
    await page.setViewportSize({width:1440,height:900});
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.tasks?.openCenter));
    if(stableMode){
      await page.evaluate(root=>window.desktopAPI.tasks.connectProject(root),projectRoot);
      await page.waitForFunction(async root=>(await window.desktopAPI.codex.getManagedMode())?.projectRoot===root,projectRoot,{timeout:60000});
    }else{
      await page.evaluate(async root=>openProject(root),projectRoot);
      await page.waitForFunction(root=>activeProjectPath===root,projectRoot,{timeout:60000});
    }
    await page.waitForFunction(()=>!document.getElementById("codexManagedMode")?.disabled,{timeout:60000});
    await page.locator("#codexManagedMode").click();
    await page.waitForSelector("#codexManagedOptions:not([hidden])");
    await page.waitForFunction(()=>[...document.querySelectorAll("#codexModelTemplate option")].some(item=>item.value==="custom:own"));
    const builtinGear=await page.evaluate(()=>({
      selected:codexModelTemplate.value,
      disabled:codexModelTemplateSettings.disabled,
      ownLabel:[...codexModelTemplate.options].find(item=>item.value==="custom:own")?.textContent||""
    }));
    if(!builtinGear.selected.startsWith("builtin-")||!builtinGear.disabled||builtinGear.ownLabel!=="Модели: своя")throw new Error(`Builtin template gear state is invalid: ${JSON.stringify(builtinGear)}`);
    await page.screenshot({path:path.join(artifactRoot,"00-builtin-gear-locked.png")});
    await page.locator("#codexModelTemplate").selectOption("custom:own");
    await page.waitForFunction(()=>document.getElementById("codexModelTemplate")?.value==="custom:own"&&!document.getElementById("codexModelTemplateSettings")?.disabled,{timeout:30000});
    const ownGear=await page.evaluate(async()=>({
      selected:codexModelTemplate.value,
      disabled:codexModelTemplateSettings.disabled,
      mode:await window.desktopAPI.codex.getManagedMode(),
      templates:await window.desktopAPI.tasks.modelTemplates()
    }));
    if(ownGear.selected!=="custom:own"||ownGear.disabled||ownGear.mode.modelTemplateId!=="custom:own"||!ownGear.templates.custom.some(item=>item.id==="custom:own"))throw new Error(`Own template was not created and selected: ${JSON.stringify(ownGear)}`);
    await page.screenshot({path:path.join(artifactRoot,"01-own-gear-enabled.png")});

    const centerPromise=application.waitForEvent("window");
    await page.locator("#codexModelTemplateSettings").click();
    const center=await centerPromise;
    center.on("pageerror",error=>rendererErrors.push(`task-center: ${error.stack||error.message}`));
    await center.setViewportSize({width:1180,height:780});
    await center.waitForSelector("#taskSettingsDialog[open]");
    await center.waitForFunction(()=>document.querySelector('[data-settings-tab="tasks"]')?.getAttribute("aria-selected")==="true"&&document.getElementById("settingsAnalysisModel")?.options.length>0,{timeout:60000});
    const opened=await center.evaluate(()=>(
      {thirdTabSelected:document.querySelector('[data-settings-tab="tasks"]').getAttribute("aria-selected"),rows:document.querySelectorAll(".task-model-row").length,dialogOpen:taskSettingsDialog.open}
    ));
    if(opened.thirdTabSelected!=="true"||opened.rows!==7||!opened.dialogOpen)throw new Error(`Settings did not open on the third tab: ${JSON.stringify(opened)}`);

    const selections={Intake:["gpt-5.6-luna","low"],Context:["gpt-5.6-terra","medium"],Analysis:["gpt-5.6-sol","high"],Plan:["gpt-5.6-terra","xhigh"],Execution:["gpt-5.6-luna","medium"],Verification:["gpt-5.6-sol","high"],Finalize:["gpt-5.6-terra","high"]};
    for(const [stage,[model,reasoning]] of Object.entries(selections)){
      await center.locator(`#settings${stage}Model`).selectOption(model);
      await center.locator(`#settings${stage}Reasoning`).selectOption(reasoning);
    }
    await center.screenshot({path:path.join(artifactRoot,"00-task-models.png")});
    await center.locator('[data-settings-tab="general"]').click();
    await center.locator("#settingsManualVerification").selectOption("on");
    await center.locator("#saveTaskSettings").click();
    await center.waitForFunction(()=>document.getElementById("taskSettingsStatus")?.textContent==="Настройки сохранены",{timeout:30000});
    await center.screenshot({path:path.join(artifactRoot,"01-settings-on.png")});

    const enabled=await center.evaluate(async()=>{
      const mode=await window.desktopAPI.codex.getManagedMode();
      const task=await window.desktopAPI.tasks.create({title:"Manual verification ON",description:"Verify settings routing.",status:"draft",executionLevel:mode.executionLevel,modelTemplateId:mode.modelTemplateId,verification:mode.verification,payload:{origin:"task-settings-smoke",manualVerification:mode.manualVerification}});
      return {mode,task};
    });
    if(!enabled.mode.manualVerification)throw new Error("Manual verification ON was not stored in managed mode.");
    if(!enabled.mode.modelTemplateId.startsWith("custom:"))throw new Error(`Edited builtin template did not become a project template: ${enabled.mode.modelTemplateId}`);
    await page.waitForFunction(templateId=>document.getElementById("codexModelTemplate")?.value===templateId&&document.getElementById("codexManualVerification")?.value==="on",enabled.mode.modelTemplateId,{timeout:30000});
    const roles=enabled.task.routeSnapshot?.roles||{};
    const expected={task_intake:["gpt-5.6-luna","low"],context_analysis:["gpt-5.6-terra","medium"],requirements_analysis:["gpt-5.6-sol","high"],change_planning:["gpt-5.6-terra","xhigh"],standard_implementation:["gpt-5.6-luna","medium"],technical_review:["gpt-5.6-sol","high"],final_verification:["gpt-5.6-terra","high"]};
    for(const [roleId,[modelId,reasoningEffort]] of Object.entries(expected))if(roles[roleId]?.modelId!==modelId||roles[roleId]?.reasoningEffort!==reasoningEffort)throw new Error(`${roleId} route mismatch: ${JSON.stringify(roles[roleId])}`);

    await center.locator("#settingsManualVerification").selectOption("off");
    await center.locator("#saveTaskSettings").click();
    await center.waitForFunction(()=>document.getElementById("taskSettingsStatus")?.textContent==="Настройки сохранены",{timeout:30000});
    const disabled=await center.evaluate(async()=>{
      const mode=await window.desktopAPI.codex.getManagedMode();
      const task=await window.desktopAPI.tasks.create({title:"Manual verification OFF",description:"Verify automatic-only routing.",status:"draft",executionLevel:mode.executionLevel,modelTemplateId:mode.modelTemplateId,verification:mode.verification,payload:{origin:"task-settings-smoke",manualVerification:mode.manualVerification}});
      return {mode,task};
    });
    if(disabled.mode.manualVerification)throw new Error("Manual verification OFF was not stored in managed mode.");

    await center.evaluate(()=>taskSettingsDialog.close());
    await center.waitForSelector(`.task-card[data-id="${disabled.task.id}"]`,{timeout:30000});
    await center.locator(`.task-card[data-id="${disabled.task.id}"]`).click();
    await center.locator('button[data-tab="models"]').click();
    await center.waitForSelector('[data-action="new-template"]');
    await center.locator('[data-action="new-template"]').click();
    await center.waitForSelector('#templateDialog[open]');
    await center.waitForFunction(()=>[...document.querySelectorAll('#templateDialog select')].every(select=>select.options.length>0),{timeout:30000});
    const customDialog=await center.evaluate(()=>({modelSelects:document.querySelectorAll('#templateDialog select[id$="Model"]').length,reasoningSelects:document.querySelectorAll('#templateDialog select[id$="Reasoning"]').length,open:templateDialog.open}));
    if(!customDialog.open||customDialog.modelSelects!==7||customDialog.reasoningSelects!==7)throw new Error(`Custom template dialog mismatch: ${JSON.stringify(customDialog)}`);
    await center.screenshot({path:path.join(artifactRoot,"02-custom-template.png")});
    await center.evaluate(()=>templateDialog.close());
    await page.locator("#codexModelTemplate").selectOption("builtin-ordinary");
    await page.waitForFunction(()=>document.getElementById("codexModelTemplate")?.value==="builtin-ordinary"&&document.getElementById("codexModelTemplateSettings")?.disabled,{timeout:30000});
    const builtinRestored=await page.evaluate(async()=>({
      selected:codexModelTemplate.value,
      disabled:codexModelTemplateSettings.disabled,
      mode:await window.desktopAPI.codex.getManagedMode()
    }));
    if(builtinRestored.selected!=="builtin-ordinary"||!builtinRestored.disabled||builtinRestored.mode.modelTemplateId!=="builtin-ordinary")throw new Error(`Builtin template did not relock the gear: ${JSON.stringify(builtinRestored)}`);
    await page.locator("#codexModelTemplate").selectOption("custom:own");
    await page.waitForFunction(()=>document.getElementById("codexModelTemplate")?.value==="custom:own"&&!document.getElementById("codexModelTemplateSettings")?.disabled,{timeout:30000});
    const ownRestored=await page.evaluate(async()=>{
      const catalog=await window.desktopAPI.tasks.modelTemplates();
      return {mode:await window.desktopAPI.codex.getManagedMode(),count:catalog.custom.filter(item=>item.id==="custom:own").length};
    });
    if(ownRestored.mode.modelTemplateId!=="custom:own"||ownRestored.count!==1)throw new Error(`Own template was duplicated or not restored: ${JSON.stringify(ownRestored)}`);

    const workspaceRoot=path.join(projectRoot,"Система памяти и управления",".visual-structure-canvas","task-workspaces");
    const enabledAgents=await fs.readFile(path.join(workspaceRoot,enabled.task.id,"AGENTS.md"),"utf8");
    const disabledAgents=await fs.readFile(path.join(workspaceRoot,disabled.task.id,"AGENTS.md"),"utf8");
    const enabledContext=JSON.parse(await fs.readFile(path.join(workspaceRoot,enabled.task.id,"task-context.json"),"utf8"));
    const disabledContext=JSON.parse(await fs.readFile(path.join(workspaceRoot,disabled.task.id,"task-context.json"),"utf8"));
    if(!/Verification participation is USER \+ AI \(user_and_ai\)/.test(enabledAgents)||enabledContext.manualVerification!==true||enabledContext.verificationParticipation!=="user_and_ai")throw new Error("Enabled task did not receive the user-and-AI policy.");
    if(!/Verification participation is AI ONLY \(ai_only\)/.test(disabledAgents)||disabledContext.manualVerification!==false||disabledContext.verificationParticipation!=="ai_only")throw new Error("Disabled task did not receive the AI-only policy.");
    if(!/without asking the user/.test(disabledAgents))throw new Error("Automatic-only task does not explicitly prohibit user requests.");
    if(rendererErrors.length)throw new Error(`Renderer errors:\n${rendererErrors.join("\n\n")}`);
    const report={ok:true,target:stableMode?"stable":"source",releaseId:manifest?.releaseId||null,projectWasTemporary:true,opened,customDialog,templateId:enabled.mode.modelTemplateId,builtinGear,ownGear:{selected:ownGear.selected,disabled:ownGear.disabled,modelTemplateId:ownGear.mode.modelTemplateId},builtinRestored,ownRestored,routes:Object.fromEntries(Object.keys(expected).map(roleId=>[roleId,roles[roleId]])),manualVerification:{enabled:enabledContext.manualVerification,disabled:disabledContext.manualVerification,disabledProhibitsUserRequests:true},artifactRoot};
    await fs.writeFile(path.join(artifactRoot,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{
    await application.close();
    await fs.rm(projectRoot,{recursive:true,force:true});
  }
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
