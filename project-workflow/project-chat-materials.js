"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");
const config=require('../codex/attachment-config');
const {isFrozenPromptSnapshot,validateLocalizedPromptSnapshot}=require('../localization/prompt-snapshot-contract');
const {readBoundedBuffer}=require('../multi-project/bounded-file-read');

const fail=(code,message)=>Object.assign(new Error(message),{code});
async function plainPath(root,file){
  const relative=path.relative(root,file);
  if(relative.startsWith('..')||path.isAbsolute(relative))throw fail('CHAT_MATERIAL_SCOPE','Материал вне хранилища задачи.');
  let current=root;
  for(const part of ['',...relative.split(path.sep).filter(Boolean)]){
    if(part)current=path.join(current,part);
    try{if((await fs.lstat(current)).isSymbolicLink())throw fail('CHAT_MATERIAL_LINK','Ссылки в хранилище материалов не поддерживаются.');}catch(error){if(error.code!=='ENOENT')throw error;}
  }
}
async function materialBytes(file,{maxBytes,signal}={}){
  const before=await fs.lstat(file);
  if(!before.isFile()||before.isSymbolicLink())throw fail('CHAT_MATERIAL_LINK','Прикрепите обычный файл, без ссылки.');
  if(before.size>maxBytes)throw fail('READ_LIMIT','Превышен размер прикреплённого файла.');
  const handle=await fs.open(file,'r');
  try{
    const opened=await handle.stat(),content=await readBoundedBuffer(handle,{maxBytes,signal}),after=await handle.stat(),current=await fs.lstat(file);
    if(!['dev','ino','size','mtimeMs','ctimeMs'].every(key=>before[key]===opened[key]&&opened[key]===after[key]&&after[key]===current[key])||current.isSymbolicLink())throw fail('CHAT_MATERIAL_CHANGED','Файл изменился во время прикрепления. Повторите выбор.');
    return content;
  }finally{await handle.close();}
}

// A user-selected material is copied once into this task's document storage.
// Models receive the copy as a read-only attachment through the shared chat service.
async function captureChatMaterials({documentRoot,taskId,attachments=[],signal,maxFileBytes=config.maxFileBytes,maxTotalBytes=config.maxTotalBytes}){
  if(!Array.isArray(attachments))throw new Error("Список прикреплённых файлов некорректен.");
  if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(String(taskId||''))||!path.isAbsolute(documentRoot))throw fail('CHAT_MATERIAL_SCOPE','Не определено хранилище материалов задачи.');
  if(attachments.length>config.maxFiles||!Number.isSafeInteger(maxFileBytes)||maxFileBytes<1||maxFileBytes>config.maxFileBytes||!Number.isSafeInteger(maxTotalBytes)||maxTotalBytes<1||maxTotalBytes>config.maxTotalBytes)throw fail('READ_LIMIT','Превышен лимит материалов.');
  const result=[];let total=0;
  for(const item of attachments){
    signal?.throwIfAborted();
    const sourcePath=String(item?.sourcePath||"");
    if(!path.isAbsolute(sourcePath))throw new Error("У прикреплённого файла отсутствует полный путь.");
    const extension=path.extname(sourcePath).toLowerCase();
    if(!config.imageExtensions.has(extension)&&!config.textExtensions.has(extension)&&!config.documentExtensions.has(extension))throw fail('CHAT_MATERIAL_TYPE','Этот формат вложения не поддерживается.');
    if(total>=maxTotalBytes)throw fail('READ_LIMIT','Превышен общий размер материалов.');
    const content=await materialBytes(sourcePath,{maxBytes:Math.min(maxFileBytes,maxTotalBytes-total),signal}),contentHash=crypto.createHash("sha256").update(content).digest("hex");total+=content.length;
    const name=path.basename(sourcePath),directory=path.join(documentRoot,"materials",taskId,contentHash);
    const snapshotPath=path.join(directory,name);
    await plainPath(documentRoot,snapshotPath);
    await fs.mkdir(directory,{recursive:true});
    await plainPath(documentRoot,snapshotPath);
    try{await fs.writeFile(snapshotPath,content,{flag:"wx"});}catch(error){if(error.code!=="EEXIST")throw error;const existing=await materialBytes(snapshotPath,{maxBytes:maxFileBytes,signal});if(!existing.equals(content))throw fail('CHAT_MATERIAL_CHANGED','Сохранённая копия материала изменилась.');}
    await plainPath(documentRoot,snapshotPath);
    result.push({name,sourcePath,snapshotPath,size:content.length,contentHash:"sha256:"+contentHash});
  }
  return result;
}

function channelMaterials(history,channel){
  const byPath=new Map();
  for(const item of history||[])if(item.channel===channel)for(const file of item.metadata?.attachments||[])byPath.set(file.snapshotPath||file.sourcePath,file);
  return [...byPath.values()];
}
// Keep earlier files readable without reattaching them on every reply.
// A replacement remote thread receives all channel materials again.
function channelMaterialDelivery(history,channel,hasThread){
  const all=channelMaterials(history,channel);
  const current=(history||[]).filter(item=>item.channel===channel&&item.role==="user").at(-1)?.metadata?.attachments||[];
  return {attachments:hasThread?current:all,replacementAttachments:all,readablePaths:all.map(file=>file.snapshotPath)};
}
async function verifiedMaterialDelivery({documentRoot,taskId,materials=[],signal}){
  if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(String(taskId||''))||!path.isAbsolute(documentRoot))throw fail('CHAT_MATERIAL_SCOPE','Не определено хранилище материалов задачи.');
  if(!Array.isArray(materials)||materials.length>config.maxFiles)throw fail('READ_LIMIT','Превышен лимит материалов.');
  let total=0;const output=[];
  for(const item of materials){
    if(typeof item?.name!=='string'||path.basename(item.name)!==item.name||!/^sha256:[a-f0-9]{64}$/.test(item.contentHash||'')||!Number.isSafeInteger(item.size)||item.size<0||item.size>config.maxFileBytes)throw fail('CHAT_MATERIAL_SCOPE','Некорректная квитанция материала.');
    const expected=path.join(documentRoot,'materials',taskId,item.contentHash.slice(7),item.name);
    if(path.resolve(item.snapshotPath||'')!==path.resolve(expected))throw fail('CHAT_MATERIAL_SCOPE','Материал принадлежит другой задаче.');
    await plainPath(documentRoot,expected);
    const content=await materialBytes(expected,{maxBytes:Math.min(config.maxFileBytes,config.maxTotalBytes-total),signal});total+=content.length;
    if(content.length!==item.size||'sha256:'+crypto.createHash('sha256').update(content).digest('hex')!==item.contentHash)throw fail('CHAT_MATERIAL_CHANGED','Сохранённый материал не соответствует принятой копии.');
    output.push({name:item.name,sourcePath:expected,size:item.size,contentHash:item.contentHash});
  }
  return output;
}
function retainedChatMaterials(materials=[],history=[]){
  const all=new Map();
  for(const item of [...materials,...history.flatMap(message=>message.materials||[])]){
    if(typeof item?.snapshotPath!=='string'||typeof item.name!=='string'||path.basename(item.name)!==item.name||!/^sha256:[a-f0-9]{64}$/.test(item.contentHash||'')||!Number.isSafeInteger(item.size)||item.size<0||item.size>config.maxFileBytes)throw fail('CHAT_MATERIAL_SCOPE','Не определена принятая копия материала.');
    const previous=all.get(item.snapshotPath);
    if(previous&&(previous.contentHash!==item.contentHash||previous.name!==item.name||previous.size!==item.size))throw fail('CHAT_MATERIAL_CHANGED','Квитанция прежнего материала изменилась.');
    all.set(item.snapshotPath,item);
  }
  if(all.size>config.maxFiles)throw fail('READ_LIMIT','В одном чате допускается не более 12 разных материалов.');
  if([...all.values()].reduce((sum,item)=>sum+item.size,0)>config.maxTotalBytes)throw fail('READ_LIMIT','Превышен общий размер материалов чата.');
  return [...all.values()];
}
async function chatMaterialDelivery({documentRoot,taskId,materials=[],history=[],signal}){
  const retained=retainedChatMaterials(materials,history),verified=await verifiedMaterialDelivery({documentRoot,taskId,materials:retained,signal}),byPath=new Map(retained.map((item,index)=>[item.snapshotPath,verified[index]]));
  // Existing threads keep the earlier inputs. Their copies remain readable;
  // native thread replacement receives the complete accepted material set.
  return {attachments:materials.map(item=>byPath.get(item.snapshotPath)),replacementAttachments:verified,readableAttachments:verified};
}
function matchesChatMaterialReceipt(materials,history,attachments){
  try{const all=retainedChatMaterials(materials,history);if(attachments.some(item=>typeof item?.name!=='string'||path.basename(item.name)!==item.name||!/^sha256:[a-f0-9]{64}$/.test(item.sha256||'')))return false;const signature=items=>JSON.stringify(items.map(item=>[item.name,item.contentHash||item.sha256])),actual=signature(attachments);return actual===signature(materials)||actual===signature(all);}catch(_){return false;}
}
// The native conversation owner supplies the receipt, never a renderer path.
async function readMaterialPageReadonly({documentRoot,taskId,material,offset=0,maxBytes=64*1024,signal}={}){
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(maxBytes)||maxBytes<4||maxBytes>64*1024)throw fail('CHAT_MATERIAL_SCOPE','Некорректная страница материала.');
  const item=material;
  if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(String(taskId||''))||!path.isAbsolute(documentRoot)||typeof item?.name!=='string'||path.basename(item.name)!==item.name||!/^sha256:[a-f0-9]{64}$/.test(item.contentHash||'')||!Number.isSafeInteger(item.size)||item.size<0||item.size>config.maxFileBytes)throw fail('CHAT_MATERIAL_SCOPE','Не подтверждён материал задачи.');
  const expected=path.join(documentRoot,'materials',taskId,item.contentHash.slice(7),item.name);
  if(path.resolve(item.snapshotPath||'')!==path.resolve(expected))throw fail('CHAT_MATERIAL_SCOPE','Материал принадлежит другой задаче.');
  const extension=path.extname(item.name).toLowerCase(),base={name:item.name,contentHash:item.contentHash,totalBytes:item.size};
  await plainPath(documentRoot,expected);const content=await materialBytes(expected,{maxBytes:config.maxFileBytes,signal});await plainPath(documentRoot,expected);
  if(content.length!==item.size||'sha256:'+crypto.createHash('sha256').update(content).digest('hex')!==item.contentHash)throw fail('CHAT_MATERIAL_CHANGED','Сохранённый материал изменился.');
  if(!config.textExtensions.has(extension)&&!config.imageExtensions.has(extension))return {...base,kind:'unsupported',message:'Предпросмотр этого формата пока недоступен. Принятый файл сохранён у задачи.'};
  if(config.imageExtensions.has(extension)){
    if(offset!==0||content.length>8*1024*1024)throw fail('READ_LIMIT','Изображение слишком велико для встроенного просмотра.');
    const mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'}[extension];return {...base,kind:'image',dataUrl:`data:${mime};base64,${content.toString('base64')}`,complete:true};
  }
  // Validate the entire accepted UTF-8 document, then split only at byte boundaries.
  try{new TextDecoder('utf-8',{fatal:true}).decode(content);}catch{throw fail('CHAT_MATERIAL_ENCODING','Документ не является корректным UTF-8 текстом.');}
  if(offset>content.length||offset<content.length&&(content[offset]&0xc0)===0x80)throw fail('CHAT_MATERIAL_SCOPE','Страница начинается внутри символа.');
  let end=Math.min(content.length,offset+maxBytes);while(end<content.length&&(content[end]&0xc0)===0x80)end--;
  return {...base,kind:'text',text:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(content.subarray(offset,end)),offset,nextOffset:end<content.length?end:null,complete:end===content.length};
}
async function captureTransferSettings({documentRoot,projectId,taskId,commandId,settingsRevision,settings,promptSnapshot,beforeCommit=()=>{}}={}){
  if(!path.isAbsolute(documentRoot)||![projectId,taskId,commandId].every(value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(value))||!Number.isSafeInteger(settingsRevision)||settingsRevision<1||!settings||typeof settings!=='object'||Array.isArray(settings)||(promptSnapshot?.schemaVersion!=='ProjectPromptSnapshot.v1'&&!isFrozenPromptSnapshot(promptSnapshot))||promptSnapshot.projectId!==projectId||promptSnapshot.revision!==settings.projectCheckPolicy?.promptSelectionRevision)throw fail('CHAT_MATERIAL_SCOPE','Не подтверждены настройки и промпты передачи.');
  if(isFrozenPromptSnapshot(promptSnapshot))validateLocalizedPromptSnapshot(promptSnapshot);
  const content=Buffer.from(JSON.stringify({schemaVersion:'CanvasWorkflowTransferSettings.v1',projectId,taskId,commandId,basis:'future-task-preparation-at-transfer',preparationRevision:settingsRevision,settings,prompts:promptSnapshot},null,2)+'\n');
  if(content.length>4*1024*1024)throw fail('READ_LIMIT','Снимок настроек и промптов слишком велик.');
  const contentHash='sha256:'+crypto.createHash('sha256').update(content).digest('hex'),name='CANVAS-TRANSFER-SETTINGS.json',directory=path.join(documentRoot,'materials',taskId,contentHash.slice(7)),snapshotPath=path.join(directory,name);
  await beforeCommit();await plainPath(documentRoot,snapshotPath);await fs.mkdir(directory,{recursive:true});await plainPath(documentRoot,snapshotPath);await beforeCommit();
  try{await fs.writeFile(snapshotPath,content,{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;const existing=await materialBytes(snapshotPath,{maxBytes:4*1024*1024});if(!existing.equals(content))throw fail('CHAT_MATERIAL_CHANGED','Прежний файл настроек передачи изменился.');}
  await plainPath(documentRoot,snapshotPath);await beforeCommit();return {name,snapshotPath,size:content.length,contentHash};
}
module.exports={captureChatMaterials,channelMaterials,channelMaterialDelivery,verifiedMaterialDelivery,chatMaterialDelivery,matchesChatMaterialReceipt,retainedChatMaterials,readMaterialPageReadonly,captureTransferSettings};
