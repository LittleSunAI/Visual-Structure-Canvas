"use strict";

const path=require("path");
const fs=require("fs/promises");
const {pathToFileURL}=require("url");
const {_electron:electron}=require("playwright-core");

function stamp(){return new Date().toISOString().replace(/[:.]/g,"-");}

async function main(){
  const applicationRoot=path.resolve(__dirname,"..");
  const artifactRoot=path.join(applicationRoot,"artifacts","interface-themes",stamp());
  const screenshotRoot=path.join(artifactRoot,"themes");
  const userDataDir=path.join(artifactRoot,"user-data");
  await fs.mkdir(screenshotRoot,{recursive:true});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const packagedExecutable=process.env.VSC_THEME_EXECUTABLE||"";
  const application=await electron.launch({executablePath:packagedExecutable||require("electron"),args:packagedExecutable?[`--user-data-dir=${userDataDir}`]:[applicationRoot,`--user-data-dir=${userDataDir}`],cwd:packagedExecutable?path.dirname(packagedExecutable):applicationRoot,env});
  const page=await application.firstWindow();
  const errors=[];page.on("pageerror",error=>errors.push(error.stack||error.message));
  try{
    await page.setViewportSize({width:1440,height:900});
    await page.waitForSelector("#openInterfaceSettings");
    await page.waitForFunction(()=>typeof setWorkspaceView==="function"&&typeof renderNodes==="function");
    await page.evaluate(()=>{
      setWorkspaceView("idea",{persist:false});
      state.nodes=[
        {id:"theme-core",type:"core",category:"Ядро",title:"Главная система",description:"Ключевая карточка проекта с обычным текстом.",details:["Основная ответственность","Связь с подсистемами"],x:280,y:170,expanded:true},
        {id:"theme-system",type:"system",category:"Система",title:"Обработка данных",description:"Пример активной рабочей области.",details:["Читаемый вторичный текст"],x:760,y:170,expanded:false},
        {id:"theme-memory",type:"memory",category:"Память",title:"Хранилище знаний",description:"Проверка цветового различия типов.",details:[],x:280,y:470,expanded:false},
        {id:"theme-warning",type:"signal",category:"Сигнал",title:"Событие и уведомление",description:"Проверка акцентных и служебных цветов.",details:[],x:760,y:470,expanded:false}
      ];
      state.connections=[
        {id:"theme-edge-1",from:"theme-core",to:"theme-system",label:"передаёт данные"},
        {id:"theme-edge-2",from:"theme-system",to:"theme-memory",label:"сохраняет"},
        {id:"theme-edge-3",from:"theme-memory",to:"theme-warning",label:"уведомляет"}
      ];
      selectedNodeId="theme-core";selectedNodeIds=new Set(["theme-core"]);
      state.canvas.zoom=.72;state.canvas.panX=15;state.canvas.panY=35;
      renderNodes();renderConnections();updateTransform();renderInspector();
      document.querySelector(".codex-chat")?.setAttribute("hidden","");
    });
    await page.waitForTimeout(250);
    await page.locator("#openInterfaceSettings").click();
    await page.locator("#interfaceSettingsTabAppearance").click();
    await page.waitForSelector("#interfaceSettingsPanelAppearance:not([hidden])");
    await page.screenshot({path:path.join(artifactRoot,"00-theme-picker.png")});
    await page.locator('[data-theme-id="obsidian"]').click();
    if(await page.evaluate(()=>document.documentElement.dataset.uiTheme)!=="obsidian")throw new Error("Theme preview did not apply immediately.");
    await page.locator("#cancelInterfaceSettings").click();
    if(await page.evaluate(()=>document.documentElement.dataset.uiTheme)!=="standard")throw new Error("Cancel did not restore the saved theme.");
    await page.locator("#openInterfaceSettings").click();
    await page.locator("#interfaceSettingsTabAppearance").click();
    await page.locator('[data-theme-id="frost"]').click();
    await page.locator("#saveInterfaceSettings").click();
    const savedTheme=await page.evaluate(()=>({live:interfaceSettings.themeId,dom:document.documentElement.dataset.uiTheme,stored:JSON.parse(localStorage.getItem(INTERFACE_SETTINGS_KEY)||"{}").themeId}));
    if(savedTheme.live!=="frost"||savedTheme.dom!=="frost"||savedTheme.stored!=="frost")throw new Error(`Theme was not saved: ${JSON.stringify(savedTheme)}`);
    await page.evaluate(()=>{
      interfaceSettings={...interfaceSettings,themeId:"standard"};
      localStorage.setItem(INTERFACE_SETTINGS_KEY,JSON.stringify(interfaceSettings));
      applyInterfaceSettings(interfaceSettings);
      document.getElementById("toast")?.classList.remove("show");
    });

    const themes=await page.evaluate(()=>window.InterfaceThemes.themes.map(item=>({id:item.id,name:item.name,panel:item.panel,text:item.text})));
    if(themes.length!==40)throw new Error(`Expected 40 themes, received ${themes.length}.`);
    const audit=[];
    for(let index=0;index<themes.length;index++){
      const current=themes[index];
      const result=await page.evaluate(async themeId=>{
        const selected=window.InterfaceThemes.apply(themeId);
        const contrast={
          textPanel:window.InterfaceThemes.contrast(selected.text,selected.panel),
          mutedPanel:window.InterfaceThemes.contrast(selected.muted,selected.panel),
          accentButton:window.InterfaceThemes.contrast(selected.accentInk,selected.accent)
        };
        const overflow=[...document.querySelectorAll(".toolbar,.palette,.inspector,.node")].map(element=>({selector:element.id||element.className,scrollWidth:element.scrollWidth,clientWidth:element.clientWidth,scrollHeight:element.scrollHeight,clientHeight:element.clientHeight})).filter(item=>item.scrollWidth>item.clientWidth+2);
        const idea=["theme-core","theme-system","theme-memory","theme-warning"].map(id=>getComputedStyle(document.querySelector(`[data-id="${id}"]`)).borderTopColor);
        const probe=document.createElement("div");probe.className="app code-map-mode";probe.style.cssText="position:fixed;left:-10000px;top:-10000px";
        const sample=classes=>classes.map(className=>{const element=document.createElement("article");element.className=`node code-map-node ${className}`;probe.appendChild(element);return element;});
        const codeElements=sample(["role-entry","role-orchestration","role-io","role-validation"]);
        const folderElements=sample(["code-map-folder-node folder-folder","code-map-folder-node folder-code","code-map-folder-node folder-document","code-map-folder-node folder-media"]);
        document.body.appendChild(probe);
        const code=codeElements.map(element=>getComputedStyle(element).borderTopColor),folder=folderElements.map(element=>getComputedStyle(element).borderTopColor);
        probe.remove();
        const colorProbe=document.createElement("span");
        colorProbe.style.cssText="position:fixed;left:-10000px;background:var(--scroll-track)";
        document.body.appendChild(colorProbe);
        const expectedTrack=getComputedStyle(colorProbe).backgroundColor;
        colorProbe.style.background="var(--scroll-thumb)";
        const expectedThumb=getComputedStyle(colorProbe).backgroundColor;
        colorProbe.remove();
        const scrollbars=[".palette","#inspectorContent",".codex-chat-history",".code-map-right-pane",".file-preview-body"].map(selector=>{
          const element=document.querySelector(selector);
          return {
            selector,
            track:element?getComputedStyle(element,"::-webkit-scrollbar-track").backgroundColor:"",
            thumb:element?getComputedStyle(element,"::-webkit-scrollbar-thumb").backgroundColor:"",
            width:element?getComputedStyle(element,"::-webkit-scrollbar").width:""
          };
        });
        const titlebarElement=document.querySelector(".window-titlebar"),titlebarStyle=getComputedStyle(titlebarElement);
        const titlebar={background:titlebarStyle.backgroundImage,color:titlebarStyle.color,height:titlebarElement.getBoundingClientRect().height,native:await window.desktopAPI.ui.setTitleBarTheme({color:selected.panel,symbolColor:selected.text})};
        return {applied:document.documentElement.dataset.uiTheme,mode:document.documentElement.dataset.uiThemeMode,motion:document.documentElement.dataset.uiMotion,contrast,overflow,capsules:{idea,code,folder},scrollbars:{expectedTrack,expectedThumb,samples:scrollbars},titlebar};
      },current.id);
      if(result.applied!==current.id)throw new Error(`Theme ${current.id} did not apply.`);
      if(!result.motion||result.motion!==await page.evaluate(id=>window.InterfaceThemes.motionByTheme[id],current.id))throw new Error(`Theme ${current.id} did not receive its motion profile.`);
      if(result.contrast.textPanel<4.5||result.contrast.mutedPanel<3||result.contrast.accentButton<4.5)throw new Error(`Theme ${current.id} failed contrast audit: ${JSON.stringify(result.contrast)}`);
      if(!result.titlebar.native.applied||result.titlebar.native.color!==current.panel||result.titlebar.native.symbolColor!==current.text||result.titlebar.height!==30)throw new Error(`Theme ${current.id} did not style the native title bar: ${JSON.stringify(result.titlebar)}`);
      if(result.scrollbars.samples.some(sample=>sample.track!==result.scrollbars.expectedTrack||sample.thumb!==result.scrollbars.expectedThumb||sample.width!=="9px"))throw new Error(`Theme ${current.id} has an unthemed scrollbar: ${JSON.stringify(result.scrollbars)}`);
      for(const [scope,colors] of Object.entries(result.capsules))if(new Set(colors).size<3)throw new Error(`Theme ${current.id} lost ${scope} capsule color families: ${JSON.stringify(colors)}`);
      await page.waitForTimeout(360);
      const filename=`${String(index+1).padStart(2,"0")}-${current.id}.png`;
      await page.screenshot({path:path.join(screenshotRoot,filename)});
      audit.push({...current,...result,file:filename});
    }
    const toggleHoverAudit=[];
    for(const themeId of ["standard","frost"]){
      await page.evaluate(id=>window.InterfaceThemes.apply(id),themeId);
      await page.waitForTimeout(500);
      for(const controlId of ["toggleLeft","toggleRight","toggleCodexChat"]){
        const control=page.locator(`#${controlId}`);
        const before=await control.evaluate(element=>{
          const style=getComputedStyle(element),rect=element.getBoundingClientRect();
          return {background:style.backgroundColor,color:style.color,border:style.borderColor,width:rect.width,height:rect.height,transform:style.transform,boxShadow:style.boxShadow};
        });
        await control.hover();
        await page.waitForTimeout(500);
        const after=await control.evaluate(element=>{
          const style=getComputedStyle(element),rect=element.getBoundingClientRect();
          const probe=document.createElement("span");
          probe.style.cssText="position:fixed;left:-10000px;background:var(--accent);color:var(--accent-ink)";
          document.body.appendChild(probe);
          const expectedStyle=getComputedStyle(probe),expected={background:expectedStyle.backgroundColor,color:expectedStyle.color};
          probe.remove();
          return {background:style.backgroundColor,color:style.color,border:style.borderColor,width:rect.width,height:rect.height,transform:style.transform,boxShadow:style.boxShadow,expected};
        });
        if(after.background!==after.expected.background||after.color!==after.expected.color)throw new Error(`Toggle ${controlId} in ${themeId} did not receive the theme hover colors: ${JSON.stringify({before,after})}`);
        if(before.border!==after.border||before.width!==after.width||before.height!==after.height||before.transform!==after.transform||before.boxShadow!==after.boxShadow)throw new Error(`Toggle ${controlId} in ${themeId} changed geometry or decoration on hover: ${JSON.stringify({before,after})}`);
        toggleHoverAudit.push({themeId,controlId,before,after});
      }
      await page.screenshot({path:path.join(artifactRoot,`toggle-hover-${themeId}.png`)});
    }
    await page.evaluate(()=>{document.getElementById("codexChatPanel").removeAttribute("hidden");if(document.getElementById("workspaceBody").classList.contains("codex-collapsed"))document.getElementById("toggleCodexChat").click();});await page.waitForTimeout(120);
    const chatTabAudit=await page.evaluate(()=>{
      const toggle=document.getElementById("toggleCodexChat"),divider=document.getElementById("codexChatDivider"),panel=document.getElementById("codexChatPanel"),toggleRect=toggle.getBoundingClientRect(),dividerRect=divider.getBoundingClientRect(),panelRect=panel.getBoundingClientRect(),style=getComputedStyle(toggle);
      const centerHit=document.elementFromPoint(toggleRect.left+toggleRect.width/2,toggleRect.top+toggleRect.height/2),resizeHit=document.elementFromPoint(Math.min(dividerRect.right-8,toggleRect.right+24),dividerRect.top+dividerRect.height/2);
      return {toggle:{top:toggleRect.top,bottom:toggleRect.bottom,height:toggleRect.height,topRadius:style.borderTopLeftRadius,bottomRadius:style.borderBottomLeftRadius},panelTop:panelRect.top,boundaryGap:Math.abs(toggleRect.bottom-panelRect.top),centerHit:centerHit?.closest?.("button")?.id||centerHit?.id||"",resizeHit:resizeHit?.id||""};
    });
    if(chatTabAudit.boundaryGap>2||chatTabAudit.toggle.bottomRadius!=="0px"||parseFloat(chatTabAudit.toggle.topRadius)<=0)throw new Error(`Chat tab is not attached above the resize boundary: ${JSON.stringify(chatTabAudit)}`);
    if(chatTabAudit.centerHit!=="toggleCodexChat"||chatTabAudit.resizeHit!=="codexChatDivider")throw new Error(`Chat tab or adjacent resize handle has an invalid hit target: ${JSON.stringify(chatTabAudit)}`);
    const dividerBox=await page.locator("#codexChatDivider").boundingBox(),panelHeightBefore=(await page.locator("#codexChatPanel").boundingBox()).height;
    await page.mouse.move(dividerBox.x+70,dividerBox.y+dividerBox.height/2);await page.mouse.down();await page.mouse.move(dividerBox.x+70,dividerBox.y-28);await page.mouse.up();
    const panelHeightAfter=(await page.locator("#codexChatPanel").boundingBox()).height;
    if(panelHeightAfter<panelHeightBefore+20)throw new Error(`Chat resize handle stopped working beside the attached tab: ${panelHeightBefore} -> ${panelHeightAfter}`);
    const gridAudit=await page.evaluate(()=>{
      window.InterfaceThemes.apply("overdrive-x");
      const viewportElement=document.getElementById("viewport"),gridPlane=document.querySelector(".grid-plane");
      const snapshot=()=>({
        viewportImage:getComputedStyle(viewportElement).backgroundImage,
        viewportSize:getComputedStyle(viewportElement).backgroundSize,
        viewportPosition:getComputedStyle(viewportElement).backgroundPosition,
        planeImage:getComputedStyle(gridPlane).backgroundImage
      });
      state.canvas.zoom=.25;state.canvas.panX=37;state.canvas.panY=-19;updateTransform();
      const minimum=snapshot();
      state.canvas.zoom=1.7;updateTransform();
      const maximum=snapshot();
      state.canvas.panX=91;state.canvas.panY=43;updateTransform();
      const moved=snapshot();
      return {minimum,maximum,moved};
    });
    if(gridAudit.minimum.planeImage!=="none")throw new Error(`Scaled grid plane is still visible: ${gridAudit.minimum.planeImage}`);
    if(gridAudit.minimum.viewportSize!==gridAudit.maximum.viewportSize)throw new Error(`Idea grid density changes with zoom: ${gridAudit.minimum.viewportSize} -> ${gridAudit.maximum.viewportSize}`);
    if(gridAudit.maximum.viewportPosition===gridAudit.moved.viewportPosition)throw new Error("Idea grid did not follow camera movement.");
    if(/repeating-linear-gradient/i.test(gridAudit.minimum.viewportImage))throw new Error(`Idea grid still uses scanline bands: ${gridAudit.minimum.viewportImage}`);
    await page.evaluate(()=>{state.canvas.zoom=.25;state.canvas.panX=37;state.canvas.panY=-19;updateTransform();});
    await page.screenshot({path:path.join(artifactRoot,"grid-overdrive-25-percent.png")});
    await page.evaluate(()=>{window.InterfaceThemes.apply("standard");state.canvas.zoom=.72;state.canvas.panX=15;state.canvas.panY=35;updateTransform();});
    const rows=audit.map((item,index)=>`<figure><img src="themes/${item.file}"><figcaption>${index+1}. ${item.name}</figcaption></figure>`).join("");
    const contactHtml=`<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:18px;background:#111;color:#fff;font:14px Segoe UI,sans-serif}.sheet{display:grid;grid-template-columns:1fr 1fr;gap:16px}figure{margin:0;padding:8px;background:#222;border-radius:10px}img{display:block;width:100%;border-radius:6px}figcaption{padding:7px 2px 0;font-weight:700}</style><div class="sheet">${rows}</div>`;
    const contactPath=path.join(artifactRoot,"contact-sheet.html");
    await fs.writeFile(contactPath,contactHtml,"utf8");
    await page.goto(pathToFileURL(contactPath).href);
    await page.setViewportSize({width:1440,height:1100});
    await page.screenshot({path:path.join(artifactRoot,"contact-sheet.png"),fullPage:true});
    const report={ok:true,packaged:Boolean(packagedExecutable),themeCount:themes.length,artifactRoot,audit,toggleHoverAudit,chatTabAudit:{...chatTabAudit,panelHeightBefore,panelHeightAfter},gridAudit,rendererErrors:errors};
    if(errors.length)throw new Error(`Renderer errors:\n${errors.join("\n")}`);
    await fs.writeFile(path.join(artifactRoot,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify({ok:true,themeCount:themes.length,artifactRoot},null,2)}\n`);
  }finally{await application.close();}
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
