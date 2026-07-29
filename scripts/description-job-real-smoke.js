const path=require("path");
const fs=require("fs/promises");
const { _electron:electron }=require("playwright-core");

function stamp(){return new Date().toISOString().replace(/[:.]/g,"-");}
async function waitForTerminal(page,key,timeoutMs=600000){
  const started=Date.now();
  while(Date.now()-started<timeoutMs){
    const state=await page.evaluate(async()=>window.desktopAPI.codeMap.descriptionJobStatus());
    const stored=state.jobs?.[key];
    if(!state.active&&stored&&["completed","paused","stopped","failed"].includes(stored.status))return {state,stored};
    await page.waitForTimeout(900);
  }
  throw new Error("Timed out waiting for the description job.");
}
async function startApprovedDescriptionJob(page,options){
  return page.evaluate(async input=>{
    const preflight=await window.desktopAPI.aiSafety.preflight(input);
    return window.desktopAPI.codeMap.startDescriptionJob({...input,approvalId:preflight.approvalId,confirmed:true});
  },options);
}

async function main(){
  const applicationRoot=path.resolve(__dirname,"..");
  const cheapRoute={modelId:process.env.VSC_TEST_CHEAP_MODEL||"gpt-5.4-mini",reasoningEffort:process.env.VSC_TEST_CHEAP_REASONING||"low"};
  const expensiveRoute={modelId:process.env.VSC_TEST_EXPENSIVE_MODEL||"gpt-5.6-sol",reasoningEffort:process.env.VSC_TEST_EXPENSIVE_REASONING||"low"};
  const projectRoot=path.join(applicationRoot,"artifacts","description-job-real-smoke",`project-${stamp()}`);
  await fs.mkdir(path.join(projectRoot,"src"),{recursive:true});
  await fs.writeFile(path.join(projectRoot,"src","calculator.mjs"),"export function add(left,right){ return left+right; }\nexport function divide(left,right){ if(right===0) throw new Error('zero'); return left/right; }\n","utf8");
  await fs.writeFile(path.join(projectRoot,"README.md"),"# Calculator\nA small smoke-test module.\n","utf8");
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath:require("electron"),args:[applicationRoot],cwd:applicationRoot,env});
  const page=await application.firstWindow();
  const errors=[];page.on("pageerror",error=>errors.push(error.stack||error.message));
  try{
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.codeMap?.startDescriptionJob));
    await page.evaluate(async root=>{
      const connected=await window.desktopAPI.tasks.connectProject(root);
      activeProjectPath=connected.projectRoot;setWorkspaceView("code");await refreshCodeMapStatus();
      if(!codeMapDocument?.symbols?.length)await scanCodeMap();
    },projectRoot);
    const key="project:file:src/calculator.mjs";
    const paused=await page.evaluate(async route=>{
      const input={scope:{kind:"file",path:"src/calculator.mjs"},...route},preflight=await window.desktopAPI.aiSafety.preflight(input);
      const started=await window.desktopAPI.codeMap.startDescriptionJob({...input,approvalId:preflight.approvalId,confirmed:true});
      const pause=await window.desktopAPI.codeMap.pauseDescriptionJob();
      return {started,pause};
    },cheapRoute);
    const pausedTerminal=await waitForTerminal(page,key,90000);
    if(pausedTerminal.stored.status!=="paused")throw new Error(`Pause did not persist: ${JSON.stringify({paused,stored:pausedTerminal.stored})}`);
    const stopped=await page.evaluate(async route=>{
      const input={scope:{kind:"file",path:"src/calculator.mjs"},...route},preflight=await window.desktopAPI.aiSafety.preflight(input);
      const started=await window.desktopAPI.codeMap.startDescriptionJob({...input,approvalId:preflight.approvalId,confirmed:true});
      const stop=await window.desktopAPI.codeMap.stopDescriptionJob();
      return {started,stop};
    },cheapRoute);
    const stoppedTerminal=await waitForTerminal(page,key,90000);
    if(stoppedTerminal.stored.status!=="stopped")throw new Error(`Stop did not persist: ${JSON.stringify({stopped,stored:stoppedTerminal.stored})}`);
    const started=await startApprovedDescriptionJob(page,{scope:{kind:"file",path:"src/calculator.mjs"},...cheapRoute});
    if(!started.started)throw new Error(`Real decode did not start: ${JSON.stringify(started)}`);
    const completed=await waitForTerminal(page,key,600000);
    if(completed.stored.status!=="completed")throw new Error(`Real decode did not complete: ${JSON.stringify(completed.stored)}`);
    const folderTask=await page.evaluate(async()=>{
      const overview=await window.desktopAPI.tasks.overview(),task=overview.tasks.find(item=>item.action==="llm"&&item.operationType==="code-map-description"&&item.status==="completed");
      return task?{summary:task,detail:await window.desktopAPI.tasks.detail(task.id)}:null;
    });
    if(!folderTask||folderTask.detail.stages?.length!==1||folderTask.detail.stages[0].id!=="execution"||folderTask.summary.modelId!==cheapRoute.modelId)throw new Error(`Folder decode was not recorded as one Task Center activity: ${JSON.stringify(folderTask)}`);
    const result=await page.evaluate(async()=>{
      await refreshCodeMapProjectTree();await refreshCodeMapDescriptions();
      codeMapProjection="folders";codeMapProjectionControl.value="folders";setCodeMapFolderRoot("src");
      const descriptions=await window.desktopAPI.codeMap.loadDescriptions();
      const card=[...document.querySelectorAll(".code-map-folder-node")].find(item=>item.dataset.codeNodeId==="folder-file:src/calculator.mjs");
      return {entry:descriptions.files?.["src/calculator.mjs"],card:{title:card?.querySelector(".node-title")?.textContent,status:card?.querySelector(".code-map-description-status")?.textContent,description:card?.querySelector(".code-map-folder-description")?.textContent}};
    });
    if(!result.entry?.description||!result.entry?.fingerprint||result.card.status!=="актуально")throw new Error(`Real decode did not save a current card: ${JSON.stringify(result)}`);
    if(completed.stored.modelId!==cheapRoute.modelId||completed.stored.reasoningEffort!==cheapRoute.reasoningEffort)throw new Error(`Cheap model route was not preserved: ${JSON.stringify(completed.stored)}`);
    const cachedStarted=await startApprovedDescriptionJob(page,{scope:{kind:"file",path:"src/calculator.mjs"},...cheapRoute});
    if(!cachedStarted.started)throw new Error(`Cached decode did not start: ${JSON.stringify(cachedStarted)}`);
    const cached=await waitForTerminal(page,key,90000);
    if(cached.stored.status!=="completed"||cached.stored.metrics?.processed!==0||cached.stored.metrics?.skipped!==1)throw new Error(`Unchanged file was not skipped: ${JSON.stringify(cached.stored)}`);
    await page.evaluate(async()=>{
      const source=await window.desktopAPI.codeMap.readSourceFile("src/calculator.mjs");
      await window.desktopAPI.codeMap.saveSourceFile({relativePath:"src/calculator.mjs",content:`${source.content}\n// changed after the saved description\n`,expectedHash:source.hash});
      await refreshCodeMapProjectTree();
    });
    const changedDisabledStarted=await startApprovedDescriptionJob(page,{scope:{kind:"file",path:"src/calculator.mjs"},includeChanged:false,...cheapRoute});
    if(!changedDisabledStarted.started)throw new Error(`Changed-disabled decode did not start: ${JSON.stringify(changedDisabledStarted)}`);
    const changedDisabled=await waitForTerminal(page,key,90000);
    if(changedDisabled.stored.status!=="completed"||changedDisabled.stored.includeChanged!==false||changedDisabled.stored.metrics?.processed!==0||changedDisabled.stored.metrics?.skipped!==1||changedDisabled.stored.metrics?.skippedChanged!==1)throw new Error(`Changed file was not skipped when updates were disabled: ${JSON.stringify(changedDisabled.stored)}`);
    const codeKey="code:file:src/calculator.mjs";
    const codeStarted=await startApprovedDescriptionJob(page,{mode:"code",scope:{kind:"file",path:"src/calculator.mjs"},...expensiveRoute});
    if(!codeStarted.started)throw new Error(`Real code insight decode did not start: ${JSON.stringify(codeStarted)}`);
    const codeCompleted=await waitForTerminal(page,codeKey,600000);
    if(codeCompleted.stored.status!=="completed"||codeCompleted.stored.mode!=="code"||codeCompleted.stored.metrics?.processed!==1)throw new Error(`Real code insight decode did not complete: ${JSON.stringify(codeCompleted.stored)}`);
    if(codeCompleted.stored.modelId!==expensiveRoute.modelId||codeCompleted.stored.reasoningEffort!==expensiveRoute.reasoningEffort)throw new Error(`Expensive model route was not preserved: ${JSON.stringify(codeCompleted.stored)}`);
    const codeTask=await page.evaluate(async()=>{
      const overview=await window.desktopAPI.tasks.overview(),task=overview.tasks.find(item=>item.action==="llm"&&item.operationType==="code-map-code-description"&&item.status==="completed");
      return task?{summary:task,detail:await window.desktopAPI.tasks.detail(task.id)}:null;
    });
    if(!codeTask||codeTask.detail.stages?.length!==1||codeTask.summary.modelId!==expensiveRoute.modelId)throw new Error(`Code decode was not recorded as one Task Center activity: ${JSON.stringify(codeTask)}`);
    const codeResult=await page.evaluate(async()=>{
      await refreshCodeMapDescriptions();const descriptions=await window.desktopAPI.codeMap.loadDescriptions(),symbols=Object.values(descriptions.code?.symbols||{}).filter(item=>item.filePath==="src/calculator.mjs"),target=codeMapDocument.symbols.find(item=>item.filePath==="src/calculator.mjs"&&item.name==="add");
      codeMapProjection="structure";codeMapProjectionControl.value="structure";codeMapCodeView="structure";codeMapCodeViewControl.value="structure";codeMapSignificanceFilter="all";codeMapSignificanceControl.value="all";syncCodeMapProjectionControls();focusCodeMapTarget(target.id,{camera:false,renderTree:false});await new Promise(resolve=>requestAnimationFrame(resolve));
      const card=document.querySelector(`.code-map-node[data-logical-node-id="${CSS.escape(target.id)}"]`);
      return {folderDescription:descriptions.files?.["src/calculator.mjs"]?.description,file:descriptions.code?.files?.["src/calculator.mjs"],symbols,card:{title:card?.querySelector(".node-title")?.textContent,purpose:card?.querySelector(".code-map-semantic-purpose")?.textContent,role:card?.dataset.codePurposeRole,classes:card?.className}};
    });
    const allowedRoles=new Set(["ui","business","data","network","model","configuration","test","infrastructure","utility","unknown"]);
    if(codeResult.folderDescription!==result.entry.description||!codeResult.file?.description||!allowedRoles.has(codeResult.file.roleType)||codeResult.symbols.length<2||codeResult.symbols.some(item=>!allowedRoles.has(item.roleType)||!item.description)||!codeResult.card.purpose||!codeResult.card.role||!codeResult.card.classes?.includes(`purpose-${codeResult.card.role}`))throw new Error(`Code insight did not stay separate or decorate cards: ${JSON.stringify(codeResult)}`);
    const codeCachedStarted=await startApprovedDescriptionJob(page,{mode:"code",scope:{kind:"file",path:"src/calculator.mjs"},...expensiveRoute});
    if(!codeCachedStarted.started)throw new Error(`Cached code insight decode did not start: ${JSON.stringify(codeCachedStarted)}`);
    const codeCached=await waitForTerminal(page,codeKey,90000);
    if(codeCached.stored.status!=="completed"||codeCached.stored.metrics?.processed!==0||codeCached.stored.metrics?.skipped!==1)throw new Error(`Unchanged code insight was not skipped: ${JSON.stringify(codeCached.stored)}`);
    const chatTask=await page.evaluate(async route=>{
      await window.desktopAPI.codex.loadModels();
      await window.desktopAPI.codex.updateSettings(route);
      const state=await window.desktopAPI.codex.sendChatMessage({text:"Ответь только словом: готово"});
      if(state.phase==="error")throw new Error(state.error?.technicalMessage||state.error?.userMessage||"Direct chat failed");
      const overview=await window.desktopAPI.tasks.overview(),task=overview.tasks.find(item=>item.action==="llm"&&item.operationType==="codex-chat"&&item.status==="completed");
      return task?{summary:task,detail:await window.desktopAPI.tasks.detail(task.id)}:null;
    },cheapRoute);
    if(!chatTask||chatTask.detail.stages?.length!==1||chatTask.summary.modelId!==cheapRoute.modelId)throw new Error(`Direct Codex chat was not recorded in Task Center: ${JSON.stringify(chatTask)}`);
    const screenshot=path.join(projectRoot,"real-description-complete.png");await page.screenshot({path:screenshot,fullPage:false});
    if(errors.length)throw new Error(`Renderer errors:\n${errors.join("\n")}`);
    const report={ok:true,projectRoot,routes:{cheap:cheapRoute,expensive:expensiveRoute},paused:pausedTerminal.stored,stopped:stoppedTerminal.stored,completed:completed.stored,cached:cached.stored,changedDisabled:changedDisabled.stored,result,codeCompleted:codeCompleted.stored,codeCached:codeCached.stored,codeResult,taskCenter:{folder:folderTask.summary,code:codeTask.summary,chat:chatTask.summary},screenshot};
    await fs.writeFile(path.join(projectRoot,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{await application.close();}
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
