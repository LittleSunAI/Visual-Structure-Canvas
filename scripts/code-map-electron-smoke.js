"use strict";

const port=Number(process.argv[2]||9333);
const projectRoot=process.argv[3];
const scanAfterPrepare=process.argv.includes("--scan");
const walkCapsules=process.argv.includes("--walk-capsules");
if(!projectRoot)throw new Error("Usage: node scripts/code-map-electron-smoke.js <port> <absolute-project-path> [--scan]");

async function evaluate(socketUrl,expression){
  return new Promise((resolve,reject)=>{
    const socket=new WebSocket(socketUrl);
    const timer=setTimeout(()=>{socket.close();reject(new Error("DevTools evaluation timeout."));},60000);
    socket.addEventListener("open",()=>socket.send(JSON.stringify({id:1,method:"Runtime.evaluate",params:{expression,awaitPromise:true,returnByValue:true}})));
    socket.addEventListener("message",event=>{
      const response=JSON.parse(event.data);
      if(response.id!==1)return;
      clearTimeout(timer);socket.close();
      if(response.result.exceptionDetails)return reject(new Error(response.result.exceptionDetails.text||"Renderer evaluation failed."));
      resolve(response.result.result.value);
    });
    socket.addEventListener("error",()=>{clearTimeout(timer);reject(new Error("DevTools socket connection failed."));});
  });
}

(async()=>{
  const targets=await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page=targets.find(item=>item.type==="page"&&item.webSocketDebuggerUrl);
  if(!page)throw new Error("Electron page is not available through DevTools.");
  const expression=`(async()=>{
    const connected=await window.desktopAPI.tasks.connectProject(${JSON.stringify(projectRoot)});
    activeProjectPath=connected.projectRoot;
    setWorkspaceView("code",{persist:false});
    await prepareCodeMap();
    if(${JSON.stringify(scanAfterPrepare)}){
      scanCodeMapButton.click();
      await new Promise((resolve,reject)=>{
        const deadline=Date.now()+45000;
        const timer=setInterval(()=>{
          if(codeMapDocument&&!scanCodeMapButton.disabled&&document.querySelectorAll(".code-map-node").length>0){clearInterval(timer);resolve();}
          else if(Date.now()>=deadline){clearInterval(timer);reject(new Error("Code-map click did not finish within 45 seconds."));}
        },150);
      });
    }
    const clickAndWait=async selector=>{
      const element=document.querySelector(selector);
      if(!element)throw new Error("Canvas capsule was not found: "+selector);
      element.click();await new Promise(resolve=>setTimeout(resolve,180));
    };
    const walked=[];
    if(${JSON.stringify(walkCapsules)}){
      const clickNodeAction=async(id,action)=>{
        const capsule=[...document.querySelectorAll(".code-map-node")].find(item=>item.dataset.codeNodeId===id);
        const control=capsule?.querySelector('[data-code-action="'+action+'"]');
        if(!control)throw new Error("Action "+action+" was not found in code capsule "+id+". Available: "+(capsule?.innerHTML||"missing capsule").slice(0,500));
        control.click();await new Promise(resolve=>setTimeout(resolve,180));
      };
      const file=codeMapDocument.files.find(item=>/CSharpCalculator\.cs$/i.test(item.path))||codeMapDocument.files[0];
      const folderName=file.path.split("/")[0];
      await clickNodeAction("folder:"+folderName,"toggle");walked.push({step:"expanded-folder",capsules:document.querySelectorAll(".code-map-node").length});
      await clickNodeAction(file.id,"toggle");walked.push({step:"expanded-file",capsules:document.querySelectorAll(".code-map-node").length});
      const containers=codeMapDocument.symbols.filter(item=>item.fileId===file.id&&["class","namespace","interface"].includes(item.kind)).sort((left,right)=>left.startLine-right.startLine);
      for(const container of containers){await clickNodeAction(container.id,"toggle");walked.push({step:"expanded-"+container.kind,capsules:document.querySelectorAll(".code-map-node").length});}
      const sourceSymbol=codeMapDocument.symbols.find(item=>item.fileId===file.id&&["method","function"].includes(item.kind));
      await clickNodeAction(sourceSymbol.id,"source");walked.push({step:"opened-source",capsules:document.querySelectorAll(".code-map-node").length,inspector:inspectorContent.textContent.slice(0,180)});
      const lastContainer=containers.at(-1);
      if(lastContainer){await clickNodeAction(lastContainer.id,"toggle");walked.push({step:"collapsed-only-descendants",capsules:document.querySelectorAll(".code-map-node").length,keptParents:["project","folder:"+folderName,file.id,lastContainer.id].every(id=>[...document.querySelectorAll(".code-map-node")].some(item=>item.dataset.codeNodeId===id))});await clickNodeAction(lastContainer.id,"toggle");}
      const runSymbol=codeMapDocument.symbols.find(item=>item.name==="calculate"&&item.exported);
      if(runSymbol){
        await clickNodeAction(runSymbol.fileId,"toggle");
        await clickNodeAction(runSymbol.id,"source");
        const codeCapsule=[...document.querySelectorAll(".code-map-node")].find(item=>item.dataset.codeNodeId===runSymbol.id);
        walked.push({step:"code-inside-capsule",sourceCached:codeMapSourceCache.has(runSymbol.id),sourceVisible:/function calculate/.test(codeCapsule?.textContent||"")});
        await clickNodeAction(runSymbol.id,"run");
        const input=codeRunFields.querySelector("input");if(!input)throw new Error("Run form did not create parameter fields.");
        input.value="5";document.getElementById("confirmCodeRun").click();
        await new Promise((resolve,reject)=>{const deadline=Date.now()+10000,timer=setInterval(()=>{if(codeMapRunResults.get(runSymbol.id)?.text==="35"){clearInterval(timer);resolve();}else if(Date.now()>=deadline){clearInterval(timer);reject(new Error("Function result did not appear."));}},100);});
        walked.push({step:"run-with-generated-fields",fieldCount:codeRunFields.querySelectorAll("input").length,result:codeMapRunResults.get(runSymbol.id)?.text});
      }
    }
    const status=await window.desktopAPI.codeMap.status();
    return {
      projectRoot:connected.projectRoot,
      status,
      description:codeMapDescription.textContent,
      feedback:codeMapFeedback.textContent,
      feedbackClass:codeMapFeedback.className,
      scanVisible:!scanCodeMapButton.hidden,
      scanButtonBound:scanCodeMapButton.dataset.bound,
      oldWorkbenchHidden:codeMapLayer.hidden,
      nativeCanvasCapsules:document.querySelectorAll(".code-map-node").length,
      canvasText:[...document.querySelectorAll(".code-map-node")].map(node=>node.textContent.trim()).join(" · ").slice(0,300),
      dimensions:{canvas:Math.round(canvas.getBoundingClientRect().height),viewport:Math.round(viewport.getBoundingClientRect().height),layer:Math.round(codeMapLayer.getBoundingClientRect().height)},
      walked,
      summary:codeMapSummary.textContent,
      details:codeMapDetails.textContent
    };
  })()`;
  console.log(JSON.stringify(await evaluate(page.webSocketDebuggerUrl,expression),null,2));
})().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
