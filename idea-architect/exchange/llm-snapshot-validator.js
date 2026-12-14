"use strict";

const fs=require("fs/promises");
const fsSync=require("fs");
const path=require("path");
const crypto=require("crypto");
const {TextDecoder}=require("util");
const {LIMITS}=require("./limits");
const {canonicalArchivePath}=require("./archive-path-policy");
const {PATHS,compareCanonicalPaths,resultFingerprint}=require("./package-format");
const {identity,secretVerdict,mediaClass,sensitiveFileName}=require("./project-snapshot-policy");

const ASSEMBLY_FILES=Object.freeze({
  files:"FILES",
  overview:"PROJECT_OVERVIEW.md",
  report:"SELECTION_REPORT.md",
  result:"LLM_RESULT.json"
});
const MAX_RESULT_BYTES=8*1024*1024;
const MAX_REPORT_BYTES=8*1024*1024;
const SECRET_SAMPLE_BYTES=256*1024;

function inside(root,target){const relative=path.relative(path.resolve(root),path.resolve(target));return relative===""||(!relative.startsWith("..")&&!path.isAbsolute(relative));}
function issue(code,message,details={}){return {code,message,details};}
function safeRelative(value){
  const relative=String(value||"").replace(/\\/gu,"/").normalize("NFC").replace(/^FILES\//u,"");
  canonicalArchivePath(`${PATHS.programFiles}/${relative}`);
  return relative;
}
async function boundedUtf8(file,maxBytes,label){
  const stat=await fs.lstat(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>maxBytes)throw new Error(`${label} отсутствует, не является обычным файлом или превышает лимит.`);
  const bytes=await fs.readFile(file);
  try{return new TextDecoder("utf-8",{fatal:true}).decode(bytes);}
  catch(_){throw new Error(`${label} должен быть корректным UTF-8.`);}
}
async function walkFiles(root){
  const files=[];
  async function walk(directory,relativeDirectory=""){
    const items=await fs.readdir(directory,{withFileTypes:true});
    for(const item of items){
      const relative=path.posix.join(relativeDirectory,item.name).normalize("NFC"),absolute=path.join(directory,item.name),stat=await fs.lstat(absolute,{bigint:true});
      if(stat.isSymbolicLink())throw new Error("Сборка содержит символическую ссылку или junction.");
      if(stat.isDirectory()){await walk(absolute,relative);continue;}
      if(!stat.isFile())throw new Error("Сборка содержит специальный объект файловой системы.");
      const canonical=safeRelative(relative);
      if(canonical!==relative)throw new Error("Сборка содержит неканонический относительный путь.");
      files.push({path:canonical,absolute_path:absolute,stat});
    }
  }
  await walk(root);
  files.sort((left,right)=>compareCanonicalPaths(left.path,right.path));
  return files;
}
async function inspectPair({projectRoot,stagingFilesRoot,item}){
  const source=path.resolve(projectRoot,...item.path.split("/")),destination=path.resolve(item.absolute_path);
  if(!inside(projectRoot,source)||!inside(stagingFilesRoot,destination))throw new Error("Выбранный путь вышел за границы разрешённой папки.");
  const [sourceReal,destinationReal]=await Promise.all([fs.realpath(source),fs.realpath(destination)]);
  const projectReal=await fs.realpath(projectRoot),stagingReal=await fs.realpath(stagingFilesRoot);
  if(!inside(projectReal,sourceReal)||!inside(stagingReal,destinationReal))throw new Error("Выбранный путь проходит через ссылку за пределы разрешённой папки.");
  const sourceStat=await fs.lstat(source,{bigint:true}),destinationStat=await fs.lstat(destination,{bigint:true});
  if(!sourceStat.isFile()||sourceStat.isSymbolicLink()||!destinationStat.isFile()||destinationStat.isSymbolicLink())throw new Error("Выбранный объект не является обычным файлом.");
  if(sourceStat.size!==destinationStat.size)throw new Error("Скопированный файл отличается от исходного по размеру.");
  const hashSource=crypto.createHash("sha256"),hashDestination=crypto.createHash("sha256");
  const declaredText=mediaClass(item.path)==="text",decoder=new TextDecoder("utf-8",{fatal:true});
  let textCarry="",secret="none",validUtf8=true,bytes=0;
  const sourceHandle=await fs.open(source,fsSync.constants.O_RDONLY|(fsSync.constants.O_NOFOLLOW||0));
  const destinationHandle=await fs.open(destination,fsSync.constants.O_RDONLY|(fsSync.constants.O_NOFOLLOW||0));
  try{
    const sourceStream=sourceHandle.createReadStream({autoClose:false}),destinationStream=destinationHandle.createReadStream({autoClose:false});
    const sourceIterator=sourceStream[Symbol.asyncIterator](),destinationIterator=destinationStream[Symbol.asyncIterator]();
    while(true){
      const [left,right]=await Promise.all([sourceIterator.next(),destinationIterator.next()]);
      if(left.done||right.done){if(left.done!==right.done)throw new Error("Скопированный файл отличается от исходного.");break;}
      if(!left.value.equals(right.value))throw new Error("Скопированный файл отличается от исходного по содержимому.");
      bytes+=left.value.length;
      if(bytes>LIMITS.entry.hardBytes)throw new Error("Выбранный файл превышает жёсткий лимит снимка.");
      hashSource.update(left.value);hashDestination.update(right.value);
      if(declaredText&&validUtf8){
        try{
          const decoded=decoder.decode(left.value,{stream:true}),sample=(textCarry+decoded).slice(-SECRET_SAMPLE_BYTES),next=secretVerdict(sample);
          if(next==="high"||(next==="heuristic"&&secret==="none"))secret=next;
          textCarry=sample.slice(-4096);
        }catch(_){validUtf8=false;textCarry="";secret="none";}
      }
    }
    if(declaredText&&validUtf8){try{textCarry+=decoder.decode();const final=secretVerdict(textCarry);if(final==="high"||(final==="heuristic"&&secret==="none"))secret=final;}catch(_){validUtf8=false;textCarry="";secret="none";}}
    const sourceAfter=identity(await sourceHandle.stat({bigint:true})),destinationAfter=identity(await destinationHandle.stat({bigint:true}));
    if(sourceAfter.size!==Number(sourceStat.size)||sourceAfter.mtime_ns!==String(sourceStat.mtimeNs)||destinationAfter.size!==Number(destinationStat.size)||destinationAfter.mtime_ns!==String(destinationStat.mtimeNs))throw new Error("Файл изменился во время проверки.");
  }finally{await sourceHandle.close();await destinationHandle.close();}
  const sha256=hashSource.digest("hex");
  if(hashDestination.digest("hex")!==sha256)throw new Error("Хэш копии не совпадает с исходным файлом.");
  return {path:item.path,absolute_path:destination,real_path:destinationReal,real_root:stagingReal,byte_length:bytes,sha256,media_class:declaredText&&validUtf8?"text":"binary",identity:identity(destinationStat),secret:declaredText&&validUtf8?secret:"none",unsupported_text_encoding:declaredText&&!validUtf8};
}
function parseResult(text,mode){
  let value;try{value=JSON.parse(text);}catch(_){throw new Error("LLM_RESULT.json содержит некорректный JSON.");}
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("LLM_RESULT.json должен содержать объект.");
  if(value.status!=="complete")throw new Error(`LLM завершила сборку со статусом ${String(value.status||"missing")}, а требуется complete.`);
  if(value.mode!==mode)throw new Error("LLM_RESULT.json содержит другой режим сборки.");
  if(typeof value.summary!=="string"||!value.summary.trim())throw new Error("LLM_RESULT.json не содержит итогового описания.");
  if(!Array.isArray(value.files)||value.files.length>LIMITS.entries.hard)throw new Error("LLM_RESULT.json содержит недопустимый список файлов.");
  const files=value.files.map(entry=>{
    if(!entry||typeof entry!=="object"||Array.isArray(entry))throw new Error("LLM_RESULT.json содержит некорректную запись файла.");
    const source=safeRelative(entry.source),destination=safeRelative(entry.destination);
    if(source!==destination)throw new Error("В снимке нужно сохранять исходный относительный путь каждого файла.");
    const reason=String(entry.reason||"").trim();if(!reason||reason.length>1000)throw new Error("Для каждого выбранного файла нужна краткая причина.");
    return {source,destination,reason};
  });
  const warnings=Array.isArray(value.warnings)?value.warnings.map(item=>String(item).slice(0,1000)).slice(0,100):[];
  const securityReviews=(Array.isArray(value.security_reviews)?value.security_reviews:[]).map(entry=>{
    if(!entry||typeof entry!=="object"||Array.isArray(entry))throw new Error("LLM_RESULT.json содержит некорректное решение по проверке безопасности.");
    const reviewPath=safeRelative(entry.path),decision=String(entry.decision||"").trim().toLowerCase(),reason=String(entry.reason||"").trim();
    if(!["include","exclude"].includes(decision))throw new Error("Решение по кандидату безопасности должно быть include или exclude.");
    if(reason.length<10||reason.length>1000)throw new Error("Для решения по кандидату безопасности требуется содержательное краткое обоснование.");
    return {path:reviewPath,decision,reason};
  });
  if(new Set(securityReviews.map(item=>item.path)).size!==securityReviews.length)throw new Error("LLM_RESULT.json содержит повторяющиеся решения по кандидатам безопасности.");
  return {status:"complete",mode,summary:value.summary.trim(),files,warnings,security_reviews:securityReviews};
}

async function validateLlmSnapshotAssembly({projectRoot,stagingRoot,mode,filesDirectory="FILES"}={}){
  const issues=[];
  const resolvedProject=path.resolve(projectRoot),resolvedStaging=path.resolve(stagingRoot),preferredFilesRoot=path.join(resolvedStaging,filesDirectory),legacyFilesRoot=path.join(resolvedStaging,ASSEMBLY_FILES.files);
  const filesRoot=fsSync.existsSync(preferredFilesRoot)?preferredFilesRoot:legacyFilesRoot,actualFilesDirectory=path.basename(filesRoot);
  let overview="",report="",result=null,actual=[];
  const allowed=new Set([...Object.values(ASSEMBLY_FILES),actualFilesDirectory]);
  try{
    const top=await fs.readdir(resolvedStaging,{withFileTypes:true});
    const unexpected=top.filter(item=>!allowed.has(item.name)).map(item=>item.name);
    if(unexpected.length)issues.push(issue("unexpected_output","Во временной папке есть объекты вне обязательной структуры."));
    const filesStat=await fs.lstat(filesRoot);if(!filesStat.isDirectory()||filesStat.isSymbolicLink())throw new Error("FILES должна быть обычной папкой.");
    overview=await boundedUtf8(path.join(resolvedStaging,ASSEMBLY_FILES.overview),LIMITS.parser.overviewBytes,"PROJECT_OVERVIEW.md");
    report=await boundedUtf8(path.join(resolvedStaging,ASSEMBLY_FILES.report),MAX_REPORT_BYTES,"SELECTION_REPORT.md");
    result=parseResult(await boundedUtf8(path.join(resolvedStaging,ASSEMBLY_FILES.result),MAX_RESULT_BYTES,"LLM_RESULT.json"),mode);
    if(overview.includes(resolvedProject)||overview.includes(resolvedStaging)||report.includes(resolvedProject)||report.includes(resolvedStaging))issues.push(issue("identity_disclosure","Обзор или отчёт содержит абсолютный локальный путь."));
    actual=await walkFiles(filesRoot);
  }catch(error){issues.push(issue("assembly_structure",error.message));}
  if(issues.length)return {ok:false,issues};
  const declared=result.files.map(item=>item.destination),actualPaths=actual.map(item=>item.path);
  if(new Set(declared).size!==declared.length)issues.push(issue("duplicate_manifest","В LLM_RESULT.json повторяются пути файлов."));
  if(declared.length!==actualPaths.length||declared.some((value,index)=>value!==actualPaths[index])){
    const sorted=[...declared].sort(compareCanonicalPaths);
    if(sorted.length!==actualPaths.length||sorted.some((value,index)=>value!==actualPaths[index]))issues.push(issue("manifest_mismatch","Список файлов в LLM_RESULT.json не совпадает с содержимым FILES."));
  }
  if(!actual.length)issues.push(issue("empty_selection","LLM не выбрала ни одного файла проекта."));
  if(actual.length>LIMITS.entries.hard)issues.push(issue("file_count_limit","Сборка превышает жёсткий лимит количества файлов."));
  const reviewsByPath=new Map(result.security_reviews.map(item=>[item.path,item]));
  const entries=[];const securityCandidates=[];let totalBytes=0,unsupportedTextEncoding=0,binaryFiles=0;
  for(const item of actual){
    try{
      const inspected=await inspectPair({projectRoot:resolvedProject,stagingFilesRoot:filesRoot,item});
      totalBytes+=inspected.byte_length;
      if(totalBytes>LIMITS.cumulative.hardBytes){issues.push(issue("total_size_limit","Сборка превышает жёсткий суммарный лимит."));break;}
      const signals=[];
      if(sensitiveFileName(path.posix.basename(item.path)))signals.push("sensitive_name");
      if(inspected.secret!=="none")signals.push(`content_${inspected.secret}`);
      if(signals.length){
        const review=reviewsByPath.get(item.path)||null;
        securityCandidates.push({path:item.path,signals,decision:review?.decision||null,reason:review?.reason||null});
        if(!review){continue;}
        if(review.decision==="exclude"){
          issues.push(issue("security_decision_mismatch",`LLM решила исключить ${item.path}, но файл всё ещё находится в FILES.`,{path:item.path,signals,decision:"exclude"}));
          continue;
        }
      }
      if(inspected.unsupported_text_encoding)unsupportedTextEncoding+=1;
      if(inspected.media_class==="binary")binaryFiles+=1;
      entries.push(inspected);
    }catch(error){issues.push(issue("file_validation",`${item.path}: ${error.message}`));}
  }
  const unresolved=securityCandidates.filter(item=>!item.decision);
  if(unresolved.length)issues.push(issue("security_review_required",`Canvas нашёл ${unresolved.length} кандидат(а/ов). LLM должна сама исследовать каждый и решить: include или exclude.`,{candidates:unresolved.map(({path,signals})=>({path,signals}))}));
  if(issues.length)return {ok:false,issues,diagnostics:{file_count:actual.length,total_bytes:totalBytes,security_candidates:securityCandidates}};
  const files=entries.map(({path,byte_length,sha256,media_class})=>({path,byte_length,sha256,media_class}));
  return {
    ok:true,overview:overview.replace(/\r\n?/gu,"\n").trim()+"\n",report:report.replace(/\r\n?/gu,"\n").trim()+"\n",result,entries,
    inventory_fingerprint:resultFingerprint(files),
    warnings:{file_count:entries.length>LIMITS.entries.warning,total_bytes:totalBytes>LIMITS.cumulative.warningBytes,binary_residual:binaryFiles>0,unsupported_text_encoding:unsupportedTextEncoding,security_reviewed:securityCandidates.length},
    selection:{mode,safe_file_count:null,selected_file_count:entries.length,omitted_file_count:null,summary:result.summary,warnings:result.warnings,security_reviews:result.security_reviews},
    totals:{file_count:entries.length,total_bytes:totalBytes,binary_files:binaryFiles,unsupported_text_encoding:unsupportedTextEncoding,security_reviewed:securityCandidates.length}
  };
}

module.exports={ASSEMBLY_FILES,validateLlmSnapshotAssembly,parseResult,walkFiles,inspectPair};
