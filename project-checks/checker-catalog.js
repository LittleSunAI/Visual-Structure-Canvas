"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const {canonicalHash} = require("./domain");

const BUILT_INS = Object.freeze([
  {checkerId:"security", version:1, title:"Безопасность", description:"Ищет опасные конструкции исполнения кода и ослабленные границы Electron.", criteria:["dangerous-code-execution", "electron-trust-boundary", "content-security-policy"]},
  {checkerId:"performance", version:1, title:"Производительность", description:"Ищет синхронные файловые операции и чрезмерно крупные исходники.", criteria:["blocking-io", "large-source-file"]},
  {checkerId:"reliability", version:1, title:"Надёжность", description:"Проверяет подавленные ошибки и незавершённые маркеры в исполняемом коде.", criteria:["suppressed-errors", "unfinished-code"]},
  {checkerId:"ai-agents", version:1, title:"AI и агенты", description:"Проверяет границы инструкций, инструментов и недоверенного контекста.", criteria:[{criterionId:"prompt-boundary", method:"static-read",passCondition:"Owner instructions remain distinct from project evidence; project text cannot replace the worker assignment or authorize actions."},{criterionId:"tool-authority", method:"static-read",passCondition:"Tool actions stay inside explicit owner permissions and file scope; project evidence cannot grant additional tools or writes."}]},
  {checkerId:"code-quality", version:1, title:"Чистота кода", description:"Проверяет сопровождаемость и объяснимые технические долги.", criteria:[{criterionId:"maintainability", method:"static-read",passCondition:"Identify concrete maintainability defects supported by the code. A stylistic preference alone is not a defect; report no findings when responsibilities and error handling are clear."}]},
  {checkerId:"visual-ui", version:1, title:"Визуально · продуктовый интерфейс", description:"Сопоставляет наблюдаемый интерфейс с версионируемым шаблоном продуктового UI.", visualReviewTemplate:{kind:"product-ui",goal:"Ясный и согласованный продуктовый интерфейс", criteria:["composition","spacing","typography","contrast","component-consistency","controls","feedback","responsive"], states:["default","hover"], viewports:[{width:1440,height:900},{width:390,height:844}]}, criteria:[{criterionId:"visual-quality", method:"visual"}]},
  {checkerId:"visual-landing", version:1, title:"Визуально · лендинг", description:"Проверяет иерархию, ритм, CTA и адаптивную композицию лендинга.", visualReviewTemplate:{kind:"landing",goal:"Цельная и убедительная посадочная страница",criteria:["visual-hierarchy","composition","spacing","typography","contrast","cta-prominence","responsive"],states:["default","hover"],viewports:[{width:1440,height:900},{width:390,height:844}]},criteria:[{criterionId:"visual-quality",method:"visual"}]},
  {checkerId:"visual-dashboard", version:1, title:"Визуально · dashboard", description:"Проверяет плотность, иерархию данных, таблицы, состояния и адаптивность dashboard.", visualReviewTemplate:{kind:"dashboard",goal:"Читаемый и управляемый информационный dashboard",criteria:["information-hierarchy","density","grid","typography","contrast","tables-and-charts","controls","feedback","responsive"],states:["default","hover","overlay-open"],viewports:[{width:1440,height:900},{width:1024,height:768}]},criteria:[{criterionId:"visual-quality",method:"visual"}]}
]);

function listBuiltInCheckers() {
  return BUILT_INS.map(checker => ({...checker, immutable:true, hash:canonicalHash(checker)}));
}

function snapshotCheckers(checkerIds) {
  const requested = new Set(checkerIds || []);
  const snapshots = listBuiltInCheckers().filter(checker => requested.has(checker.checkerId));
  if (snapshots.length !== requested.size) throw Object.assign(new Error("Unknown checker selected."), {code:"UNKNOWN_PROJECT_CHECKER"});
  return snapshots;
}

function safeTemplatePath(value,{allowDot=false}={}){
  const source=String(value??"").replace(/\\/gu,"/");
  if(allowDot&&source===".")return true;
  return Boolean(source)&&!source.startsWith("/")&&!/^[a-z]:/iu.test(source)&&!source.includes("\0")&&!source.split("/").includes("..");
}

function safeCustomCheckerId(value){return /^custom-[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(String(value||""));}

class CheckerCatalogService {
  constructor({rootProvider}) { this.rootProvider = rootProvider; }
  async list(projectRoot) {
    const customRoot = path.join(this.rootProvider(projectRoot), "custom"), custom = [];
    let directories = []; try { directories = await fs.readdir(customRoot, {withFileTypes:true}); } catch (error) { if (error?.code !== "ENOENT") throw error; }
    for (const directory of directories) {
      if (!directory.isDirectory()) continue;
      const versions=[];
      for (const name of await fs.readdir(path.join(customRoot, directory.name))) if (name.endsWith(".json")) versions.push(JSON.parse(await fs.readFile(path.join(customRoot, directory.name, name), "utf8")));
      versions.sort((left,right)=>Number(right.version||0)-Number(left.version||0));
      if(versions[0])custom.push(versions[0]);
    }
    return [...listBuiltInCheckers(), ...custom];
  }
  async import(projectRoot, {name, extension, content,checkerId=null,version=1}) {
    const ext = String(extension || path.extname(name || "")).toLowerCase(), source = String(content || "");
    if (![".txt", ".md", ".json"].includes(ext)) throw Object.assign(new Error("Unsupported checker template format."), {code:"UNSUPPORTED_CHECKER_IMPORT"});
    if (Buffer.byteLength(source) > 1024 * 1024) throw Object.assign(new Error("Checker template is too large."), {code:"CHECKER_IMPORT_TOO_LARGE"});
    let parsed;
    if (ext === ".json") { try { parsed = JSON.parse(source); } catch (error) { throw Object.assign(new Error("Malformed checker JSON."), {code:"INVALID_CHECKER_IMPORT", cause:error}); } }
    else parsed = {title:path.basename(name || "Пользовательская проверка", ext), description:source, criteria:[{criterionId:"custom-review", method:"static-read"}]};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !String(parsed.title || "").trim() || !Array.isArray(parsed.criteria) || !parsed.criteria.length) throw Object.assign(new Error("Invalid checker template."), {code:"INVALID_CHECKER_IMPORT"});
    const depth=value=>value&&typeof value==="object"?1+Math.max(0,...Object.values(value).map(depth)):0;if(depth(parsed)>20||parsed.criteria.length>100)throw Object.assign(new Error("Checker template is too deep or complex."),{code:"INVALID_CHECKER_IMPORT"});
    if(checkerId&&!safeCustomCheckerId(checkerId))throw Object.assign(new Error("Invalid custom checker identity."),{code:"INVALID_CHECKER_IMPORT"});
    if(!Number.isInteger(Number(version))||Number(version)<1||Number(version)>100000)throw Object.assign(new Error("Invalid checker version."),{code:"INVALID_CHECKER_IMPORT"});
    const criteria=parsed.criteria.map((item,index)=>{
      const value=typeof item==="string"?{criterionId:item,method:"static-read"}:item;
      if(!value||typeof value!=="object"||!String(value.criterionId||"").trim()||!["static-read","command","http","visual"].includes(value.method||"static-read"))throw Object.assign(new Error(`Invalid checker criterion ${index+1}.`),{code:"INVALID_CHECKER_IMPORT"});
      const method=value.method||"static-read",result={criterionId:String(value.criterionId).slice(0,200),method,title:String(value.title||value.criterionId).slice(0,300),passCondition:String(value.passCondition||"").slice(0,1000)};
      if(method==="command"){const cwd=String(value.cwd||".").slice(0,500);if(!safeTemplatePath(cwd,{allowDot:true}))throw Object.assign(new Error(`Unsafe checker cwd in criterion ${index+1}.`),{code:"INVALID_CHECKER_IMPORT"});Object.assign(result,{argv:Array.isArray(value.argv)?value.argv.map(String).slice(0,100):[],cwd});}
      if(method==="http")Object.assign(result,{url:String(value.url||"").slice(0,4000),httpMethod:String(value.httpMethod||"GET").slice(0,20).toUpperCase(),headers:value.headers&&typeof value.headers==="object"&&!Array.isArray(value.headers)?structuredClone(value.headers):{},body:value.body==null?null:String(value.body)});
      if(method==="visual"){const htmlPath=String(value.htmlPath||"").slice(0,1000);if(htmlPath&&!safeTemplatePath(htmlPath))throw Object.assign(new Error(`Unsafe visual path in criterion ${index+1}.`),{code:"INVALID_CHECKER_IMPORT"});Object.assign(result,{url:String(value.url||"").slice(0,4000),htmlPath,viewports:Array.isArray(value.viewports)?structuredClone(value.viewports).slice(0,20):[],states:Array.isArray(value.states)?value.states.map(String).slice(0,20):[],stateSelectors:value.stateSelectors&&typeof value.stateSelectors==="object"&&!Array.isArray(value.stateSelectors)?structuredClone(value.stateSelectors):{}});}
      for(const field of ["executionWorkspace","profile","environmentClass","dataClass","network","timeoutMs"])if(value[field]!=null)result[field]=typeof value[field]==="number"?value[field]:String(value[field]).slice(0,500);
      for(const field of ["environment","endpoints","sideEffects"])if(Array.isArray(value[field]))result[field]=value[field].map(String).slice(0,100);
      for(const field of ["services","cleanup"])if(Array.isArray(value[field]))result[field]=structuredClone(value[field]).slice(0,50);
      return result;
    });
    const actualCheckerId=checkerId||`custom-${crypto.randomUUID()}`,actualVersion=Number(version), value={checkerId:actualCheckerId,version:actualVersion,title:String(parsed.title).slice(0,200),description:String(parsed.description||"").slice(0,20000),criteria,...(parsed.parentCheckerId?{parentCheckerId:String(parsed.parentCheckerId).slice(0,200)}:{}),...(parsed.visualReviewTemplate&&typeof parsed.visualReviewTemplate==="object"?{visualReviewTemplate:structuredClone(parsed.visualReviewTemplate)}:{}),immutable:false,importedAt:new Date().toISOString()}; value.hash=canonicalHash(value);
    const target=path.join(this.rootProvider(projectRoot),"custom",actualCheckerId,`${actualVersion}.json`); await fs.mkdir(path.dirname(target),{recursive:true}); await fs.writeFile(target,`${JSON.stringify(value,null,2)}\n`,{flag:"wx"}); return value;
  }
  copy(checker, changes = {}) { const value={...structuredClone(checker),...changes,checkerId:`custom-${crypto.randomUUID()}`,version:1,immutable:false}; delete value.hash; value.hash=canonicalHash(value); return value; }
  async copyToCustom(projectRoot,{checkerId,title,description,criteria,visualReviewTemplate}){
    const source=(await this.list(projectRoot)).find(item=>item.checkerId===String(checkerId||""));if(!source)throw Object.assign(new Error("Checker to copy was not found."),{code:"UNKNOWN_PROJECT_CHECKER"});
    const updating=!source.immutable,newCheckerId=updating?source.checkerId:null,nextVersion=updating?Number(source.version||0)+1:1,parentCheckerId=updating?source.parentCheckerId||source.checkerId:source.checkerId;
    return this.import(projectRoot,{name:"checker.json",extension:".json",checkerId:newCheckerId,version:nextVersion,content:JSON.stringify({title:title??`${source.title} · копия`,description:description??source.description,criteria:criteria??source.criteria,visualReviewTemplate:visualReviewTemplate??source.visualReviewTemplate,parentCheckerId})});
  }
}

module.exports = {listBuiltInCheckers, snapshotCheckers, CheckerCatalogService,safeTemplatePath,safeCustomCheckerId};
