"use strict";

const fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto"),ts=require("typescript");
const SKIP=new Set(["node_modules",".git","dist","build","out","coverage",".next",".venv","venv","__pycache__","__vsc_logging__"]);
const EXTENSIONS=new Set([".js",".cjs",".mjs",".jsx",".ts",".cts",".mts",".tsx"]);
const OTHER_CODE=new Set([".py",".java",".go",".rs",".cs",".cpp",".c",".h",".hpp",".php",".rb",".swift",".kt"]);
const sha=value=>crypto.createHash("sha256").update(value).digest("hex");
const posix=value=>value.split(path.sep).join("/");
function inside(root,candidate){const relative=path.relative(root,candidate);return relative===""||(!relative.startsWith("..")&&!path.isAbsolute(relative));}
async function canonical(value){let probe=path.resolve(value);const missing=[];for(;;){try{return path.join(await fs.realpath(probe),...missing);}catch(cause){if(cause.code!=="ENOENT")throw cause;const parent=path.dirname(probe);if(parent===probe)throw cause;missing.unshift(path.basename(probe));probe=parent;}}}
function scriptKind(extension){return [".ts",".mts",".cts"].includes(extension)?ts.ScriptKind.TS:extension===".tsx"?ts.ScriptKind.TSX:extension===".jsx"?ts.ScriptKind.JSX:ts.ScriptKind.JS;}
function classify(name,node){const text=String(name).toLowerCase();if(/error|fail|throw|except|reject/.test(text))return {category:"errors",level:"essential"};if(/start|stop|init|load|open|close|ready|shutdown/.test(text))return {category:"lifecycle",level:"essential"};if(/auth|login|permission|access|token|protect/.test(text))return {category:"security",level:"normal"};if(/fetch|request|http|read|write|save|send|receive/.test(text))return {category:"external",level:"normal"};if(/render|click|submit|select|press/.test(text))return {category:"actions",level:"normal"};if(/update|change|set|create|delete|remove/.test(text))return {category:"data",level:"normal"};if(/measure|perf|timer|duration|slow/.test(text))return {category:"performance",level:"detailed"};return {category:"domain",level:ts.isMethodDeclaration(node)?"detailed":"complete"};}
function functionNodes(sourceFile){const records=[];const visit=node=>{let name="",body=null,kind="";
    if(ts.isFunctionDeclaration(node)&&node.name&&node.body){name=node.name.text;body=node.body;kind="function";}
    else if(ts.isMethodDeclaration(node)&&node.name&&node.body){name=node.name.getText(sourceFile);body=node.body;kind="method";}
    else if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.initializer&&(ts.isArrowFunction(node.initializer)||ts.isFunctionExpression(node.initializer))&&ts.isBlock(node.initializer.body)){name=node.name.text;body=node.initializer.body;kind="function";}
    if(body&&name){const position=sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)),classification=classify(name,node);let insertion=body.getStart(sourceFile)+1;for(const statement of body.statements){if(!ts.isExpressionStatement(statement)||!ts.isStringLiteral(statement.expression))break;insertion=statement.end;}const declaration=ts.isVariableDeclaration(node)?node.initializer:node,params=(declaration.parameters||[]).filter(item=>ts.isIdentifier(item.name)).map(item=>item.name.text).filter(item=>!/password|secret|token|auth|cookie|credential|private|email|phone|address|body|content|header/i.test(item)).slice(0,8);records.push({name,kind,start:node.getStart(sourceFile),bodyStart:body.getStart(sourceFile),insertion,line:position.line+1,column:position.character+1,params,category:classification.category,level:classification.level});}
    ts.forEachChild(node,visit);
  };visit(sourceFile);return records;}
async function scanProject(root,{storeRoot=null,includePaths=[]}={}){
  const sourceRoot=await canonical(root),store=storeRoot?await canonical(storeRoot):null;
  if(store&&inside(sourceRoot,store)&&inside(store,sourceRoot))throw new Error("Каталог данных логирования совпадает с исходным проектом.");
  const allowed=(includePaths||[]).map(value=>String(value).replaceAll("\\","/").replace(/^\/+|\/+$/g,"")).filter(Boolean);for(const value of allowed)if(value.split("/").includes("..")||path.isAbsolute(value))throw new Error("Область логирования должна находиться внутри проекта.");
  const files=[],unsupported=[],diagnostics=[];let inspected=0;
  async function walk(directory){for(const entry of await fs.readdir(directory,{withFileTypes:true})){if(SKIP.has(entry.name))continue;const full=path.join(directory,entry.name),relativeCandidate=posix(path.relative(sourceRoot,full));if(allowed.length&&entry.isDirectory()&&!allowed.some(item=>item===relativeCandidate||item.startsWith(`${relativeCandidate}/`)||relativeCandidate.startsWith(`${item}/`)))continue;const real=await canonical(full);if(!inside(sourceRoot,real)||store&&inside(store,real))continue;if(entry.isSymbolicLink())continue;if(entry.isDirectory()){await walk(full);continue;}if(!entry.isFile())continue;
      const relative=posix(path.relative(sourceRoot,full)),extension=path.extname(entry.name).toLowerCase();if(!EXTENSIONS.has(extension)&&!OTHER_CODE.has(extension))continue;if(allowed.length&&!allowed.some(item=>relative===item||relative.startsWith(`${item}/`)))continue;inspected++;
      if(!EXTENSIONS.has(extension)){unsupported.push({path:relative,reason:`Язык ${extension} не поддержан текущим анализом логов.`});continue;}
      if(/(?:^|\/)(?:tests?|autotests)\//.test(relative)||/\.min\.|\.generated\.|\.gen\.|\.test\.|\.spec\.|\.d\.ts$/.test(relative)){unsupported.push({path:relative,reason:"Сгенерированный, тестовый или декларативный файл не изменяется автоматически."});continue;}
      const stat=await fs.stat(full);if(stat.size>1024*1024){unsupported.push({path:relative,reason:"Файл больше 1 МБ; автоматическая вставка отключена."});continue;}
      const text=await fs.readFile(full,"utf8");if(text.includes("\uFFFD")||text.includes("\u0000")){unsupported.push({path:relative,reason:"Кодировка или бинарное содержимое не подтверждены."});continue;}
      const sourceFile=ts.createSourceFile(relative,text,ts.ScriptTarget.Latest,true,scriptKind(extension));if(sourceFile.parseDiagnostics.length){unsupported.push({path:relative,reason:"Синтаксис файла не разобран без ошибок."});continue;}
      const symbols=functionNodes(sourceFile);files.push({path:relative,hash:sha(text),size:stat.size,extension,symbols});
    }}
  await walk(sourceRoot);
  return {schemaVersion:1,root:sourceRoot,inspected,files,unsupported,diagnostics};
}
module.exports={scanProject,functionNodes,inside,canonical,sha};
