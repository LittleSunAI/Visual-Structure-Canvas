"use strict";
const fs=require("fs/promises"),path=require("path"),crypto=require("crypto");
const {validateProjectDocument}=require("../project-workflow/strict-json-documents");
const hash=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==="object"?Object.fromEntries(Object.keys(value).sort().filter(key=>value[key]!==undefined).map(key=>[key,canonical(value[key])])):value;
const fail=(message,code="UI_HANDOFF_PACKAGE_CONFLICT")=>Object.assign(new Error(message),{code});
function address(workingRoot,taskId,handoffId){
  if(!path.isAbsolute(workingRoot||"")||![taskId,handoffId].every(value=>typeof value==="string"&&/^[a-zA-Z0-9_-]{1,100}$/.test(value)))throw fail("Недопустимый адрес передачи.");
  const relativeRoot=`ui-design-input/${taskId}/${handoffId}`;
  return {root:path.join(workingRoot,relativeRoot),relativeRoot};
}
async function checkedPath(workingRoot,relative){
  const base=path.resolve(workingRoot),target=path.resolve(base,relative),back=path.relative(base,target);
  if(!back||back.startsWith("..")||path.isAbsolute(back))throw fail("Путь передачи выходит из проекта.");
  let current=base;
  for(const segment of ["",...back.split(path.sep)]){
    if(segment)current=path.join(current,segment);
    try{if((await fs.lstat(current)).isSymbolicLink())throw fail("Каталог передачи не должен быть ссылкой.");}catch(error){if(error.code!=="ENOENT")throw error;}
  }
  return target;
}
async function readPreparedImplementation({workingRoot,taskId,handoffId,projectId}){
  const {root,relativeRoot}=address(workingRoot,taskId,handoffId);
  await checkedPath(workingRoot,relativeRoot);
  let packet;
  try{packet=JSON.parse(await fs.readFile(await checkedPath(workingRoot,`${relativeRoot}/PACKAGE.json`),"utf8"));}
  catch(error){if(error.code==="ENOENT")return null;throw fail("Не удалось проверить сохранённый пакет передачи.");}
  if(packet.format!=="vsc.ui-design.handoff.v1"||packet.projectId!==String(projectId)||packet.taskId!==taskId||packet.handoffId!==handoffId||!Array.isArray(packet.files))throw fail("Сохранённый пакет принадлежит другой передаче.");
  const {checksum,...payload}=packet;
  if(checksum!==hash(JSON.stringify(canonical(payload))))throw fail("Manifest готового пакета повреждён.");
  validateProjectDocument("CURRENT_TASK",packet.currentTask);
  if(packet.files.length!==packet.currentTask.materials.length||new Set(packet.files.map(file=>file.path)).size!==packet.files.length)throw fail("Неполный manifest передачи.");
  for(const file of packet.files){
    if(typeof file.path!=="string"||!file.path.startsWith(relativeRoot+"/")||!packet.currentTask.materials.includes(file.path))throw fail("Недопустимый файл пакета.");
    const bytes=await fs.readFile(await checkedPath(root,file.path.slice(relativeRoot.length+1)));
    if(hash(bytes)!==file.sha256)throw fail("Готовый пакет передачи изменился.");
  }
  return {root,relativeRoot,currentTask:packet.currentTask,settingsSnapshot:packet.settingsSnapshot,inputHash:packet.inputHash,checksum:packet.checksum};
}
async function publishPreparedImplementation({store,sourceRoot,workingRoot,taskId,handoffId,projectId,checksum}){
  const source=await readPreparedImplementation({workingRoot:sourceRoot,taskId,handoffId,projectId});
  if(!source||source.checksum!==checksum)throw fail("Зарезервированный исходный пакет передачи изменился.");
  const {root,relativeRoot}=address(workingRoot,taskId,handoffId);
  return store.serial(taskId,async()=>{
    const existing=await readPreparedImplementation({workingRoot,taskId,handoffId,projectId});
    if(existing){if(existing.checksum!==checksum)throw fail("Рабочая передача содержит другой пакет.");return existing;}
    await checkedPath(workingRoot,relativeRoot);
    try{await fs.lstat(root);throw fail("Неподтверждённый рабочий пакет сохранён для сверки.","UI_HANDOFF_PACKAGE_UNCONFIRMED");}catch(error){if(error.code!=="ENOENT")throw error;}
    await fs.mkdir(path.dirname(root),{recursive:true});const temporary=await fs.mkdtemp(root+".preparing-");
    try{
      const packet=JSON.parse(await fs.readFile(await checkedPath(source.root,"PACKAGE.json"),"utf8"));
      if(packet.checksum!==checksum)throw fail("Исходный manifest передачи изменился перед копированием.");
      for(const file of packet.files){
        const relative=file.path.slice(relativeRoot.length+1),bytes=await fs.readFile(await checkedPath(source.root,relative));
        if(hash(bytes)!==file.sha256)throw fail("Исходный материал передачи изменился при публикации.");
        const destination=await checkedPath(temporary,relative);await fs.mkdir(path.dirname(destination),{recursive:true});
        const handle=await fs.open(destination,"wx");try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
      }
      if((await readPreparedImplementation({workingRoot:sourceRoot,taskId,handoffId,projectId})).checksum!==checksum)throw fail("Исходный manifest передачи изменился при публикации.");
      const marker=await fs.open(path.join(temporary,"PACKAGE.json"),"wx");try{await marker.writeFile(JSON.stringify(packet,null,2)+"\n");await marker.sync();}finally{await marker.close();}
      try{await fs.rename(temporary,root);}catch(error){if(!["EEXIST","ENOTEMPTY","EPERM"].includes(error.code))throw error;const saved=await readPreparedImplementation({workingRoot,taskId,handoffId,projectId});if(!saved||saved.checksum!==checksum)throw fail("Конфликт публикации рабочей передачи.");}
      return readPreparedImplementation({workingRoot,taskId,handoffId,projectId});
    }finally{await checkedPath(workingRoot,path.relative(path.resolve(workingRoot),temporary));await fs.rm(temporary,{recursive:true,force:true,maxRetries:3}).catch(()=>{});}
  });
}
async function prepareFrozenImplementation({store,state,workingRoot,handoffId,instruction,build}){
  const {root,relativeRoot}=address(workingRoot,state.taskId,handoffId);
  require('./instruction-parts').parts(state);
  const basis={title:state.title,instruction,settings:state.settings,...(state.instructionSet?{instructionSetHash:state.instructionSetHash}:{}),documents:state.documents,screens:state.screens,themes:state.themes,currentAssembly:state.currentAssembly,materials:state.materials,workingPreviews:state.workingPreviews,plan:state.plan,sceneSelections:state.sceneSelections,preparation:require("./preparation-snapshot").preparationSnapshot(state)};
  const inputHash=hash(JSON.stringify(canonical(basis)));
  return store.serial(state.taskId,async()=>{
    const saved=await readPreparedImplementation({workingRoot,taskId:state.taskId,handoffId,projectId:store.projectId});
    if(saved){if(saved.inputHash!==inputHash)throw fail("Адрес передачи уже опубликован с другим содержимым. Используй новую передачу для нового поручения.");return saved;}
    await checkedPath(workingRoot,relativeRoot);
    try{await fs.lstat(root);throw fail("Прежний пакет не имеет подтверждённого manifest; он сохранён для native сверки.","UI_HANDOFF_PACKAGE_UNCONFIRMED");}catch(error){if(error.code!=="ENOENT")throw error;}
    await fs.mkdir(path.dirname(root),{recursive:true});
    const temporary=await fs.mkdtemp(root+".preparing-");
    try{
    // No native binding sees a partial directory. Each final address is published once.
    const value=await build(temporary,relativeRoot);
    validateProjectDocument("CURRENT_TASK",value.currentTask);
    const files=[];
    for(const relative of value.currentTask.materials){
      if(!relative.startsWith(relativeRoot+"/"))throw fail("Материал выходит из пакета.");
      const local=relative.slice(relativeRoot.length+1),filename=await checkedPath(temporary,local);
      const handle=await fs.open(filename,"r+");
      try{const bytes=await handle.readFile();files.push({path:relative,sha256:hash(bytes)});await handle.sync();}finally{await handle.close();}
    }
    const packet={format:"vsc.ui-design.handoff.v1",projectId:String(store.projectId),taskId:state.taskId,handoffId,inputHash,settingsSnapshot:structuredClone(state.settings),currentTask:value.currentTask,files};
    packet.checksum=hash(JSON.stringify(canonical(packet)));
    const marker=await fs.open(path.join(temporary,"PACKAGE.json"),"wx");
    try{await marker.writeFile(JSON.stringify(packet,null,2)+"\n");await marker.sync();}finally{await marker.close();}
    try{await fs.rename(temporary,root);}catch(error){
      // Another native store instance may have published the same complete address.
      if(!["EEXIST","ENOTEMPTY","EPERM"].includes(error.code))throw error;
      const existing=await readPreparedImplementation({workingRoot,taskId:state.taskId,handoffId,projectId:store.projectId});
      if(!existing||existing.inputHash!==inputHash)throw fail("Конфликт публикации готового пакета передачи.");
    }
    return readPreparedImplementation({workingRoot,taskId:state.taskId,handoffId,projectId:store.projectId});
    }finally{
      // This invocation created the unbound temporary directory. Never remove the published address.
      const relative=path.relative(path.resolve(workingRoot),temporary);
      await checkedPath(workingRoot,relative);
      await fs.rm(temporary,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
    }
  });
}
module.exports={prepareFrozenImplementation,readPreparedImplementation,publishPreparedImplementation,resolvePackageFile:checkedPath};
