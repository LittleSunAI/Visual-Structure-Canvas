"use strict";

const fs=require("fs/promises");
const path=require("path");
const {createHash}=require("crypto");
const {constants:fsConstants}=require("fs");
const {CodeMapService}=require("../code-map-service");
const {registerCodeMapIpc}=require("../ipc/code-map");
const {ProjectWorkspaceService}=require("../project-workspace-service");
const {ProjectContextService}=require("../codex/project-context-service");

function checksum(value){return createHash("sha256").update(value).digest("hex");}
function fakeIpcMain(){const handlers=new Map();return {handlers,handle:(channel,handler)=>handlers.set(channel,handler)};}
function projectState(){return {canvas:{zoom:1,panX:0,panY:0},nodes:[],layouts:[],connections:[]};}

async function main(){
  const suffix=new Date().toISOString().replace(/[-:TZ.]/g,"").slice(0,14);
  const requestedRoot=String(process.argv[2]||"").trim();
  const projectRoot=requestedRoot
    ? path.resolve(requestedRoot)
    : path.join(__dirname,"..","artifacts","code-map-e2e",`project-${suffix}`);
  try{await fs.access(projectRoot);throw new Error(`Тестовая папка уже существует: ${projectRoot}`);}catch(error){if(error.code!=="ENOENT")throw error;}
  const workspace=new ProjectWorkspaceService({templatePath:path.join(__dirname,"..","system-template-codex")});
  await workspace.saveProject(projectRoot,JSON.stringify(projectState()));
  const sourceDirectory=path.join(projectRoot,"src");
  await fs.mkdir(sourceDirectory,{recursive:true});
  const sources={
    "math.mjs":`export function add(left,right){ return left + right; }
export function multiply(left,right){ return left * right; }
export const square=value => value * value;
export function average(values){ return values.reduce((sum,value)=>sum + value,0) / values.length; }
function privateNormalizer(value){ return Number(value.toFixed(2)); }
export function roundedAverage(values){ return privateNormalizer(average(values)); }
`,
    "text.mjs":'export function makeLabel(name,value){ return `${name}: ${value}`; }\nexport function joinParts(parts){ return parts.join(" | "); }\n',
    "main.mjs":`import {add,multiply,roundedAverage} from "./math.mjs";
import {makeLabel,joinParts} from "./text.mjs";
function adjust(value){ return value + 1; }
export function calculate(value){ return multiply(add(value,2),value); }
export function localChain(value){ return adjust(value) * 2; }
export function buildReport(name,values){ return joinParts([makeLabel(name,roundedAverage(values)),makeLabel("sum",values.reduce(add,0))]); }
export async function delayedSquare(value){ return Promise.resolve(value * value); }
`,
    "calculator.py":`def python_add(left, right):
    return left + right

def _python_private(value):
    return value
`,
    "CSharpCalculator.cs":`namespace Mixed;
public sealed class CSharpCalculator {
  public int Add(int left, int right) => left + right;
  private int Double(int value) => value * 2;
}`
  };
  const before={};
  for(const [name,content] of Object.entries(sources)){const target=path.join(sourceDirectory,name);await fs.writeFile(target,content,"utf8");before[name]=checksum(content);}
  const context=new ProjectContextService({fs,path,fsConstants});
  await context.setProjectPath(projectRoot,{codexWorkingDirectory:workspace.paths(projectRoot).system});
  const ipcMain=fakeIpcMain();
  registerCodeMapIpc({ipcMain,service:new CodeMapService(),getProjectRoot:()=>context.getContext().currentProjectDirectory});
  const statusBefore=await ipcMain.handlers.get("code-map:status")();
  const prepared=await ipcMain.handlers.get("code-map:prepare")();
  const index=await ipcMain.handlers.get("code-map:scan")();
  const find=name=>{const symbol=index.symbols.find(item=>item.name===name);if(!symbol)throw new Error(`Символ не найден: ${name}`);return symbol;};
  const calculate=find("calculate"),localChain=find("localChain"),buildReport=find("buildReport"),delayedSquare=find("delayedSquare"),adjust=find("adjust"),pythonAdd=find("python_add"),csharpClass=find("CSharpCalculator"),csharpAdd=find("Add");
  const results={
    calculate:await ipcMain.handlers.get("code-map:run-export")(null,{symbolId:calculate.id,args:[5]}),
    localChain:await ipcMain.handlers.get("code-map:run-export")(null,{symbolId:localChain.id,args:[20]}),
    buildReport:await ipcMain.handlers.get("code-map:run-export")(null,{symbolId:buildReport.id,args:["mean",[2,4,8]]}),
    delayedSquare:await ipcMain.handlers.get("code-map:run-export")(null,{symbolId:delayedSquare.id,args:[9]}),
    pythonAdd:await ipcMain.handlers.get("code-map:run-export")(null,{symbolId:pythonAdd.id,args:[17,25]})
  };
  let privateLaunchRejected=false;
  try{await ipcMain.handlers.get("code-map:run-export")(null,{symbolId:adjust.id,args:[1]});}catch(error){privateLaunchRejected=/только экспортированную функцию/.test(error.message);}
  const source=await ipcMain.handlers.get("code-map:symbol-source")(null,calculate.id);
  const unchanged={};
  for(const name of Object.keys(sources))unchanged[name]=checksum(await fs.readFile(path.join(sourceDirectory,name),"utf8"))===before[name];
  const report={
    projectRoot,
    projectInitialized:true,
    statusBefore,
    prepared,
    index:{status:index.status,files:index.files.length,symbols:index.symbols.length,edges:index.edges.length,diagnostics:index.diagnostics.length,languages:index.languages},
    found:{calculate:calculate.id,localChain:localChain.id,buildReport:buildReport.id,delayedSquare:delayedSquare.id,pythonAdd:pythonAdd.id,csharpClass:csharpClass.id,csharpAdd:csharpAdd.id},
    importEdges:index.edges.filter(item=>item.type==="imports").length,
    localCallFound:index.edges.some(item=>item.type==="calls"&&item.from===localChain.id&&item.to===adjust.id),
    sourceContainsCalculate:/function calculate/.test(source.source),
    results,
    privateLaunchRejected,
    sourceFilesUnchanged:unchanged
  };
  if(index.status!=="ready"||index.files.length!==5||!index.languages.includes("csharp")||!index.languages.includes("python")||!report.localCallFound||!report.sourceContainsCalculate||!privateLaunchRejected||Object.values(unchanged).some(value=>!value))throw new Error("Не выполнен один из критериев сквозной проверки.");
  if(results.calculate.value!==35||results.localChain.value!==42||results.buildReport.value!=="mean: 4.67 | sum: 14"||results.delayedSquare.value!==81||results.pythonAdd.value!==42)throw new Error("Экспортированные функции вернули неожиданный результат.");
  const reportPath=path.join(projectRoot,"artifacts","code-map-e2e-report.json");
  await fs.mkdir(path.dirname(reportPath),{recursive:true});
  await fs.writeFile(reportPath,`${JSON.stringify(report,null,2)}\n`,"utf8");
  console.log(JSON.stringify({...report,reportPath},null,2));
}

main().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
