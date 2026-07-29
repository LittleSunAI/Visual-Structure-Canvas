"use strict";

const defaultFs = require("fs/promises");
const defaultPath = require("path");
const {randomUUID,createHash} = require("crypto");
const {spawn:defaultSpawn} = require("child_process");
const ts = require("typescript");

const SCHEMA_VERSION = 2;
const SCANNER_VERSION = "0.3.0";
const SOURCE_EXTENSIONS = new Set([".js",".jsx",".mjs",".cjs",".ts",".tsx",".mts",".cts",".cs",".py"]);
const JAVASCRIPT_EXTENSIONS = new Set([".js",".jsx",".mjs",".cjs"]);
const CSHARP_EXTENSIONS = new Set([".cs"]);
const MAX_SOURCE_FILE_SIZE = 5 * 1024 * 1024;
const MAX_PREVIEW_FILE_SIZE = 25 * 1024 * 1024;
const TEXT_PREVIEW_EXTENSIONS = new Set([".md", ".markdown", ".txt", ".log", ".json", ".jsonc", ".yml", ".yaml", ".xml", ".html", ".htm", ".css", ".scss", ".less", ".csv", ".tsv", ".ini", ".cfg", ".conf", ".env", ".ps1", ".bat", ".cmd", ".sh", ".sql", ".csproj", ".props", ".targets", ".sln", ".gitignore", ".gitattributes"]);
const IMAGE_MIME_TYPES = new Map([[".png","image/png"],[".jpg","image/jpeg"],[".jpeg","image/jpeg"],[".gif","image/gif"],[".webp","image/webp"],[".bmp","image/bmp"],[".ico","image/x-icon"],[".svg","image/svg+xml"]]);
const MEDIA_MIME_TYPES = new Map([[".pdf","application/pdf"],[".mp3","audio/mpeg"],[".wav","audio/wav"],[".ogg","audio/ogg"],[".m4a","audio/mp4"],[".mp4","video/mp4"],[".webm","video/webm"],[".mov","video/quicktime"]]);
const EXECUTABLE_KINDS = new Set(["function","method","constructor"]);
const STRUCTURAL_KINDS = new Set(["file","namespace","class","interface","enum"]);
const BOILERPLATE_NAMES = new Set(["tostring","gethashcode","displaytext","debugdisplay","getdisplaytext"]);
const FOLDER_COLUMN_VALUES = new Set(["auto","1","2","3","4","5","6","7","8"]);
// Toolchains, agents, and local SDKs are not project source. Excluding them
// prevents a code-map scan from walking an embedded SDK for minutes.
const IGNORED_DIRECTORIES = new Set([
  ".git", "node_modules", "releases", "dist", "build", "out",
  ".dotnet", ".codex", ".agents", ".vs", ".idea", "bin", "obj", "coverage"
]);
const IGNORED_PROJECT_ROOTS = new Set(["СИСТЕМА ПАМЯТИ И УПРАВЛЕНИЯ","Система памяти и управления"]);

function now(){return new Date().toISOString();}
function hash(value){return createHash("sha256").update(value).digest("hex");}
function slash(value){return String(value).replace(/\\/g,"/");}
function folderColumns(value){const columns=String(value);return FOLDER_COLUMN_VALUES.has(columns)?columns:"auto";}
function languageForExtension(extension){
  if(JAVASCRIPT_EXTENSIONS.has(extension))return "javascript";
  if(CSHARP_EXTENSIONS.has(extension))return "csharp";
  if(extension===".py")return "python";
  return "typescript";
}
function scriptKind(extension){
  if(extension===".tsx")return ts.ScriptKind.TSX;
  if(extension===".jsx")return ts.ScriptKind.JSX;
  if(extension===".js"||extension===".mjs"||extension===".cjs")return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}
function modifier(node,kind){return Boolean(node.modifiers?.some(item=>item.kind===kind));}
function sourcePosition(sourceFile,node){
  const start=node.getStart(sourceFile,false),end=node.getEnd();
  const point=sourceFile.getLineAndCharacterOfPosition(start);
  const endPoint=sourceFile.getLineAndCharacterOfPosition(end);
  return {start,end,startLine:point.line+1,startColumn:point.character+1,endLine:endPoint.line+1,endColumn:endPoint.character+1};
}
function normalSignature(sourceFile,node){
  return sourceFile.text.slice(node.getStart(sourceFile,false),node.getEnd()).replace(/\s+/g," ").trim().slice(0,280);
}
function functionParameters(sourceFile,node){
  return (node.parameters||[]).map(parameter=>({
    name:parameter.name?.getText(sourceFile)||"arg",
    type:parameter.type?.getText(sourceFile)||"",
    optional:Boolean(parameter.questionToken||parameter.initializer),
    rest:Boolean(parameter.dotDotDotToken),
    defaultValue:parameter.initializer?.getText(sourceFile)||null
  }));
}
function nodeName(node,sourceFile,fallback){
  if(node.name&&ts.isIdentifier(node.name))return node.name.text;
  if(node.name&&ts.isStringLiteral(node.name))return node.name.text;
  return fallback||`anonymous@${sourcePosition(sourceFile,node).startLine}`;
}
function relativeTargetPath(currentRelative,specifier){
  if(!specifier.startsWith("."))return null;
  return slash(require("path").normalize(require("path").join(require("path").dirname(currentRelative),specifier)));
}
function stableFunctionSuffix(parameters=[]){
  if(!parameters.length)return "()";
  return `(${parameters.map(parameter=>String(parameter.type||"").trim()||"_").join(",")})`;
}
function stableSymbolBase(language,filePath,qualifiedName,kind,parameters=[]){
  const suffix=EXECUTABLE_KINDS.has(kind)?stableFunctionSuffix(parameters):"";
  return `${language}:${filePath}#${qualifiedName}${suffix}`;
}
function countMatches(value,pattern){return (String(value||"").match(pattern)||[]).length;}
function classifyRole(symbol,source){
  const haystack=`${symbol.name||""} ${symbol.qualifiedName||""} ${source||""}`.toLowerCase();
  if(/\b(validate|validation|verify|check|guard|ensure|authorize|permission|security|error|exception)\b/.test(haystack))return "validation";
  if(/\b(read|write|load|save|fetch|request|http|socket|database|repository|sql|file|stream|ipc|import|export)\b/.test(haystack))return "io";
  if(/\b(map|convert|transform|serialize|deserialize|parse|format|normalize|project)\b/.test(haystack))return "transform";
  if(/\b(calculate|compute|score|evaluate|measure|aggregate|sum|price|total)\b/.test(haystack))return "logic";
  if(/\b(start|run|execute|handle|process|dispatch|route|orchestrat|coordinate|main)\b/.test(haystack))return "orchestration";
  if(symbol.exported)return "entry";
  return "utility";
}
function enrichSymbol(symbol,source,outgoingCalls=0){
  const text=String(source||"");
  const sourceLines=Math.max(1,Number(symbol.endLine||1)-Number(symbol.startLine||1)+1);
  const statementCount=Math.max(countMatches(text,/;/g),countMatches(text,/(?:^|\n)\s*(?:return|if|for|while|switch|throw|await|yield|with|try|raise|[A-Za-z_$][\w$.[\]]*\s*=)/g));
  const branchCount=countMatches(text,/\b(?:if|else|switch|case|for|while|catch|except|match)\b/g);
  const hasMutation=/\+\+|--|(?:^|[^\w=!<>])(?:this\.|self\.|[A-Za-z_$][\w$.[\]]*)\s*(?:[+\-*/%]?=)(?!=)/m.test(text);
  const hasAwaitOrThrow=/\b(?:await|throw|raise|yield)\b/.test(text);
  const metrics={
    sourceLines,
    statementCount,
    callCount:outgoingCalls,
    branchCount,
    parameterCount:Array.isArray(symbol.parameters)?symbol.parameters.length:0
  };
  if(STRUCTURAL_KINDS.has(symbol.kind))return {...symbol,metrics,classification:{significance:"structural",role:"structure",reasons:[]}};
  if(!EXECUTABLE_KINDS.has(symbol.kind))return {...symbol,metrics,classification:{significance:"trivial",role:"utility",reasons:["declaration-only"]}};
  const name=String(symbol.name||"").toLowerCase();
  const reasons=[];
  if(BOILERPLATE_NAMES.has(name))reasons.push("boilerplate-name");
  if(outgoingCalls)reasons.push("calls-functions");
  if(branchCount)reasons.push("contains-branch");
  if(hasMutation)reasons.push("changes-state");
  if(hasAwaitOrThrow)reasons.push("async-or-control-flow");
  if(symbol.exported)reasons.push("public-entry");
  const onlySimpleReturn=statementCount<=1&&outgoingCalls===0&&branchCount===0&&!hasMutation&&!hasAwaitOrThrow&&/\breturn\b/.test(text);
  let score=0;
  if(symbol.exported)score+=2;
  if(outgoingCalls)score+=Math.min(3,outgoingCalls);
  if(branchCount)score+=2;
  if(hasMutation||hasAwaitOrThrow)score+=2;
  if(statementCount>=3)score+=2;
  if(sourceLines>=8)score+=1;
  let significance=score>=3?"primary":score>=1?"supporting":"trivial";
  if(BOILERPLATE_NAMES.has(name)||onlySimpleReturn)significance="trivial";
  if(symbol.kind==="constructor"&&statementCount<=1&&outgoingCalls===0)significance="trivial";
  return {...symbol,metrics,classification:{significance,role:classifyRole(symbol,text),reasons}};
}

class CodeMapService {
  constructor({fs=defaultFs,path=defaultPath,spawn=defaultSpawn}={}){
    this.fs=fs;
    this.path=path;
    this.spawn=spawn;
  }

  async roslynToolPath(){
    const relative=["tools","code-map-roslyn","bin","Release","net8.0","CodeMapRoslyn.dll"];
    const candidates=[
      ...(process.resourcesPath?[this.path.join(process.resourcesPath,"app.asar.unpacked",...relative)]:[]),
      this.path.join(__dirname,...relative)
    ];
    for(const candidate of candidates)if(await this.exists(candidate))return candidate;
    throw new Error("Roslyn analyser is not bundled. Build the application release again.");
  }

  async scanCSharp(projectRoot){
    const tool=await this.roslynToolPath();
    const localDotnet=this.path.join(projectRoot,".dotnet","dotnet.exe");
    const executable=await this.exists(localDotnet)?localDotnet:"dotnet";
    return new Promise((resolve,reject)=>{
      const child=this.spawn(executable,[tool,"--root",projectRoot],{cwd:projectRoot,windowsHide:true,stdio:["ignore","pipe","pipe"]});
      let stdout="",stderr="",finished=false;
      const timer=setTimeout(()=>finish(new Error("C# analysis timed out after 90 seconds.")),90000);
      const finish=(error,value)=>{
        if(finished)return;finished=true;clearTimeout(timer);
        if(error){try{child.kill();}catch(ignoreError){}};
        error?reject(error):resolve(value);
      };
      child.stdout.on("data",chunk=>{stdout+=chunk;});
      child.stderr.on("data",chunk=>{stderr+=chunk;});
      child.on("error",error=>finish(error));
      child.on("close",code=>{
        if(code!==0)return finish(new Error(stderr.trim()||`Roslyn analyser exited with code ${code}.`));
        try{finish(null,JSON.parse(stdout));}catch(error){finish(new Error(`Roslyn analyser returned invalid JSON: ${error.message}`));}
      });
    });
  }

  async pythonToolPath(){
    const relative=["tools","code-map-python","analyze.py"];
    const candidates=[
      ...(process.resourcesPath?[this.path.join(process.resourcesPath,"app.asar.unpacked",...relative)]:[]),
      this.path.join(__dirname,...relative)
    ];
    for(const candidate of candidates)if(await this.exists(candidate))return candidate;
    throw new Error("Python analyser is not bundled. Build the application release again.");
  }

  async scanPython(projectRoot){
    const tool=await this.pythonToolPath();
    return new Promise((resolve,reject)=>{
      const child=this.spawn("python",[tool,"--root",projectRoot],{cwd:projectRoot,windowsHide:true,stdio:["ignore","pipe","pipe"]});
      let stdout="",stderr="",finished=false;
      const timer=setTimeout(()=>finish(new Error("Python analysis timed out after 90 seconds.")),90000);
      const finish=(error,value)=>{
        if(finished)return;finished=true;clearTimeout(timer);
        if(error){try{child.kill();}catch(ignoreError){}};
        error?reject(error):resolve(value);
      };
      child.stdout.on("data",chunk=>{stdout+=chunk;});child.stderr.on("data",chunk=>{stderr+=chunk;});
      child.on("error",error=>finish(new Error(`Python analyser is unavailable: ${error.message}`)));
      child.on("close",code=>{
        if(code!==0)return finish(new Error(stderr.trim()||`Python analyser exited with code ${code}.`));
        try{finish(null,JSON.parse(stdout));}catch(error){finish(new Error(`Python analyser returned invalid JSON: ${error.message}`));}
      });
    });
  }

  paths(projectRoot){
    if(typeof projectRoot!=="string"||!this.path.isAbsolute(projectRoot))throw new Error("Code map project root must be absolute.");
    const directory=this.path.join(projectRoot,"capsules","code-map");
    return {
      directory,
      index:this.path.join(directory,"index.json"),
      layout:this.path.join(directory,"layout.json"),
      links:this.path.join(directory,"links-to-ideas.json"),
      config:this.path.join(directory,"scan-config.json"),
      descriptions:this.path.join(directory,"descriptions.json"),
      revisions:this.path.join(directory,"revisions")
    };
  }

  emptyDescriptions(){
    return {schemaVersion:2,generatedAt:null,modelId:null,reasoningEffort:null,folders:{},files:{},code:{generatedAt:null,modelId:null,reasoningEffort:null,files:{},symbols:{}},jobs:{}};
  }

  normaliseCodeDescriptions(value){
    const source=value&&typeof value==="object"&&!Array.isArray(value)?value:{};
    return {
      generatedAt:typeof source.generatedAt==="string"?source.generatedAt:null,
      modelId:typeof source.modelId==="string"?source.modelId:null,
      reasoningEffort:typeof source.reasoningEffort==="string"?source.reasoningEffort:null,
      files:source.files&&typeof source.files==="object"&&!Array.isArray(source.files)?source.files:{},
      symbols:source.symbols&&typeof source.symbols==="object"&&!Array.isArray(source.symbols)?source.symbols:{}
    };
  }

  async loadDescriptions(projectRoot){
    const target=this.paths(projectRoot).descriptions;
    try{
      const raw=JSON.parse(await this.fs.readFile(target,"utf8"));
      if(!raw||typeof raw!=="object")throw new Error("Invalid descriptions store.");
      return {
        ...this.emptyDescriptions(),
        ...raw,
        folders:raw.folders&&typeof raw.folders==="object"&&!Array.isArray(raw.folders)?raw.folders:{},
        files:raw.files&&typeof raw.files==="object"&&!Array.isArray(raw.files)?raw.files:{},
        code:this.normaliseCodeDescriptions(raw.code),
        jobs:raw.jobs&&typeof raw.jobs==="object"&&!Array.isArray(raw.jobs)?raw.jobs:{}
      };
    }catch(error){
      if(error.code==="ENOENT")return this.emptyDescriptions();
      throw new Error(`Unable to read code descriptions: ${error.message}`);
    }
  }

  async saveDescriptions(projectRoot,descriptions){
    const paths=this.paths(projectRoot);
    await this.fs.mkdir(paths.directory,{recursive:true});
    let codeDescriptions=descriptions?.code;
    if(codeDescriptions===undefined){
      try{codeDescriptions=JSON.parse(await this.fs.readFile(paths.descriptions,"utf8"))?.code;}
      catch(error){if(error.code!=="ENOENT")throw error;}
    }
    const value={
      ...this.emptyDescriptions(),
      ...descriptions,
      schemaVersion:2,
      folders:descriptions?.folders&&typeof descriptions.folders==="object"&&!Array.isArray(descriptions.folders)?descriptions.folders:{},
      files:descriptions?.files&&typeof descriptions.files==="object"&&!Array.isArray(descriptions.files)?descriptions.files:{},
      code:this.normaliseCodeDescriptions(codeDescriptions),
      jobs:descriptions?.jobs&&typeof descriptions.jobs==="object"&&!Array.isArray(descriptions.jobs)?descriptions.jobs:{},
      generatedAt:typeof descriptions?.generatedAt==="string"?descriptions.generatedAt:now()
    };
    const temporary=`${paths.descriptions}.tmp-${process.pid}-${Date.now()}`;
    await this.fs.writeFile(temporary,JSON.stringify(value,null,2),"utf8");
    await this.fs.rename(temporary,paths.descriptions);
    return value;
  }

  async reconcileDescriptions(projectRoot){
    const [stored,tree,mapDocument]=await Promise.all([this.loadDescriptions(projectRoot),this.projectTree(projectRoot),this.load(projectRoot).catch(()=>null)]);
    const directories=new Set(["",...tree.entries.filter(item=>item.type==="directory").map(item=>item.path)]);
    const files=new Set(tree.entries.filter(item=>item.type==="file").map(item=>item.path));
    const folders=Object.fromEntries(Object.entries(stored.folders||{}).filter(([entryPath])=>directories.has(entryPath)));
    const describedFiles=Object.fromEntries(Object.entries(stored.files||{}).filter(([entryPath])=>files.has(entryPath)));
    const codeFiles=Object.fromEntries(Object.entries(stored.code?.files||{}).filter(([entryPath])=>files.has(entryPath)));
    const symbolIds=new Set((mapDocument?.index?.symbols||[]).map(item=>item.id));
    const codeSymbols=Object.fromEntries(Object.entries(stored.code?.symbols||{}).filter(([id,value])=>symbolIds.has(id)&&files.has(value?.filePath)));
    const changed=Object.keys(folders).length!==Object.keys(stored.folders||{}).length||Object.keys(describedFiles).length!==Object.keys(stored.files||{}).length||Object.keys(codeFiles).length!==Object.keys(stored.code?.files||{}).length||Object.keys(codeSymbols).length!==Object.keys(stored.code?.symbols||{}).length;
    return changed?this.saveDescriptions(projectRoot,{...stored,folders,files:describedFiles,code:{...stored.code,files:codeFiles,symbols:codeSymbols}}):stored;
  }

  emptyIndex(projectId=randomUUID()){
    return {
      schemaVersion:SCHEMA_VERSION,
      scannerVersion:SCANNER_VERSION,
      projectId,
      generatedAt:null,
      projectFingerprint:null,
      status:"not-scanned",
      languages:[],
      files:[],
      symbols:[],
      edges:[],
      diagnostics:[]
    };
  }

  emptyLayout(){
    return {
      schemaVersion:SCHEMA_VERSION,
      canvas:{zoom:1,panX:0,panY:0},
      nodes:{},
      groups:{},
      codeMap:{
        mode:"graph",
        expandedIds:["project"],
        expandedByDepth:{"0":"project"},
        expansionPolicy:"single-per-level",
        edgeMode:"structure",
        projection:"structure",
        significanceFilter:"supporting",
        colorMode:"role",
        selectedId:null,
        codeView:"structure",
        focusPath:["project"],
        focusTailCollapsed:false,
        fileFocusPath:[],
        fileFocusTailCollapsed:false,
        callPath:[],
        callDirection:"outgoing",
        dependencyScope:"files",
        dependencyFocus:null,
        dependencyHistory:[],
        representationViewports:{}
      },
      fileExplorer:{expandedDirectories:[],selectedFile:null,search:""},
      folderProjection:{version:6,rootMode:"project",rootPath:"",selectedPath:null,display:"all",grouping:"auto",columns:"auto",expandedGroups:[],viewports:{},nodes:{},containers:{},areas:[]},
      editor:{activeFile:null,detailsWidth:360,detailsCollapsed:false},
      rightPanel:{activeTab:"project"},
      updatedAt:now()
    };
  }
  emptyLinks(){return {schemaVersion:SCHEMA_VERSION,links:[],updatedAt:now()};}
  emptyConfig(){
    return {
      schemaVersion:SCHEMA_VERSION,
      include:["**/*"],
      exclude:[".git/**","node_modules/**","releases/**","dist/**","build/**","out/**","capsules/code-map/**","СИСТЕМА ПАМЯТИ И УПРАВЛЕНИЯ/**","Система памяти и управления/**"],
      languages:[],watch:true,debounceMs:500,updatedAt:now()
    };
  }

  async exists(file){try{await this.fs.access(file);return true;}catch(error){return false;}}
  async writeJsonAtomic(file,value){
    const temporary=`${file}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`;
    await this.fs.mkdir(this.path.dirname(file),{recursive:true});
    await this.fs.writeFile(temporary,`${JSON.stringify(value,null,2)}\n`,"utf8");
    await this.fs.rename(temporary,file);
  }
  async readJson(file){return JSON.parse(await this.fs.readFile(file,"utf8"));}

  async status(projectRoot){
    const paths=this.paths(projectRoot);
    if(!await this.exists(paths.index))return {exists:false,status:"not-created",paths};
    try{
      const index=await this.readJson(paths.index);
      return {exists:true,status:index.status||"unknown",projectId:index.projectId||null,generatedAt:index.generatedAt||null,files:Array.isArray(index.files)?index.files.length:0,symbols:Array.isArray(index.symbols)?index.symbols.length:0,diagnostics:Array.isArray(index.diagnostics)?index.diagnostics.length:0,paths};
    }catch(error){return {exists:true,status:"invalid",error:error.message,paths};}
  }

  async ensure(projectRoot){
    const paths=this.paths(projectRoot);
    await this.fs.mkdir(paths.directory,{recursive:true});
    let index;
    if(await this.exists(paths.index))index=await this.readJson(paths.index);
    else{index=this.emptyIndex();await this.writeJsonAtomic(paths.index,index);}
    for(const [file,value] of [[paths.layout,this.emptyLayout()],[paths.links,this.emptyLinks()],[paths.config,this.emptyConfig()]]){
      if(!await this.exists(file))await this.writeJsonAtomic(file,value);
    }
    return {paths,index};
  }

  async load(projectRoot){
    const {paths}=await this.ensure(projectRoot);
    const [index,layout,links,config]=await Promise.all([this.readJson(paths.index),this.readJson(paths.layout),this.readJson(paths.links),this.readJson(paths.config)]);
    return {projectRoot,index,layout,links,config,paths};
  }

  async saveIndex(projectRoot,index){
    const {paths}=await this.ensure(projectRoot);
    const value={...index,schemaVersion:SCHEMA_VERSION,scannerVersion:SCANNER_VERSION};
    await this.writeJsonAtomic(paths.index,value);
    return value;
  }

  async saveLayout(projectRoot,layout){
    const {paths}=await this.ensure(projectRoot);
    if(!layout||typeof layout!=="object"||Array.isArray(layout))throw new Error("Code map layout must be an object.");
    const sourceNodes=layout.nodes&&typeof layout.nodes==="object"&&!Array.isArray(layout.nodes)?layout.nodes:{};
    const nodes={};
    for(const [id,value] of Object.entries(sourceNodes)){
      if(typeof id!=="string"||!value||typeof value!=="object")continue;
      const x=Number(value.x),y=Number(value.y);
      if(!Number.isFinite(x)||!Number.isFinite(y))continue;
      nodes[id]={x:Math.round(x),y:Math.round(y),pinned:Boolean(value.pinned)};
    }
    const rawCodeMap=layout.codeMap&&typeof layout.codeMap==="object"?layout.codeMap:{};
    const edgeMode=["structure","selected","all"].includes(rawCodeMap.edgeMode)?rawCodeMap.edgeMode:"structure";
    const projection=["structure","folders"].includes(rawCodeMap.projection)?rawCodeMap.projection:"structure";
    const mode=["graph","files"].includes(rawCodeMap.mode)?rawCodeMap.mode:"graph";
    const expansionPolicy=["single-per-level","multiple"].includes(rawCodeMap.expansionPolicy)?rawCodeMap.expansionPolicy:"single-per-level";
    const significanceFilter=["primary","supporting","all"].includes(rawCodeMap.significanceFilter)?rawCodeMap.significanceFilter:"supporting";
    const colorMode=["role","kind","file","none"].includes(rawCodeMap.colorMode)?rawCodeMap.colorMode:"role";
    const codeView=["structure","file","calls","dependencies","impact","cycles"].includes(rawCodeMap.codeView)?rawCodeMap.codeView:"structure";
    const focusPath=Array.isArray(rawCodeMap.focusPath)?rawCodeMap.focusPath.filter(id=>typeof id==="string").slice(0,100):["project"];
    const fileFocusPath=Array.isArray(rawCodeMap.fileFocusPath)?rawCodeMap.fileFocusPath.filter(id=>typeof id==="string").slice(0,100):[];
    const callPath=Array.isArray(rawCodeMap.callPath)?rawCodeMap.callPath.filter(id=>typeof id==="string").slice(0,100):[];
    const callDirection=["outgoing","incoming","both"].includes(rawCodeMap.callDirection)?rawCodeMap.callDirection:"outgoing";
    const dependencyScope=["files","folders","modules"].includes(rawCodeMap.dependencyScope)?rawCodeMap.dependencyScope:"files";
    const dependencyHistory=Array.isArray(rawCodeMap.dependencyHistory)?rawCodeMap.dependencyHistory.filter(id=>typeof id==="string").slice(-100):[];
    const representationViewports={};
    if(rawCodeMap.representationViewports&&typeof rawCodeMap.representationViewports==="object"&&!Array.isArray(rawCodeMap.representationViewports)){
      for(const view of ["structure","file","calls","dependencies","impact","cycles"]){
        const source=rawCodeMap.representationViewports[view];if(!source||typeof source!=="object")continue;
        const zoom=Number(source.zoom),panX=Number(source.panX),panY=Number(source.panY);
        if([zoom,panX,panY].every(Number.isFinite))representationViewports[view]={zoom:Math.max(.2,Math.min(2,zoom)),panX:Math.round(panX),panY:Math.round(panY)};
      }
    }
    const expandedIds=Array.isArray(rawCodeMap.expandedIds)?[...new Set(rawCodeMap.expandedIds.filter(id=>typeof id==="string"))].slice(0,10000):["project"];
    const expandedByDepth={};
    if(rawCodeMap.expandedByDepth&&typeof rawCodeMap.expandedByDepth==="object"&&!Array.isArray(rawCodeMap.expandedByDepth)){
      for(const [depth,id] of Object.entries(rawCodeMap.expandedByDepth)){
        if(!/^\d+$/.test(depth)||typeof id!=="string")continue;
        expandedByDepth[depth]=id;
      }
    }
    const rawExplorer=layout.fileExplorer&&typeof layout.fileExplorer==="object"?layout.fileExplorer:{};
    const rawFolderProjection=layout.folderProjection&&typeof layout.folderProjection==="object"?layout.folderProjection:{};
    const rawEditor=layout.editor&&typeof layout.editor==="object"?layout.editor:{};
    const rawRightPanel=layout.rightPanel&&typeof layout.rightPanel==="object"?layout.rightPanel:{};
    const canvas=layout.canvas&&typeof layout.canvas==="object"?layout.canvas:{};
    const containers={};
    if(rawFolderProjection.containers&&typeof rawFolderProjection.containers==="object"&&!Array.isArray(rawFolderProjection.containers)){
      for(const [rawKey,rawContainer] of Object.entries(rawFolderProjection.containers).slice(0,1000)){
        const key=typeof rawKey==="string"?slash(rawKey).replace(/^\/+|\/+$/g,""):"";
        if(!key||key.includes("..")||!rawContainer||typeof rawContainer!=="object")continue;
        const x=Number(rawContainer.x),y=Number(rawContainer.y),width=Number(rawContainer.width),height=Number(rawContainer.height);
        if(![x,y,width,height].every(Number.isFinite))continue;
        containers[key]={x:Math.round(x),y:Math.round(y),width:Math.max(520,Math.min(6000,Math.round(width))),height:Math.max(310,Math.min(6000,Math.round(height))),columns:folderColumns(rawContainer.columns)};
      }
    }
    const areas=[];
    if(Array.isArray(rawFolderProjection.areas)){
      for(const rawArea of rawFolderProjection.areas.slice(0,100)){
        if(!rawArea||typeof rawArea!=="object")continue;
        const id=typeof rawArea.id==="string"&&/^[a-zA-Z0-9_-]{1,100}$/.test(rawArea.id)?rawArea.id:"";
        const areaPath=typeof rawArea.path==="string"&&!rawArea.path.includes("..")?slash(rawArea.path).replace(/^\/+|\/+$/g,""):"";
        const x=Number(rawArea.x),y=Number(rawArea.y),width=Number(rawArea.width),height=Number(rawArea.height);
        if(!id||!areaPath||![x,y,width,height].every(Number.isFinite)||areas.some(area=>area.id===id||area.path===areaPath))continue;
        areas.push({id,path:areaPath,x:Math.round(x),y:Math.round(y),width:Math.max(520,Math.min(6000,Math.round(width))),height:Math.max(310,Math.min(6000,Math.round(height))),columns:folderColumns(rawArea.columns)});
      }
    }
    const value={
      ...this.emptyLayout(),
      canvas:{zoom:Number.isFinite(Number(canvas.zoom))?Number(canvas.zoom):1,panX:Number.isFinite(Number(canvas.panX))?Number(canvas.panX):0,panY:Number.isFinite(Number(canvas.panY))?Number(canvas.panY):0},
      nodes,
      groups:layout.groups&&typeof layout.groups==="object"&&!Array.isArray(layout.groups)?layout.groups:{},
      codeMap:{
        mode,
        expandedIds:expandedIds.includes("project")?expandedIds:["project",...expandedIds],
        expandedByDepth:Object.keys(expandedByDepth).length?expandedByDepth:{"0":"project"},
        expansionPolicy,
        edgeMode,
        projection,
        significanceFilter,
        colorMode,
        selectedId:typeof rawCodeMap.selectedId==="string"?rawCodeMap.selectedId:null,
        codeView,
        focusPath:focusPath.length?focusPath:["project"],
        focusTailCollapsed:Boolean(rawCodeMap.focusTailCollapsed),
        fileFocusPath,
        fileFocusTailCollapsed:Boolean(rawCodeMap.fileFocusTailCollapsed),
        callPath,
        callDirection,
        dependencyScope,
        dependencyFocus:typeof rawCodeMap.dependencyFocus==="string"?rawCodeMap.dependencyFocus:null,
        dependencyHistory,
        representationViewports
      },
      fileExplorer:{
        expandedDirectories:Array.isArray(rawExplorer.expandedDirectories)?[...new Set(rawExplorer.expandedDirectories.filter(item=>typeof item==="string"))].slice(0,5000):[],
        selectedFile:typeof rawExplorer.selectedFile==="string"?rawExplorer.selectedFile:null,
        search:typeof rawExplorer.search==="string"?rawExplorer.search.slice(0,500):""
      },
      // This state describes a visual projection of the already-safe project
      // tree.  It never stores absolute paths or file contents.
      folderProjection:{
        version:6,
        rootMode:rawFolderProjection.rootMode==="folder"?"folder":"project",
        rootPath:typeof rawFolderProjection.rootPath==="string"&&!rawFolderProjection.rootPath.includes("..")?slash(rawFolderProjection.rootPath).replace(/^\/+|\/+$/g,""):"",
        selectedPath:typeof rawFolderProjection.selectedPath==="string"&&!rawFolderProjection.selectedPath.includes("..")?slash(rawFolderProjection.selectedPath).replace(/^\/+/,""):null,
        display:["all","folders","code","document","image","media","other","key-files"].includes(rawFolderProjection.display)?rawFolderProjection.display:"all",
        grouping:["auto","none"].includes(rawFolderProjection.grouping)?rawFolderProjection.grouping:"auto",
        columns:folderColumns(rawFolderProjection.columns),
        expandedGroups:Array.isArray(rawFolderProjection.expandedGroups)?[...new Set(rawFolderProjection.expandedGroups.filter(item=>typeof item==="string"&&item.length<1000))].slice(0,1000):[],
        viewports:rawFolderProjection.viewports&&typeof rawFolderProjection.viewports==="object"&&!Array.isArray(rawFolderProjection.viewports)?rawFolderProjection.viewports:{},
        nodes:rawFolderProjection.nodes&&typeof rawFolderProjection.nodes==="object"&&!Array.isArray(rawFolderProjection.nodes)?rawFolderProjection.nodes:{},
        containers,
        areas
      },
      editor:{
        activeFile:typeof rawEditor.activeFile==="string"?rawEditor.activeFile:null,
        detailsWidth:Number.isFinite(Number(rawEditor.detailsWidth))?Math.max(250,Math.min(1600,Number(rawEditor.detailsWidth))):360,
        detailsCollapsed:Boolean(rawEditor.detailsCollapsed)
      },
      rightPanel:{activeTab:["project","details","relations","run"].includes(rawRightPanel.activeTab)?rawRightPanel.activeTab:"project"},
      updatedAt:now()
    };
    await this.writeJsonAtomic(paths.layout,value);
    return value;
  }

  shouldIgnoreDirectory(relativeDirectory){
    const parts=slash(relativeDirectory).split("/").filter(Boolean);
    return parts.includes("capsules")&&parts.includes("code-map")||parts.some(part=>IGNORED_DIRECTORIES.has(part)||IGNORED_PROJECT_ROOTS.has(part));
  }

  // This is deliberately not a second source-code index.  It only provides
  // the safe navigation topology for the right-hand project tree; symbols and
  // relations still come exclusively from scan().
  async projectTree(projectRoot){
    const root=this.path.resolve(projectRoot);
    const entries=[],directories=[root],files=[];
    // Directory reads and file stats are bounded batches.  This keeps large
    // projects responsive without creating an unbounded Promise per file.
    for(let offset=0;offset<directories.length;){
      const batch=directories.slice(offset,offset+24);offset+=batch.length;
      const listings=await Promise.all(batch.map(async directory=>({directory,children:await this.fs.readdir(directory,{withFileTypes:true})})));
      for(const {directory,children} of listings)for(const child of children){
        if(child.isSymbolicLink())continue;
        const fullPath=this.path.join(directory,child.name),relativePath=slash(this.path.relative(root,fullPath));
        if(child.isDirectory()){
          if(this.shouldIgnoreDirectory(relativePath))continue;
          entries.push({path:relativePath,name:child.name,type:"directory"});directories.push(fullPath);continue;
        }
        if(child.isFile())files.push({fullPath,relativePath,name:child.name});
      }
    }
    for(let offset=0;offset<files.length;offset+=128){
      entries.push(...await Promise.all(files.slice(offset,offset+128).map(async file=>{
        const extension=this.path.extname(file.name).toLowerCase();let stat=null;
        try{stat=await this.fs.stat(file.fullPath);}catch(error){stat=null;}
        return {path:file.relativePath,name:file.name,type:"file",extension,size:Number(stat?.size)||0,mtimeMs:Number(stat?.mtimeMs)||0,language:SOURCE_EXTENSIONS.has(extension)?languageForExtension(extension):null,supported:SOURCE_EXTENSIONS.has(extension)};
      })));
    }
    entries.sort((left,right)=>left.path.localeCompare(right.path,undefined,{numeric:true,sensitivity:"base"}));
    return {rootName:this.path.basename(root)||root,entries};
  }

  async sourceFiles(projectRoot){
    const result=[];
    const visit=async directory=>{
      const relative=slash(this.path.relative(projectRoot,directory));
      if(relative&&this.shouldIgnoreDirectory(relative))return;
      const entries=await this.fs.readdir(directory,{withFileTypes:true});
      for(const entry of entries){
        if(entry.isSymbolicLink())continue;
        const full=this.path.join(directory,entry.name);
        if(entry.isDirectory()){await visit(full);continue;}
        if(!entry.isFile())continue;
        const extension=this.path.extname(entry.name).toLowerCase();
        if(!SOURCE_EXTENSIONS.has(extension))continue;
        result.push({absolutePath:full,relativePath:slash(this.path.relative(projectRoot,full)),extension,language:languageForExtension(extension)});
      }
    };
    await visit(projectRoot);
    return result.sort((a,b)=>a.relativePath.localeCompare(b.relativePath));
  }

  analyzeFile(file,text){
    const sourceFile=ts.createSourceFile(file.relativePath,text,ts.ScriptTarget.Latest,true,scriptKind(file.extension));
    const symbols=[];
    const imports=[];
    const exports=[];
    const calls=[];
    const fileId=`file:${file.relativePath}`;
    const symbolsById=new Map();
    const idCounts=new Map();
    const addSymbol=(node,kind,name,{parentId=null,exported=false,exportName=null,parameters=[]}={})=>{
      const position=sourcePosition(sourceFile,node);
      const parent=symbolsById.get(parentId);
      const qualifiedName=parent?.qualifiedName?`${parent.qualifiedName}.${name}`:name;
      const baseId=stableSymbolBase(file.language,file.relativePath,qualifiedName,kind,parameters);
      const duplicate=idCounts.get(baseId)||0;
      idCounts.set(baseId,duplicate+1);
      const id=duplicate?`${baseId}~${duplicate+1}`:baseId;
      const record={id,kind,name,qualifiedName,parentId,fileId,filePath:file.relativePath,language:file.language,exported,exportName:exportName||null,parameters,signature:normalSignature(sourceFile,node),...position};
      symbols.push(record);
      symbolsById.set(id,record);
      if(exported)exports.push({name:exportName||name,symbolId:id});
      return record;
    };
    const recordCalls=(node,sourceId)=>{
      const visit=child=>{
        if(ts.isFunctionLike(child)&&child!==node)return;
        if(ts.isCallExpression(child)){
          let name=null;
          if(ts.isIdentifier(child.expression))name=child.expression.text;
          else if(ts.isPropertyAccessExpression(child.expression))name=child.expression.name.text;
          if(name)calls.push({sourceId,name,line:sourcePosition(sourceFile,child).startLine});
        }
        ts.forEachChild(child,visit);
      };
      ts.forEachChild(node,visit);
    };
    const visit=(node,parentId=null,parentExported=false)=>{
      if(ts.isImportDeclaration(node)&&ts.isStringLiteral(node.moduleSpecifier)){
        const bindings=[];
        const clause=node.importClause;
        if(clause?.name)bindings.push({local:clause.name.text,imported:"default"});
        const named=clause?.namedBindings;
        if(named&&ts.isNamedImports(named))for(const item of named.elements)bindings.push({local:item.name.text,imported:item.propertyName?.text||item.name.text});
        if(named&&ts.isNamespaceImport(named))bindings.push({local:named.name.text,imported:"*"});
        imports.push({specifier:node.moduleSpecifier.text,bindings,line:sourcePosition(sourceFile,node).startLine});
      }
      if(ts.isExportDeclaration(node)&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier))imports.push({specifier:node.moduleSpecifier.text,bindings:[],line:sourcePosition(sourceFile,node).startLine,reExport:true});
      if(ts.isFunctionDeclaration(node)){
        const exported=modifier(node,ts.SyntaxKind.ExportKeyword)||parentExported;
        const name=nodeName(node,sourceFile,modifier(node,ts.SyntaxKind.DefaultKeyword)?"default":undefined);
        const symbol=addSymbol(node,"function",name,{parentId,exported,exportName:modifier(node,ts.SyntaxKind.DefaultKeyword)?"default":name,parameters:functionParameters(sourceFile,node)});
        recordCalls(node,symbol.id);return;
      }
      if(ts.isClassDeclaration(node)||ts.isInterfaceDeclaration(node)){
        const exported=modifier(node,ts.SyntaxKind.ExportKeyword)||parentExported;
        const name=nodeName(node,sourceFile,modifier(node,ts.SyntaxKind.DefaultKeyword)?"default":undefined);
        const symbol=addSymbol(node,ts.isClassDeclaration(node)?"class":"interface",name,{parentId,exported,exportName:modifier(node,ts.SyntaxKind.DefaultKeyword)?"default":name});
        ts.forEachChild(node,child=>visit(child,symbol.id,exported));return;
      }
      if(ts.isMethodDeclaration(node)||ts.isMethodSignature(node)){
        const name=nodeName(node,sourceFile);
        const symbol=addSymbol(node,"method",name,{parentId,exported:false,parameters:functionParameters(sourceFile,node)});
        if(ts.isMethodDeclaration(node))recordCalls(node,symbol.id);
        return;
      }
      if(ts.isVariableStatement(node)){
        const exported=modifier(node,ts.SyntaxKind.ExportKeyword)||parentExported;
        for(const declaration of node.declarationList.declarations){
          if(!ts.isIdentifier(declaration.name))continue;
          const init=declaration.initializer;
          if(init&&(ts.isArrowFunction(init)||ts.isFunctionExpression(init))){
            const symbol=addSymbol(declaration,"function",declaration.name.text,{parentId,exported,exportName:declaration.name.text,parameters:functionParameters(sourceFile,init)});
            recordCalls(init,symbol.id);
          }else addSymbol(declaration,"variable",declaration.name.text,{parentId,exported,exportName:declaration.name.text});
        }
        return;
      }
      ts.forEachChild(node,child=>visit(child,parentId,parentExported));
    };
    ts.forEachChild(sourceFile,visit);
    const diagnostics=(sourceFile.parseDiagnostics||[]).map(diagnostic=>{
      const position=typeof diagnostic.start==="number"?sourceFile.getLineAndCharacterOfPosition(diagnostic.start):{line:0,character:0};
      return {filePath:file.relativePath,line:position.line+1,column:position.character+1,category:"syntax",message:ts.flattenDiagnosticMessageText(diagnostic.messageText," ")};
    });
    return {fileId,sourceFile,symbols,imports,exports,calls,diagnostics};
  }

  resolveRelativeModule(relativePath,specifier,filesByPath){
    const target=relativeTargetPath(relativePath,specifier);
    if(!target)return null;
    const candidates=[target,...[".js",".jsx",".mjs",".cjs",".ts",".tsx",".mts",".cts"].map(ext=>`${target}${ext}`),...[".js",".jsx",".mjs",".cjs",".ts",".tsx",".mts",".cts"].map(ext=>`${target}/index${ext}`)];
    return candidates.find(candidate=>filesByPath.has(candidate))||null;
  }

  async scan(projectRoot){
    const loaded=await this.load(projectRoot);
    const discovered=await this.sourceFiles(projectRoot);
    const hasCSharp=discovered.some(file=>file.language==="csharp");
    const hasPython=discovered.some(file=>file.language==="python");
    const csharp=hasCSharp?await this.scanCSharp(projectRoot):{files:[],symbols:[],edges:[],diagnostics:[]};
    const python=hasPython?await this.scanPython(projectRoot):{files:[],symbols:[],edges:[],diagnostics:[]};
    const files=[...csharp.files,...python.files];
    const symbols=[...csharp.symbols,...python.symbols];
    const diagnostics=[...csharp.diagnostics,...python.diagnostics];
    const nativeEdges=[...csharp.edges,...python.edges];
    const analyses=[];
    const sourceByPath=new Map();
    for(const file of discovered){
      if(file.language==="csharp"||file.language==="python")continue;
      try{
        const [text,stat]=await Promise.all([this.fs.readFile(file.absolutePath,"utf8"),this.fs.stat(file.absolutePath)]);
        sourceByPath.set(file.relativePath,text);
        const analysis=this.analyzeFile(file,text);
        const sourceHash=hash(text);
        analyses.push({...analysis,file,text,sourceHash});
        symbols.push({id:analysis.fileId,kind:"file",name:this.path.basename(file.relativePath),qualifiedName:file.relativePath,filePath:file.relativePath,language:file.language,parentId:null,exported:false,exportName:null,parameters:[],signature:file.relativePath,start:0,end:text.length,startLine:1,startColumn:1,endLine:text.split("\n").length,endColumn:1});
        symbols.push(...analysis.symbols);
        diagnostics.push(...analysis.diagnostics);
        files.push({id:analysis.fileId,path:file.relativePath,language:file.language,size:stat.size,mtimeMs:Math.round(stat.mtimeMs),hash:sourceHash,symbolIds:[analysis.fileId,...analysis.symbols.map(item=>item.id)],imports:analysis.imports.map(item=>item.specifier),exports:analysis.exports.map(item=>item.name)});
      }catch(error){diagnostics.push({filePath:file.relativePath,line:0,column:0,category:"read",message:error.message});}
    }
    const filesByPath=new Map(files.map(file=>[file.path,file]));
    const edges=[...nativeEdges];
    const byFile=new Map();
    for(const symbol of symbols){if(!byFile.has(symbol.fileId))byFile.set(symbol.fileId,[]);byFile.get(symbol.fileId).push(symbol);if(symbol.parentId)edges.push({type:"contains",from:symbol.parentId,to:symbol.id,confidence:"high"});}
    const exportsByFile=new Map();
    for(const analysis of analyses)exportsByFile.set(analysis.fileId,new Map(analysis.exports.map(item=>[item.name,item.symbolId])));
    for(const analysis of analyses){
      const importedCallTargets=new Map();
      for(const imported of analysis.imports){
        const targetPath=this.resolveRelativeModule(analysis.file.relativePath,imported.specifier,filesByPath);
        if(targetPath){
          const targetFile=filesByPath.get(targetPath);edges.push({type:imported.reExport?"re-exports":"imports",from:analysis.fileId,to:targetFile.id,confidence:"high",specifier:imported.specifier,line:imported.line});
          const targetExports=exportsByFile.get(targetFile.id)||new Map();
          for(const binding of imported.bindings||[]){const targetId=targetExports.get(binding.imported);if(targetId)importedCallTargets.set(binding.local,targetId);}
        }
        else edges.push({type:imported.reExport?"re-exports":"imports",from:analysis.fileId,to:`external:${imported.specifier}`,confidence:"external",specifier:imported.specifier,line:imported.line});
      }
      for(const exported of analysis.exports)edges.push({type:"exports",from:analysis.fileId,to:exported.symbolId,confidence:"high",name:exported.name});
      const localSymbols=byFile.get(analysis.fileId)||[];
      const functionsByName=new Map();
      for(const symbol of localSymbols.filter(item=>["function","method"].includes(item.kind))){if(!functionsByName.has(symbol.name))functionsByName.set(symbol.name,[]);functionsByName.get(symbol.name).push(symbol);}
      for(const call of analysis.calls){
        const candidates=functionsByName.get(call.name)||[];
        if(candidates.length===1)edges.push({type:"calls",from:call.sourceId,to:candidates[0].id,confidence:"high",line:call.line});
        else if(!candidates.length&&importedCallTargets.has(call.name))edges.push({type:"calls",from:call.sourceId,to:importedCallTargets.get(call.name),confidence:"high",line:call.line,crossFile:true});
      }
    }
    const nativeFiles=files.filter(file=>file.language==="python"||file.language==="csharp"),namespaceFiles=new Map();
    for(const symbol of symbols.filter(item=>item.kind==="namespace")){
      const name=String(symbol.qualifiedName||symbol.name||"");if(!name)continue;
      if(!namespaceFiles.has(name))namespaceFiles.set(name,new Set());namespaceFiles.get(name).add(symbol.fileId);
    }
    const resolveNativeImport=(file,specifier)=>{
      const spec=String(specifier||"").trim();if(!spec)return [];
      if(file.language==="python"){
        const target=spec.replace(/^\.+/,"").replace(/\./g,"/"),candidates=[`${target}.py`,`${target}/__init__.py`];
        return candidates.map(path=>filesByPath.get(path)?.id).filter(Boolean);
      }
      const exact=namespaceFiles.get(spec);if(exact?.size)return [...exact];
      const nested=[...namespaceFiles.entries()].filter(([name])=>name.startsWith(`${spec}.`)).flatMap(([,ids])=>[...ids]);return [...new Set(nested)];
    };
    for(const file of nativeFiles){
      for(const specifier of file.imports||[]){
        const targets=resolveNativeImport(file,specifier).filter(id=>id!==file.id);
        if(targets.length)for(const target of targets)edges.push({type:"imports",from:file.id,to:target,confidence:"high",specifier});
        else edges.push({type:"imports",from:file.id,to:`external:${specifier}`,confidence:"external",specifier});
      }
    }
    for(const file of discovered){
      if(sourceByPath.has(file.relativePath))continue;
      try{sourceByPath.set(file.relativePath,await this.fs.readFile(file.absolutePath,"utf8"));}catch(error){}
    }
    const outgoingCalls=new Map();
    for(const edge of edges.filter(item=>item.type==="calls"))outgoingCalls.set(edge.from,(outgoingCalls.get(edge.from)||0)+1);
    const enrichedSymbols=symbols.map(symbol=>{
      const fileText=sourceByPath.get(symbol.filePath)||"";
      const source=fileText.slice(Number(symbol.start)||0,Number(symbol.end)||fileText.length);
      return enrichSymbol(symbol,source,outgoingCalls.get(symbol.id)||0);
    });
    const index={...loaded.index,schemaVersion:SCHEMA_VERSION,scannerVersion:SCANNER_VERSION,status:"ready",generatedAt:now(),projectFingerprint:hash(files.map(file=>`${file.path}:${file.hash}`).join("\n")),languages:[...new Set(files.map(file=>file.language))].sort(),files,symbols:enrichedSymbols,edges,diagnostics};
    await this.saveIndex(projectRoot,index);
    return index;
  }

  resolveSourcePath(projectRoot,relativePath){
    if(typeof relativePath!=="string"||!relativePath.trim())throw new Error("Не указан путь исходного файла.");
    const normalized=slash(relativePath).replace(/^\.\/+/,"");
    if(this.path.isAbsolute(relativePath)||normalized.split("/").includes(".."))throw new Error("Недопустимый путь исходного файла.");
    const extension=this.path.extname(normalized).toLowerCase();
    if(!SOURCE_EXTENSIONS.has(extension))throw new Error("Редактирование этого типа файла картой кода не разрешено.");
    const root=this.path.resolve(projectRoot);
    const target=this.path.resolve(root,...normalized.split("/"));
    const inside=target.startsWith(`${root}${this.path.sep}`);
    if(!inside||this.shouldIgnoreDirectory(this.path.dirname(normalized)))throw new Error("Исходный файл находится вне разрешённой области проекта.");
    return {relativePath:normalized,target,extension,language:languageForExtension(extension)};
  }

  resolveProjectFilePath(projectRoot,relativePath){
    if(typeof relativePath!=="string"||!relativePath.trim())throw new Error("Не указан путь файла проекта.");
    const normalized=slash(relativePath).replace(/^\.\/+/,"");
    if(this.path.isAbsolute(relativePath)||normalized.split("/").includes(".."))throw new Error("Недопустимый путь файла проекта.");
    const root=this.path.resolve(projectRoot);
    const target=this.path.resolve(root,...normalized.split("/"));
    if(!target.startsWith(`${root}${this.path.sep}`)||this.shouldIgnoreDirectory(this.path.dirname(normalized)))throw new Error("Файл находится вне разрешённой области проекта.");
    const extension=this.path.extname(normalized).toLowerCase();
    return {relativePath:normalized,target,extension,language:SOURCE_EXTENSIONS.has(extension)?languageForExtension(extension):this.previewLanguage(extension)};
  }

  resolveProjectDirectoryPath(projectRoot,relativePath=""){
    if(typeof relativePath!=="string")throw new Error("Недопустимый путь папки проекта.");
    const normalized=slash(relativePath).replace(/^\.\/+/,"").replace(/^\/+|\/+$/g,"");
    if(this.path.isAbsolute(relativePath)||normalized.split("/").includes(".."))throw new Error("Недопустимый путь папки проекта.");
    const root=this.path.resolve(projectRoot);
    const target=normalized?this.path.resolve(root,...normalized.split("/")):root;
    if(target!==root&&!target.startsWith(`${root}${this.path.sep}`))throw new Error("Папка находится вне выбранного проекта.");
    if(normalized&&(this.shouldIgnoreDirectory(normalized)||normalized==="capsules"||normalized.startsWith("capsules/")))throw new Error("Создание объектов в служебной папке приложения запрещено.");
    return {relativePath:normalized,target,root};
  }

  validateProjectItemName(name){
    if(typeof name!=="string")throw new Error("Введите имя нового объекта.");
    const normalized=name.trim();
    if(!normalized||normalized==="."||normalized==="..")throw new Error("Введите корректное имя нового объекта.");
    if(normalized.length>255)throw new Error("Имя не должно быть длиннее 255 символов.");
    if(/[\x00-\x1f<>:"/\\|?*]/.test(normalized))throw new Error("Имя содержит запрещённые символы.");
    if(/[. ]$/.test(normalized))throw new Error("Имя не может заканчиваться точкой или пробелом.");
    const base=normalized.split(".")[0].toUpperCase();
    if(/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(base))throw new Error("Это имя зарезервировано Windows.");
    return normalized;
  }

  async createProjectItem(projectRoot,{parentPath="",name,kind}={}){
    const itemKind=kind==="folder"?"folder":kind==="file"?"file":null;
    if(!itemKind)throw new Error("Неизвестный тип создаваемого объекта.");
    const parent=this.resolveProjectDirectoryPath(projectRoot,parentPath);
    const safeName=this.validateProjectItemName(name);
    const parentStat=await this.fs.stat(parent.target);
    if(!parentStat.isDirectory())throw new Error("Выбранный родительский путь не является папкой.");
    const [realRoot,realParent]=await Promise.all([this.fs.realpath(parent.root),this.fs.realpath(parent.target)]);
    if(realParent!==realRoot&&!realParent.startsWith(`${realRoot}${this.path.sep}`))throw new Error("Папка находится вне выбранного проекта.");
    const relativePath=parent.relativePath?`${parent.relativePath}/${safeName}`:safeName;
    if(itemKind==="folder"&&(this.shouldIgnoreDirectory(relativePath)||relativePath==="capsules"||relativePath.startsWith("capsules/")))throw new Error("Нельзя создавать служебную папку через карту проекта.");
    const target=this.path.join(parent.target,safeName);
    try{
      if(itemKind==="folder")await this.fs.mkdir(target,{recursive:false});
      else await this.fs.writeFile(target,"",{encoding:"utf8",flag:"wx"});
    }catch(error){
      if(error?.code==="EEXIST")throw new Error(`Объект «${safeName}» уже существует.`);
      throw error;
    }
    return {ok:true,kind:itemKind,parentPath:parent.relativePath,relativePath:slash(relativePath),name:safeName};
  }

  async moveProjectItem(projectRoot,{sourcePath,destinationDirectory="",kind}={}){
    const source=this.resolveProjectFilePath(projectRoot,sourcePath);
    if(source.relativePath==="capsules"||source.relativePath.startsWith("capsules/")||this.shouldIgnoreDirectory(source.relativePath))throw new Error("Служебные данные приложения нельзя перемещать.");
    const destination=this.resolveProjectDirectoryPath(projectRoot,destinationDirectory);
    const sourceName=this.path.basename(source.relativePath);
    const relativePath=destination.relativePath?`${destination.relativePath}/${sourceName}`:sourceName;
    const target=this.path.join(destination.target,sourceName);
    const sameTarget=process.platform==="win32"
      ?source.target.toLowerCase()===target.toLowerCase()
      :source.target===target;
    const [sourceStat,destinationStat,realRoot,realSource,realSourceParent,realDestination]=await Promise.all([
      this.fs.lstat(source.target),
      this.fs.stat(destination.target),
      this.fs.realpath(destination.root),
      this.fs.realpath(source.target),
      this.fs.realpath(this.path.dirname(source.target)),
      this.fs.realpath(destination.target)
    ]);
    if(sourceStat.isSymbolicLink()||(!sourceStat.isFile()&&!sourceStat.isDirectory()))throw new Error("Перемещать можно только обычные файлы и папки проекта.");
    const detectedKind=sourceStat.isDirectory()?"folder":"file";
    if(kind&&kind!==detectedKind)throw new Error("Тип перемещаемого объекта не совпадает с объектом на диске.");
    if(!destinationStat.isDirectory())throw new Error("Папка назначения больше не существует.");
    if(realSourceParent!==realRoot&&!realSourceParent.startsWith(`${realRoot}${this.path.sep}`))throw new Error("Исходный объект находится вне выбранного проекта.");
    if(realDestination!==realRoot&&!realDestination.startsWith(`${realRoot}${this.path.sep}`))throw new Error("Папка назначения находится вне выбранного проекта.");
    if(detectedKind==="folder"&&(realDestination===realSource||realDestination.startsWith(`${realSource}${this.path.sep}`)))throw new Error("Папку нельзя переместить внутрь самой себя или своей вложенной папки.");
    if(sameTarget)return {ok:true,moved:false,kind:detectedKind,sourcePath:source.relativePath,destinationDirectory:destination.relativePath,relativePath:source.relativePath,name:sourceName};
    if(await this.exists(target))throw new Error(`В папке назначения уже существует «${sourceName}».`);
    await this.fs.rename(source.target,target);
    return {ok:true,moved:true,kind:detectedKind,sourcePath:source.relativePath,destinationDirectory:destination.relativePath,relativePath:slash(relativePath),name:sourceName};
  }

  async moveProjectFile(projectRoot,request={}){
    return this.moveProjectItem(projectRoot,{...request,kind:"file"});
  }

  previewLanguage(extension){
    return ({".md":"markdown",".markdown":"markdown",".json":"json",".jsonc":"json",".yml":"yaml",".yaml":"yaml",".xml":"xml",".html":"html",".htm":"html",".css":"css",".scss":"scss",".sql":"sql",".ps1":"powershell",".bat":"bat",".cmd":"bat",".sh":"shell",".csv":"plaintext",".tsv":"plaintext"})[extension]||"plaintext";
  }

  isTextPreview(extension,buffer){
    if(SOURCE_EXTENSIONS.has(extension)||TEXT_PREVIEW_EXTENSIONS.has(extension))return true;
    const sample=buffer.subarray(0,Math.min(buffer.length,8192));
    return !sample.includes(0) && !/\uFFFD{3,}/.test(sample.toString("utf8"));
  }

  async readProjectFile(projectRoot,relativePath){
    const resolved=this.resolveProjectFilePath(projectRoot,relativePath);
    const stat=await this.fs.stat(resolved.target);
    if(!stat.isFile())throw new Error("Выбранный путь не является файлом.");
    if(stat.size>MAX_PREVIEW_FILE_SIZE)throw new Error(`Файл больше допустимых ${Math.round(MAX_PREVIEW_FILE_SIZE/1024/1024)} МБ для встроенного просмотра.`);
    const buffer=await this.fs.readFile(resolved.target);
    const base={relativePath:resolved.relativePath,absolutePath:resolved.target,extension:resolved.extension,language:resolved.language,size:stat.size,mtimeMs:Math.round(stat.mtimeMs),hash:hash(buffer)};
    const imageMime=IMAGE_MIME_TYPES.get(resolved.extension);
    if(imageMime)return {...base,kind:"image",mime:imageMime,dataUrl:`data:${imageMime};base64,${buffer.toString("base64")}`};
    const mediaMime=MEDIA_MIME_TYPES.get(resolved.extension);
    if(mediaMime)return {...base,kind:resolved.extension===".pdf"?"pdf":"media",mime:mediaMime,dataUrl:`data:${mediaMime};base64,${buffer.toString("base64")}`};
    if(this.isTextPreview(resolved.extension,buffer)){
      const content=buffer.toString("utf8");
      return {...base,kind:"text",content,editable:true,markdown:[".md",".markdown"].includes(resolved.extension),source:SOURCE_EXTENSIONS.has(resolved.extension),symbols:(await this.load(projectRoot)).index.symbols.filter(symbol=>symbol.filePath===resolved.relativePath)};
    }
    return {...base,kind:"binary",editable:false,preview:"Встроенный просмотр для этого бинарного формата пока недоступен."};
  }

  async readExternalFile(sourcePath){
    if(typeof sourcePath!=="string"||!this.path.isAbsolute(sourcePath))throw new Error("Не указан абсолютный путь к файлу.");
    const target=this.path.resolve(sourcePath),stat=await this.fs.stat(target);
    if(!stat.isFile())throw new Error("Выбранный путь не является файлом.");
    if(stat.size>MAX_PREVIEW_FILE_SIZE)throw new Error(`Файл больше допустимых ${Math.round(MAX_PREVIEW_FILE_SIZE/1024/1024)} МБ для встроенного просмотра.`);
    const extension=this.path.extname(target).toLowerCase(),buffer=await this.fs.readFile(target);
    const base={relativePath:this.path.basename(target),absolutePath:target,extension,language:this.previewLanguage(extension),size:stat.size,mtimeMs:Math.round(stat.mtimeMs),hash:hash(buffer)};
    const imageMime=IMAGE_MIME_TYPES.get(extension);
    if(imageMime)return {...base,kind:"image",mime:imageMime,dataUrl:`data:${imageMime};base64,${buffer.toString("base64")}`};
    const mediaMime=MEDIA_MIME_TYPES.get(extension);
    if(mediaMime)return {...base,kind:extension===".pdf"?"pdf":"media",mime:mediaMime,dataUrl:`data:${mediaMime};base64,${buffer.toString("base64")}`};
    if(this.isTextPreview(extension,buffer))return {...base,kind:"text",content:buffer.toString("utf8"),editable:false,markdown:[".md",".markdown"].includes(extension),source:SOURCE_EXTENSIONS.has(extension),symbols:[]};
    return {...base,kind:"binary",editable:false,preview:"Встроенный просмотр для этого бинарного формата пока недоступен."};
  }

  async saveTextFile(projectRoot,{relativePath,content,expectedHash}={}){
    if(typeof content!=="string")throw new Error("Содержимое текстового файла должно быть текстом.");
    if(Buffer.byteLength(content,"utf8")>MAX_SOURCE_FILE_SIZE)throw new Error(`Текстовый файл больше допустимых ${Math.round(MAX_SOURCE_FILE_SIZE/1024/1024)} МБ.`);
    const resolved=this.resolveProjectFilePath(projectRoot,relativePath);
    const current=await this.readProjectFile(projectRoot,resolved.relativePath);
    if(current.kind!=="text")throw new Error("Сохранение доступно только для текстовых файлов.");
    if(typeof expectedHash!=="string"||!expectedHash)throw new Error("Для безопасной записи требуется хеш открытой версии файла.");
    if(current.hash!==expectedHash){const error=new Error("Файл изменился после открытия. Сохранение отменено, чтобы не затереть внешние изменения.");error.code="SOURCE_CONFLICT";error.currentHash=current.hash;throw error;}
    const paths=this.paths(projectRoot),stamp=now().replace(/[:.]/g,"-");
    const revision=this.path.join(paths.revisions,stamp,...resolved.relativePath.split("/"));
    await this.fs.mkdir(this.path.dirname(revision),{recursive:true});
    await this.fs.copyFile(resolved.target,revision);
    const temporary=`${resolved.target}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`;
    await this.fs.writeFile(temporary,content,"utf8");
    await this.fs.rename(temporary,resolved.target);
    const next=await this.fs.stat(resolved.target);
    return {ok:true,relativePath:resolved.relativePath,hash:hash(Buffer.from(content,"utf8")),previousHash:current.hash,mtimeMs:Math.round(next.mtimeMs),revisionPath:slash(this.path.relative(projectRoot,revision))};
  }

  async saveTextDraft(projectRoot,{relativePath,content}={}){
    if(typeof content!=="string")throw new Error("Содержимое черновика должно быть текстом.");
    if(Buffer.byteLength(content,"utf8")>MAX_SOURCE_FILE_SIZE)throw new Error(`Черновик больше допустимых ${Math.round(MAX_SOURCE_FILE_SIZE/1024/1024)} МБ.`);
    const resolved=this.resolveProjectFilePath(projectRoot,relativePath),paths=this.paths(projectRoot),stamp=now().replace(/[:.]/g,"-");
    const draft=this.path.join(paths.revisions,"drafts",stamp,...resolved.relativePath.split("/"));
    await this.fs.mkdir(this.path.dirname(draft),{recursive:true});
    await this.fs.writeFile(draft,content,"utf8");
    return {ok:true,relativePath:resolved.relativePath,draftPath:slash(this.path.relative(projectRoot,draft)),hash:hash(Buffer.from(content,"utf8"))};
  }

  async readSourceFile(projectRoot,relativePath){
    const resolved=this.resolveSourcePath(projectRoot,relativePath);
    const stat=await this.fs.stat(resolved.target);
    if(!stat.isFile())throw new Error("Выбранный путь не является файлом.");
    if(stat.size>MAX_SOURCE_FILE_SIZE)throw new Error(`Файл больше допустимых ${Math.round(MAX_SOURCE_FILE_SIZE/1024/1024)} МБ.`);
    const content=await this.fs.readFile(resolved.target,"utf8");
    const loaded=await this.load(projectRoot);
    return {
      relativePath:resolved.relativePath,
      language:resolved.language,
      content,
      hash:hash(content),
      size:stat.size,
      mtimeMs:Math.round(stat.mtimeMs),
      symbols:loaded.index.symbols.filter(symbol=>symbol.filePath===resolved.relativePath)
    };
  }

  async saveSourceFile(projectRoot,{relativePath,content,expectedHash}={}){
    if(typeof content!=="string")throw new Error("Содержимое исходного файла должно быть текстом.");
    if(Buffer.byteLength(content,"utf8")>MAX_SOURCE_FILE_SIZE)throw new Error(`Файл больше допустимых ${Math.round(MAX_SOURCE_FILE_SIZE/1024/1024)} МБ.`);
    const resolved=this.resolveSourcePath(projectRoot,relativePath);
    const current=await this.readSourceFile(projectRoot,resolved.relativePath);
    if(typeof expectedHash!=="string"||!expectedHash)throw new Error("Для безопасной записи требуется хеш открытой версии файла.");
    if(current.hash!==expectedHash){
      const error=new Error("Файл изменился после открытия. Сохранение отменено, чтобы не затереть внешние изменения.");
      error.code="SOURCE_CONFLICT";
      error.currentHash=current.hash;
      throw error;
    }
    const paths=this.paths(projectRoot);
    const stamp=now().replace(/[:.]/g,"-");
    const revision=this.path.join(paths.revisions,stamp,...resolved.relativePath.split("/"));
    await this.fs.mkdir(this.path.dirname(revision),{recursive:true});
    await this.fs.copyFile(resolved.target,revision);
    const temporary=`${resolved.target}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`;
    await this.fs.writeFile(temporary,content,"utf8");
    await this.fs.rename(temporary,resolved.target);
    const stat=await this.fs.stat(resolved.target);
    return {
      ok:true,
      relativePath:resolved.relativePath,
      hash:hash(content),
      previousHash:current.hash,
      mtimeMs:Math.round(stat.mtimeMs),
      revisionPath:slash(this.path.relative(projectRoot,revision))
    };
  }

  async saveSourceDraft(projectRoot,{relativePath,content}={}){
    if(typeof content!=="string")throw new Error("Содержимое черновика должно быть текстом.");
    if(Buffer.byteLength(content,"utf8")>MAX_SOURCE_FILE_SIZE)throw new Error(`Черновик больше допустимых ${Math.round(MAX_SOURCE_FILE_SIZE/1024/1024)} МБ.`);
    const resolved=this.resolveSourcePath(projectRoot,relativePath);
    const paths=this.paths(projectRoot);
    const stamp=now().replace(/[:.]/g,"-");
    const draft=this.path.join(paths.revisions,"drafts",stamp,...resolved.relativePath.split("/"));
    await this.fs.mkdir(this.path.dirname(draft),{recursive:true});
    await this.fs.writeFile(draft,content,"utf8");
    return {ok:true,relativePath:resolved.relativePath,draftPath:slash(this.path.relative(projectRoot,draft)),hash:hash(content)};
  }

  async rescanSourceFile(projectRoot,relativePath){
    this.resolveSourcePath(projectRoot,relativePath);
    // The public contract is file-scoped. Language adapters currently rebuild
    // their semantic context to keep cross-file calls correct.
    return this.scan(projectRoot);
  }

  async symbolSource(projectRoot,symbolId){
    const {index}=await this.load(projectRoot);
    const file=index.files.find(item=>item.id===symbolId);
    const symbol=index.symbols.find(item=>item.id===symbolId)|| (file?{id:file.id,kind:"file",name:this.path.basename(file.path),filePath:file.path,start:0,end:null,startLine:1,endLine:null,language:file.language}:null);
    if(!symbol||!symbol.filePath)throw new Error("Символ не найден в текущем индексе.");
    const target=this.path.resolve(projectRoot,...slash(symbol.filePath).split("/"));
    if(!target.startsWith(this.path.resolve(projectRoot)+this.path.sep))throw new Error("Недопустимый путь символа.");
    const text=await this.fs.readFile(target,"utf8");
    return {symbol,source:text.slice(symbol.start||0,symbol.end||text.length),filePath:target};
  }

  async runExport(projectRoot,{symbolId,args=[],kwargs={},timeoutMs=5000}={}){
    if(!Array.isArray(args))throw new Error("Аргументы функции должны быть массивом JSON.");
    if(!kwargs||typeof kwargs!=="object"||Array.isArray(kwargs))throw new Error("Именованные аргументы функции должны быть объектом JSON.");
    const {index}=await this.load(projectRoot);
    const symbol=index.symbols.find(item=>item.id===symbolId);
    if(!symbol?.exported||symbol.kind!=="function"||!symbol.exportName)throw new Error("Можно запустить только экспортированную функцию из карты кода.");
    const extension=this.path.extname(symbol.filePath).toLowerCase();
    if(extension===".py")return this.runPythonExport(projectRoot,symbol,args,kwargs,timeoutMs);
    if(!JAVASCRIPT_EXTENSIONS.has(extension))throw new Error("Запуск TypeScript будет добавлен после безопасной компиляции. Сейчас доступны JavaScript-модули.");
    if(Object.keys(kwargs).length)throw new Error("Именованные аргументы доступны только при запуске Python-функций.");
    const filePath=this.path.resolve(projectRoot,...slash(symbol.filePath).split("/"));
    if(!filePath.startsWith(this.path.resolve(projectRoot)+this.path.sep))throw new Error("Недопустимый путь запуска.");
    const runner="const{pathToFileURL}=require('url');const[file,name,args]=process.argv.slice(1);(async()=>{const mod=await import(pathToFileURL(file).href+'?codeMapRun='+Date.now());const fn=mod[name];if(typeof fn!=='function')throw new Error('Export is not a function: '+name);const value=await fn(...JSON.parse(args));process.stdout.write(JSON.stringify({ok:true,value}));})().catch(error=>{process.stderr.write(error.stack||error.message);process.exitCode=1;});";
    return new Promise((resolve,reject)=>{
      const child=this.spawn(process.execPath,["-e",runner,filePath,symbol.exportName,JSON.stringify(args)],{cwd:projectRoot,env:{...process.env,ELECTRON_RUN_AS_NODE:"1"},windowsHide:true,stdio:["ignore","pipe","pipe"]});
      let stdout="",stderr="",finished=false;
      const finish=(error,value)=>{if(finished)return;finished=true;clearTimeout(timer);error?reject(error):resolve(value);};
      const timer=setTimeout(()=>{child.kill();finish(new Error(`Выполнение остановлено по тайм-ауту ${timeoutMs} мс.`));},Math.min(Math.max(Number(timeoutMs)||5000,100),30000));
      child.stdout.on("data",chunk=>{stdout+=chunk;});child.stderr.on("data",chunk=>{stderr+=chunk;});
      child.on("error",error=>finish(error));
      child.on("close",code=>{
        if(code!==0)return finish(new Error(stderr.trim()||`Изолированный запуск завершился с кодом ${code}.`));
        try{finish(null,JSON.parse(stdout));}catch(error){finish(new Error(`Неверный ответ изолированного запуска: ${error.message}`));}
      });
    });
  }

  async runPythonExport(projectRoot,symbol,args,kwargs={},timeoutMs){
    const filePath=this.path.resolve(projectRoot,...slash(symbol.filePath).split("/"));
    if(!filePath.startsWith(this.path.resolve(projectRoot)+this.path.sep))throw new Error("Недопустимый путь запуска.");
    const runner="import importlib.util,json,sys;file,name,args,kwargs=sys.argv[1:];spec=importlib.util.spec_from_file_location('code_map_module',file);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);fn=getattr(module,name);print(json.dumps({'ok':True,'value':fn(*json.loads(args),**json.loads(kwargs))},ensure_ascii=False,default=str))";
    return new Promise((resolve,reject)=>{
      const child=this.spawn("python",["-c",runner,filePath,symbol.exportName,JSON.stringify(args),JSON.stringify(kwargs)],{cwd:projectRoot,windowsHide:true,stdio:["ignore","pipe","pipe"]});
      let stdout="",stderr="",finished=false;
      const finish=(error,value)=>{if(finished)return;finished=true;clearTimeout(timer);error?reject(error):resolve(value);};
      const timer=setTimeout(()=>{child.kill();finish(new Error(`Выполнение остановлено по тайм-ауту ${timeoutMs} мс.`));},Math.min(Math.max(Number(timeoutMs)||5000,100),30000));
      child.stdout.on("data",chunk=>{stdout+=chunk;});child.stderr.on("data",chunk=>{stderr+=chunk;});
      child.on("error",error=>finish(new Error(`Python недоступен для изолированного запуска: ${error.message}`)));
      child.on("close",code=>{
        if(code!==0)return finish(new Error(stderr.trim()||`Изолированный Python-запуск завершился с кодом ${code}.`));
        try{finish(null,JSON.parse(stdout));}catch(error){finish(new Error(`Неверный ответ Python-запуска: ${error.message}`));}
      });
    });
  }
}

module.exports={CodeMapService,SCHEMA_VERSION,SCANNER_VERSION,SOURCE_EXTENSIONS};
