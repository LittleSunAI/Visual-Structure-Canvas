const path=require("path");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

async function main(){
  const root=path.resolve(__dirname,"..");
  const projectRoot=path.resolve(process.argv[2]||path.join(root,"artifacts","task-center-real-workbench-20260729"));
  const output=path.join(root,"artifacts","screenshots","task-center-real-workbench");
  await fs.mkdir(output,{recursive:true});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const app=await electron.launch({executablePath:require("electron"),args:[root],cwd:root,env});
  const main=await app.firstWindow(),errors=[];app.on("window",page=>page.on("pageerror",error=>errors.push(error.stack||error.message)));
  try{
    await main.waitForFunction(()=>Boolean(window.desktopAPI?.tasks?.connectProject));
    const prepared=await main.evaluate(async project=>{
      await window.desktopAPI.tasks.connectProject(project);
      const overview=await window.desktopAPI.tasks.overview();
      const task=overview.tasks.find(item=>item.title==="participation-ai-only");
      if(!task)throw new Error("Real smart-memory task was not found.");
      const detail=await window.desktopAPI.tasks.detail(task.id);
      return {taskId:task.id,status:task.status,plan:detail.plan,stages:detail.stages,checks:detail.checks,workspace:detail.workspace};
    },projectRoot);
    const popup=app.waitForEvent("window");await main.evaluate(()=>window.desktopAPI.tasks.openCenter());const center=await popup;
    await center.waitForURL(/task-center\.html/);await center.setViewportSize({width:1440,height:900});await center.waitForSelector(".task-card");
    await center.locator(".task-card").filter({hasText:"participation-ai-only"}).click();
    await center.locator('[data-tab="plan"]').click();await center.waitForSelector(".plan-step");const visiblePlanSteps=await center.locator(".plan-step").count();await center.screenshot({path:path.join(output,"real-plan.png")});
    await center.locator('[data-tab="stages"]').click();await center.waitForSelector(".stage");await center.screenshot({path:path.join(output,"real-stages.png")});
    const ui=await center.evaluate(steps=>({tabs:document.querySelectorAll("#tabs [data-tab]").length,steps,stages:document.querySelectorAll(".stage").length}),visiblePlanSteps);
    if(prepared.status!=="waiting"||prepared.plan.schemaVersion!==2||prepared.plan.steps.length<2)throw new Error(`Real projection is incomplete: ${JSON.stringify(prepared)}`);
    if(prepared.stages.filter(item=>item.status==="completed"&&item.threadId).length!==4)throw new Error("Real stage thread evidence is incomplete.");
    if(ui.tabs!==8||ui.steps!==prepared.plan.steps.length||ui.stages!==prepared.stages.length)throw new Error(`Real UI does not match projection: ${JSON.stringify(ui)}`);
    if(errors.length)throw new Error(errors.join("\n\n"));
    const report={ok:true,projectRoot,prepared:{taskId:prepared.taskId,status:prepared.status,planRevision:prepared.plan.revision,planSteps:prepared.plan.steps.length,completedStages:prepared.stages.filter(item=>item.status==="completed").length,threadEvidence:prepared.stages.filter(item=>item.threadId).length,participation:prepared.checks.participation},ui,errors,screenshots:[path.join(output,"real-plan.png"),path.join(output,"real-stages.png")]};
    await fs.writeFile(path.join(output,"report.json"),JSON.stringify(report,null,2),"utf8");process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{await app.close();}
}
main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
