"use strict";

const fs=require("node:fs/promises");
const nativeFs=require("node:fs");
const path=require("node:path");
const crypto=require("node:crypto");

const slash=value=>value.replace(/\\/g,"/");
const DEFAULT_IGNORED=new Set([".git","node_modules",".idea",".vscode",".vs"]);
const SOURCE_EXTENSIONS=new Set([".js",".cjs",".mjs",".jsx",".ts",".tsx",".cs",".py",".java",".go",".rs",".php",".rb"]);
const RESOURCE_EXTENSIONS=new Set([".png",".jpg",".jpeg",".gif",".webp",".svg",".ico",".woff",".woff2",".ttf",".mp3",".wav",".mp4"]);
const STYLE_EXTENSIONS=new Set([".css",".scss",".sass",".less"]);
const LOCALIZATION_RE=/(?:^|\/)(?:locales?|i18n|translations?)(?:\/|$)/i;
const TEMP_RE=/(?:^|\/)(?:dist|build|coverage|\.cache|tmp|temp)(?:\/|$)|\.(?:log|tmp|bak|old)$/i;
const ENTRY_NAMES=new Set(["index.js","index.ts","index.tsx","main.js","main.ts","app.js","app.ts","server.js","server.ts","preload.js"]);
const TEST_LEFTOVER_RE=/(?:^|\/)(?:__tests__|tests?|fixtures?|snapshots?)(?:\/|$)|\.(?:spec|test)\.[^.]+$|\.snap$/i;
const ADAPTER_RE=/(?:^|\/)(?:adapters?|bridges?)(?:\/|$)|(?:^|\/)legacy(?:\/|$).*?(?:adapter|bridge)|(?:legacy|deprecated)[-_]?(?:adapter|bridge)/i;
const FEATURE_FLAG_RE=/(?:feature|experiment)[-_ ]?flags?|\b(?:deprecated|legacy)[A-Z_][A-Z0-9_]*\b/i;
const COMPATIBILITY_RE=/(?:^|\/)(?:compat(?:ibility)?|polyfills?|shims?|legacy)(?:\/|$)/i;
const PUBLIC_CONTRACT_RE=/(?:^|\/)(?:public|api|contracts?|exports?)(?:\/|$)|\.d\.ts$/i;
const MIGRATION_RE=/(?:^|\/)(?:migrations?|schema-changes?)(?:\/|$)/i;
const CONFIG_RE=/(?:^|\/)(?:config|configs?)(?:\/|$)|(?:^|\/)[^.]+\.config\.[^.]+$|(?:^|\/)\.(?:env|editorconfig|npmrc)/i;

function hashBuffer(value){return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;}
async function hashLargeFile(file,signal){const hash=crypto.createHash("sha256");for await(const chunk of nativeFs.createReadStream(file)){if(signal?.aborted)throw Object.assign(new Error("Анализ очистки остановлен."),{code:"OPERATION_STOPPED"});hash.update(chunk);}return `sha256:${hash.digest("hex")}`;}
function inside(root,candidate){const relative=path.relative(path.resolve(root),path.resolve(candidate));return relative===""||(!relative.startsWith("..")&&!path.isAbsolute(relative));}

class CleanupInventoryService{
  constructor({maxTextBytes=2*1024*1024,maxFiles=100000}={}){this.maxTextBytes=maxTextBytes;this.maxFiles=maxFiles;}
  async scan({sourceRoot,settings,signal=null,onProgress=()=>{}}){
    const root=path.resolve(sourceRoot),{inScope,isProtected}=require("./path-policy").createPathPolicy(settings);
    const files=[],excluded=[];let count=0,totalBytes=0;
    const walk=async(directory,relativeDir="")=>{for(const entry of (await fs.readdir(directory,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){if(signal?.aborted)throw Object.assign(new Error("Анализ очистки остановлен."),{code:"OPERATION_STOPPED"});const relative=slash(path.join(relativeDir,entry.name)),absolute=path.join(directory,entry.name);if(entry.isDirectory()&&DEFAULT_IGNORED.has(entry.name)){excluded.push({path:relative,reason:"ignored-root"});continue;}const stat=await fs.lstat(absolute);if(stat.isSymbolicLink()){excluded.push({path:relative,reason:"symbolic-link"});continue;}if(entry.isDirectory()){await walk(absolute,relative);continue;}if(!entry.isFile())continue;if(++count>this.maxFiles)throw Object.assign(new Error("Проект превышает лимит файлов безопасной инвентаризации."),{code:"CLEANUP_FILE_LIMIT"});if(!inScope(relative)){excluded.push({path:relative,reason:"outside-scope"});continue;}const content=stat.size<=this.maxTextBytes?await fs.readFile(absolute):null,hash=content?hashBuffer(content):await hashLargeFile(absolute,signal),extension=path.extname(entry.name).toLowerCase();files.push({path:relative,size:stat.size,hash,extension,protected:isProtected(relative),text:content&&this.#isText(content)?content.toString("utf8"):null});totalBytes+=stat.size;onProgress({files:files.length,bytes:totalBytes,path:relative});}};
    await walk(root);
    if(process.platform==="win32"){
      const names=new Map();for(const file of files){const key=file.path.toLowerCase(),group=names.get(key)||[];group.push(file);names.set(key,group);}
      for(const group of names.values())if(group.length>1)for(const file of group){file.protected=true;excluded.push({path:file.path,reason:"ambiguous-windows-case"});}
    }
    const sourceAnchor={schemaVersion:1,root,createdAt:new Date().toISOString(),digest:hashBuffer(Buffer.from(JSON.stringify(files.map(({path,size,hash})=>({path,size,hash}))))),files:files.map(({path,size,hash,protected:isProtectedFile})=>({path,size,hash,protected:isProtectedFile})),excluded};
    return {sourceAnchor,files,candidates:this.#candidates(files,settings),stats:{files:files.length,bytes:totalBytes,excluded:excluded.length}};
  }
  #isText(buffer){const sample=buffer.subarray(0,Math.min(buffer.length,4096));for(const byte of sample)if(byte===0)return false;return true;}
  #candidates(files,settings){
    const categories=new Set(settings.categories||[]),allText=files.filter(item=>item.text!==null).map(item=>item.text).join("\n"),candidates=[],normal=settings.depth!=="fast",deep=settings.depth==="deep";
    const add=(file,category,kind,status,reason,evidence=[],operationType="delete",impactPaths=[file.path])=>{if(file.protected||!categories.has(category))return;const candidate={candidateId:`candidate-${crypto.randomUUID()}`,revision:1,path:file.path,category,kind,status,reason,evidence,operationType,size:file.size,beforeHash:file.hash,impact:{paths:[...new Set(impactPaths)],scenarios:[]}};const presentation=require("./finding-presentation").capture(candidate);if(presentation)candidate.reasonPresentation=presentation;candidates.push(candidate);};
    for(const file of files){const name=path.posix.basename(file.path),extension=file.extension;
      if(categories.has("artifacts")&&TEMP_RE.test(file.path))add(file,"artifacts","generated-or-temporary","NEEDS_VERIFICATION","Путь или расширение похоже на воспроизводимый либо временный результат.",[{kind:"path-pattern",value:file.path}]);
      if(categories.has("files")&&file.size===0&&!/^(?:\.gitkeep|\.keep|package-lock\.json)$/i.test(name))add(file,"files","empty-file","NEEDS_VERIFICATION","Пустой файл может быть значимым маркером; перед удалением нужны проверка использования и подтверждение.",[{kind:"size",value:0}]);
      if(normal&&categories.has("resources")&&RESOURCE_EXTENSIONS.has(extension)&&!allText.includes(name))add(file,"resources","unreferenced-resource","NEEDS_VERIFICATION","Имя ресурса не найдено в текстовой части выбранной области.",[{kind:"no-text-reference",value:name}]);
      if(categories.has("styles")&&STYLE_EXTENSIONS.has(extension)&&file.text!==null&&file.text.trim()==="")add(file,"styles","empty-style","NEEDS_VERIFICATION","Пустой файл стилей может использоваться как точка подключения; требуется проверка ссылок.",[{kind:"empty-content",value:true}]);
      if(categories.has("localization")&&LOCALIZATION_RE.test(file.path)&&file.size===0)add(file,"localization","empty-localization","NEEDS_VERIFICATION","Пустой файл локализации может требоваться загрузчику; требуется проверка ссылок.",[{kind:"empty-content",value:true}]);
      if(normal&&categories.has("code")&&SOURCE_EXTENSIONS.has(extension)&&!ENTRY_NAMES.has(name)&&file.text!==null){const stem=path.posix.basename(name,extension);if(stem.length>2){const escaped=stem.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),references=(allText.match(new RegExp(escaped,"g"))||[]).length;if(references<=1)add(file,"code","unreferenced-source-file","NEEDS_VERIFICATION","Имя исходного модуля не найдено за пределами самого файла.",[{kind:"name-reference-count",value:references}]);}}
      if(normal&&categories.has("test-leftovers")&&TEST_LEFTOVER_RE.test(file.path))add(file,"test-leftovers","test-leftover","NEEDS_VERIFICATION","Файл похож на устаревший тестовый остаток; требуется доказать, что он не входит в актуальный набор проверок.",[{kind:"path-pattern",value:file.path}]);
      if(deep&&categories.has("adapters")&&ADAPTER_RE.test(file.path))add(file,"adapters","legacy-adapter-file","NEEDS_VERIFICATION","Путь похож на переходный или устаревший адаптер; требуется проверить все точки вызова.",[{kind:"path-pattern",value:file.path}]);
      if(deep&&categories.has("feature-flags")&&file.text&&FEATURE_FLAG_RE.test(file.text))add(file,"feature-flags","feature-flag-review","DEFERRED","В файле обнаружены признаки устаревших флагов. Нужна точечная правка, поэтому удаление всего файла запрещено.",[{kind:"content-pattern",value:"feature-flag"}],"edit-required");
      if(deep&&categories.has("compatibility")&&COMPATIBILITY_RE.test(file.path))add(file,"compatibility","compatibility-file","NEEDS_VERIFICATION","Файл похож на слой совместимости; удалять можно только после проверки поддерживаемых версий.",[{kind:"path-pattern",value:file.path}]);
      if(deep&&categories.has("public-contracts")&&PUBLIC_CONTRACT_RE.test(file.path))add(file,"public-contracts","public-contract-review","PROTECTED","Публичный контракт найден и по умолчанию защищён от автоматического удаления.",[{kind:"path-pattern",value:file.path}],"protected-review");
      if(deep&&categories.has("migrations")&&MIGRATION_RE.test(file.path))add(file,"migrations","migration-review","PROTECTED","Миграция найдена и по умолчанию защищена от автоматического удаления.",[{kind:"path-pattern",value:file.path}],"protected-review");
      if(deep&&categories.has("configuration")&&CONFIG_RE.test(file.path))add(file,"configuration","configuration-review","DEFERRED","Конфигурационный файл требует смыслового разбора; удаление всего файла не допускается автоматически.",[{kind:"path-pattern",value:file.path}],"edit-required");
    }
    if(normal&&categories.has("dependencies")){const manifest=files.find(item=>item.path==="package.json"&&item.text);if(manifest){try{const pkg=JSON.parse(manifest.text),lockfiles=new Set(["package-lock.json","npm-shrinkwrap.json","yarn.lock","pnpm-lock.yaml","bun.lock","bun.lockb"]),dependencyMetadata=new Set(["package.json",...lockfiles]),usageText=[JSON.stringify(pkg.scripts||{}),...files.filter(item=>item.text&&!dependencyMetadata.has(item.path)).map(item=>item.text)].join("\n"),names=[...Object.keys(pkg.dependencies||{}),...Object.keys(pkg.devDependencies||{})],unused=names.filter(name=>{const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");return !new RegExp(escaped).test(usageText);}),impactPaths=[manifest.path,...files.filter(item=>lockfiles.has(item.path)).map(item=>item.path)];if(unused.length)add(manifest,"dependencies","unused-dependencies","DEFERRED","В манифесте есть зависимости без текстовых ссылок. Нужна точечная правка манифеста и lock-файла, поэтому файл целиком не удаляется.",unused.map(value=>({kind:"dependency-name",value})),"manifest-update",impactPaths);}catch(_){}}}
    return candidates;
  }
}

module.exports={CleanupInventoryService,hashBuffer,inside};
