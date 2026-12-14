"use strict";

const dns=require("node:dns/promises");
const net=require("node:net");
const http=require("node:http");
const https=require("node:https");
const path=require("node:path");
const fs=require("node:fs/promises");
const crypto=require("node:crypto");
const {pathToFileURL,fileURLToPath}=require("node:url");
const {redactText}=require("./redaction");

const VISUAL_ASSESSMENT_SCHEMA={
  type:"object",additionalProperties:false,
  properties:{
    summary:{type:"string"},
    assessmentComplete:{type:"boolean"},
    assessedCriteria:{type:"array",items:{type:"string"}},
    findings:{type:"array",items:{
      type:"object",additionalProperties:false,
      properties:{
        criterion:{type:"string"},claim:{type:"string"},
        severity:{type:"string",enum:["critical","high","medium","low","info"]},
        confidence:{type:"string",enum:["high","medium","low"]},
        confirmation:{type:"string",enum:["hypothesis","confirmed"]}
      },
      required:["criterion","claim","severity","confidence","confirmation"]
    }}
  },
  required:["summary","assessmentComplete","assessedCriteria","findings"]
};

function visualAssessmentAssignment(request,screenshotBlobHash,bytes){
  const assignment={screenshotBlobHash,bytes,viewport:request.viewport,state:request.state,requestedCriteria:request.requestedCriteria,visualGoal:request.specification.visualGoal||"качество интерфейса",diagnostics:request.observation?.diagnostics||{}};
  const content=JSON.stringify(assignment,null,2);
  // Identical pixels can be reviewed for different purposes. Only the same
  // full assignment may reuse an already completed model turn.
  return {assignmentId:`visual-check-${crypto.createHash("sha256").update(content).digest("hex")}`,content};
}

function privateAddress(address){
  if(net.isIP(address)===4){const parts=address.split(".").map(Number),[a,b]=parts;return a===0||a===10||a===127||a>=224||(a===100&&b>=64&&b<=127)||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&(b===0||b===168))||(a===198&&(b===18||b===19))||(a===198&&b===51&&parts[2]===100)||(a===203&&b===0&&parts[2]===113);}
  if(net.isIP(address)===6){const value=address.toLowerCase(),mapped=value.match(/^(?:::ffff:)(\d{1,3}(?:\.\d{1,3}){3})$/u);if(mapped)return privateAddress(mapped[1]);return value==="::1"||value==="::"||value.startsWith("::ffff:")||value.startsWith("fc")||value.startsWith("fd")||value.startsWith("fe8")||value.startsWith("fe9")||value.startsWith("fea")||value.startsWith("feb")||value.startsWith("ff")||value.startsWith("2001:db8:");}
  return true;
}
function normalizedPort(url){return url.port||(url.protocol==="https:"?"443":url.protocol==="http:"?"80":"");}
function endpointAllows(endpoint,url){const allowed=new URL(endpoint),target=new URL(url),prefix=allowed.pathname.endsWith("/")?allowed.pathname:`${allowed.pathname}/`;return allowed.protocol===target.protocol&&allowed.hostname.toLowerCase()===target.hostname.toLowerCase()&&normalizedPort(allowed)===normalizedPort(target)&&(target.pathname===allowed.pathname||target.pathname.startsWith(prefix));}

function inside(root,candidate){const relative=path.relative(path.resolve(root),path.resolve(candidate));return relative===""||(!relative.startsWith("..")&&!path.isAbsolute(relative));}
function literalPrivateHost(hostname){const unwrapped=hostname.replace(/^\[|\]$/gu,"");return net.isIP(unwrapped)>0&&privateAddress(unwrapped);}
function redactedHeaders(headers){return Object.fromEntries(Object.entries(headers||{}).map(([key,value])=>[key,/^(?:set-cookie|authorization|proxy-authenticate|www-authenticate)$/iu.test(key)?"[REDACTED]":redactText(Array.isArray(value)?value.join(", "):String(value??""))]));}

function pinnedRequest(urlValue,{address,family,method,headers,body,timeoutMs,maxBytes}){
  return new Promise((resolve,reject)=>{
    const target=new URL(urlValue),transport=target.protocol==="https:"?https:http,chunks=[];let size=0,limited=false,settled=false;
    const finishError=error=>{if(settled)return;settled=true;reject(error);};
    const request=transport.request(target,{method,headers,agent:false,lookup:(_hostname,options,callback)=>options?.all?callback(null,[{address,family}]):callback(null,address,family),servername:target.hostname},response=>{
      response.on("data",chunk=>{const value=Buffer.from(chunk);size+=value.length;if(chunks.reduce((sum,item)=>sum+item.length,0)<maxBytes)chunks.push(value.subarray(0,Math.max(0,maxBytes-chunks.reduce((sum,item)=>sum+item.length,0))));if(size>maxBytes)limited=true;});
      response.once("error",finishError);
      response.once("end",()=>{if(settled)return;settled=true;resolve({status:response.statusCode||0,headers:response.headers,body:Buffer.concat(chunks).toString("utf8"),outputLimited:limited});});
    });
    request.once("error",finishError);request.setTimeout(timeoutMs,()=>request.destroy(Object.assign(new Error("HTTP evidence request timed out."),{code:"METHOD_TIMEOUT"})));
    if(body!=null)request.write(Buffer.isBuffer(body)?body:String(body));request.end();
  });
}

class HttpEvidenceBroker{
  constructor({requestImpl=pinnedRequest,fetchImpl=null,dnsLookup=dns.lookup,maxBytes=1024*1024,denyDnsRebindingProof}={}){this.requestImpl=requestImpl;this.fetchImpl=fetchImpl;this.dnsLookup=dnsLookup;this.maxBytes=maxBytes;this.denyDnsRebindingProof=denyDnsRebindingProof??(!fetchImpl&&requestImpl===pinnedRequest);}
  async validate(url,endpoints){const target=new URL(url);if(!["http:","https:"].includes(target.protocol)||!(endpoints||[]).some(item=>endpointAllows(item,url)))throw Object.assign(new Error("HTTP endpoint is outside the grant."),{code:"NETWORK_ENDPOINT_BLOCKED"});const records=await this.dnsLookup(target.hostname,{all:true});if(!records.length||records.some(item=>privateAddress(item.address))&&!literalPrivateHost(target.hostname))throw Object.assign(new Error("Private or unresolved endpoint is blocked."),{code:"NETWORK_PRIVATE_ADDRESS_BLOCKED"});return records[0];}
  async request(url,specification,pinned){
    if(this.fetchImpl){const response=await this.fetchImpl(url,{method:specification.httpMethod||"GET",headers:specification.headers||{},body:specification.body,redirect:"manual",signal:AbortSignal.timeout(Math.max(1,Number(specification.timeoutMs)||30000))});const body=Buffer.from(await response.arrayBuffer());return {status:response.status,headers:Object.fromEntries(response.headers.entries()),body:body.subarray(0,this.maxBytes).toString("utf8"),outputLimited:body.length>this.maxBytes};}
    return this.requestImpl(url,{address:pinned.address,family:pinned.family,method:specification.httpMethod||"GET",headers:specification.headers||{},body:specification.body,timeoutMs:Math.max(1,Number(specification.timeoutMs)||30000),maxBytes:this.maxBytes});
  }
  async run(specification,grant){if(!this.denyDnsRebindingProof)throw Object.assign(new Error("DNS rebinding protection is unavailable."),{code:"METHOD_BLOCKED"});let url=String(specification.url||specification.endpoints?.[0]||"");for(let redirect=0;redirect<6;redirect+=1){const pinned=await this.validate(url,grant.endpoints);const response=await this.request(url,specification,pinned),location=response.headers?.location||response.headers?.Location;if(response.status>=300&&response.status<400&&location){url=new URL(location,url).toString();continue;}return {code:response.status>=200&&response.status<400?0:1,method:"http",url,status:response.status,headers:redactedHeaders(response.headers),body:redactText(response.body),redacted:true,outputLimited:response.outputLimited,pinnedAddress:pinned.address};}throw Object.assign(new Error("Too many HTTP redirects."),{code:"NETWORK_REDIRECT_BLOCKED"});}
}

class VisualScenarioAdapter{
  constructor({capture=null,assess=null,remoteNetworkProof=false}={}){this.capture=capture;this.assess=assess;this.remoteNetworkProof=remoteNetworkProof===true;}
  setAssessor(assess){this.assess=assess;}
  async run(specification,grant){
    if(!this.capture)throw Object.assign(new Error("Visual capture backend is unavailable."),{code:"METHOD_BLOCKED"});
    if(/^https?:/iu.test(String(specification.url||""))&&!this.remoteNetworkProof)throw Object.assign(new Error("Remote visual capture is blocked because address-pinned network isolation is unavailable."),{code:"METHOD_BLOCKED"});
    const observations=[],findings=[];let assessmentComplete=true;
    const requested=[...new Set((specification.visualCriteria||[]).map(String).filter(Boolean))];
    for(const viewport of specification.viewports||[]){for(const state of specification.states||["default"]){
      const result=await this.capture({...specification,viewport,state,grant,partition:`project-check-${crypto.randomUUID()}`});
      if(!result?.screenshot)throw Object.assign(new Error("Visual observation has no screenshot."),{code:"VISUAL_EVIDENCE_MISSING"});
      let assessed=[...(result.assessedCriteria||[])].map(String),assessment=null;
      const missing=requested.filter(item=>!assessed.includes(item));
      if(missing.length&&this.assess){
        assessment=await this.assess({specification,grant,viewport,state,screenshot:result.screenshot,screenshotHash:result.screenshotHash||crypto.createHash("sha256").update(Buffer.from(result.screenshot,"base64")).digest("hex"),observation:result.observation||null,requestedCriteria:missing});
        if(!assessment||typeof assessment.assessmentComplete!=="boolean"||!Array.isArray(assessment.assessedCriteria)||!Array.isArray(assessment.findings))throw Object.assign(new Error("Visual model assessment is invalid."),{code:"VISUAL_ASSESSMENT_INCOMPLETE"});
        const acceptedCriteria=assessment.assessedCriteria.map(String).filter(item=>missing.includes(item));
        assessed=[...new Set([...assessed,...acceptedCriteria])];
        for(const finding of assessment.findings){
          const criterion=String(finding.criterion||"");
          if(!requested.includes(criterion))continue;
          findings.push({...finding,criterion,viewport,state,anchors:result.anchors||[]});
        }
      }
      for(const finding of result.findings||[])findings.push({...finding,viewport,state});
      const complete=requested.length>0&&requested.every(item=>assessed.includes(item))&&(missing.length===0||assessment?.assessmentComplete===true);
      assessmentComplete=assessmentComplete&&complete;
      observations.push({viewport,state,screenshot:result.screenshot,screenshotHash:result.screenshotHash||crypto.createHash("sha256").update(Buffer.from(result.screenshot,"base64")).digest("hex"),observation:result.observation||null,assessedCriteria:assessed,url:result.url||specification.url||null,assessmentSummary:assessment?.summary||null,assessmentThreadId:assessment?.threadId||null,assessmentTurnId:assessment?.turnId||null,assessmentModelId:assessment?.modelId||null,assessmentReasoningEffort:assessment?.reasoningEffort||null,assessmentUsage:assessment?.usage||null,screenshotBlobHash:assessment?.screenshotBlobHash||null});
    }}
    return {code:0,method:"visual",functionalResult:null,observations,findings,assessmentComplete};
  }
}

function createElectronVisualCapture({BrowserWindow}){
  return async specification=>{
    const rootReal=await fs.realpath(specification.projectRoot),localTarget=specification.htmlPath?await fs.realpath(path.resolve(rootReal,specification.htmlPath)):null,target=localTarget?pathToFileURL(localTarget).toString():String(specification.url||"");
    if(!target)throw Object.assign(new Error("Visual target is required."),{code:"INVALID_METHOD_SPEC"});
    if(target.startsWith("file:")){const local=await fs.realpath(fileURLToPath(target));if(!inside(rootReal,local))throw Object.assign(new Error("Visual target escapes project root."),{code:"INVALID_METHOD_SPEC"});}
    const viewport=specification.viewport||{},window=new BrowserWindow({show:false,width:viewport.width,height:viewport.height,useContentSize:true,webPreferences:{partition:specification.partition,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true}}),networkLog=[];
    const allowed=requestUrl=>{if(/^(?:data|blob|about):/iu.test(requestUrl))return true;if(requestUrl.startsWith("file:")){try{return inside(rootReal,fileURLToPath(requestUrl));}catch(_){return false;}}return (specification.grant?.endpoints||[]).some(endpoint=>endpointAllows(endpoint,requestUrl));};
    try{
      const session=window.webContents.session;session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));session.on("will-download",event=>event.preventDefault());session.webRequest.onBeforeRequest({urls:["<all_urls>"]},(details,callback)=>{const permitted=allowed(details.url);networkLog.push({url:details.url,resourceType:details.resourceType,permitted});callback({cancel:!permitted});});window.webContents.setWindowOpenHandler(()=>({action:"deny"}));
      await window.loadURL(target);
      await window.webContents.executeJavaScript("document.fonts&&document.fonts.ready?document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))):new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",true);
      if(specification.state&&specification.state!=="default"){
        const selector=specification.stateSelectors?.[specification.state]||(specification.state==="hover"?"button,a,[role='button']":null);
        if(!selector)throw Object.assign(new Error(`Visual state ${specification.state} has no safe selector.`),{code:"VISUAL_STATE_UNAVAILABLE"});
        const point=await window.webContents.executeJavaScript(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});if(!node)return null;const box=node.getBoundingClientRect();return {x:Math.round(box.left+box.width/2),y:Math.round(box.top+box.height/2)};})()`,true);
        if(!point)throw Object.assign(new Error(`Visual state target was not found: ${selector}.`),{code:"VISUAL_STATE_UNAVAILABLE"});window.webContents.sendInputEvent({type:"mouseMove",x:point.x,y:point.y});
        if(specification.state==="overlay-open"){
          window.webContents.sendInputEvent({type:"mouseDown",button:"left",clickCount:1,x:point.x,y:point.y});
          window.webContents.sendInputEvent({type:"mouseUp",button:"left",clickCount:1,x:point.x,y:point.y});
        }
        await window.webContents.executeJavaScript("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",true);
      }
      const diagnostics=await window.webContents.executeJavaScript(`(()=>{const root=document.documentElement,body=document.body,controls=[...document.querySelectorAll("button,a,input,select,textarea,[role='button']")],unlabelled=controls.filter(node=>{const text=(node.innerText||node.value||node.getAttribute("aria-label")||node.getAttribute("title")||"").trim();return !text;}).length;return {title:document.title||"",horizontalOverflow:Math.max(root.scrollWidth,body?.scrollWidth||0)>root.clientWidth+1,scrollWidth:Math.max(root.scrollWidth,body?.scrollWidth||0),clientWidth:root.clientWidth,controlCount:controls.length,unlabelledControls:unlabelled};})()`,true);
      diagnostics.hoveredControlIds=await window.webContents.executeJavaScript("[...document.querySelectorAll('button:hover,a:hover,[role=button]:hover')].map(node=>node.id||node.getAttribute('aria-label')||node.textContent.trim())",true);
      diagnostics.openDialogCount=await window.webContents.executeJavaScript("[...document.querySelectorAll('dialog[open],[role=dialog]')].filter(node=>node.getClientRects().length&&getComputedStyle(node).visibility!=='hidden').length",true);
      const localFileHash=localTarget?crypto.createHash("sha256").update(await fs.readFile(localTarget)).digest("hex"):null,findings=[],anchors=specification.htmlPath?[{kind:"file",path:String(specification.htmlPath).split(path.sep).join("/"),fileHash:localFileHash,state:"current"}]:[];
      if(diagnostics.horizontalOverflow)findings.push({claim:`Интерфейс имеет горизонтальное переполнение в viewport ${viewport.width}×${viewport.height}.`,severity:"medium",confidence:"high",confirmation:"confirmed",anchors,criterion:"responsive"});
      if(diagnostics.unlabelledControls)findings.push({claim:`Обнаружены элементы управления без видимой или доступной подписи: ${diagnostics.unlabelledControls}.`,severity:"medium",confidence:"high",confirmation:"confirmed",anchors,criterion:"controls"});
      const assessedCriteria=["responsive","controls"],requested=specification.visualCriteria||[],assessmentComplete=requested.length>0&&requested.every(item=>assessedCriteria.includes(item));
      const image=await window.webContents.capturePage(),png=image.toPNG();return {url:window.webContents.getURL(),screenshot:png.toString("base64"),screenshotHash:crypto.createHash("sha256").update(png).digest("hex"),observation:{networkLog,viewport,state:specification.state,diagnostics},findings,anchors,assessedCriteria,assessmentComplete};
    }finally{if(!window.isDestroyed()){await window.webContents.session.clearStorageData().catch(()=>{});await window.webContents.session.clearCache().catch(()=>{});window.destroy();}}
  };
}

module.exports={HttpEvidenceBroker,VisualScenarioAdapter,createElectronVisualCapture,VISUAL_ASSESSMENT_SCHEMA,visualAssessmentAssignment,pinnedRequest,privateAddress,endpointAllows,redactedHeaders};
