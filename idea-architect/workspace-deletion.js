"use strict";
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store'),{withLock}=require('./atomic-store'),{safeId,inside}=require('./paths');
const fence=require('./deletion-fence');
const hash=value=>crypto.createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
const fail=(code,message)=>Object.assign(Error(message),{code});
async function noLinks(base,file){let at=path.resolve(base);if(!inside(at,file)||at===path.resolve(file))throw fail('TARGET_MISMATCH','Удаление вышло за пределы хранилища.');for(const part of ['',...path.relative(at,file).split(path.sep)]){if(part)at=path.join(at,part);try{if((await fs.lstat(at)).isSymbolicLink())throw fail('TARGET_MISMATCH','Перенаправленное хранилище не удаляется.');}catch(error){if(error.code!=='ENOENT')throw error;}}}
async function capture(store,workspaceId){
 await noLinks(store.paths.projectStore,store.paths.layoutFile);await noLinks(store.paths.projectStore,store.paths.index);
 const id=safeId(workspaceId),layout=await new AtomicJsonStore({filePath:store.paths.layoutFile}).readBounded(null,{maxBytes:4*1024*1024});
 const paths=Object.assign(Object.create(Object.getPrototypeOf(store.paths)),store.paths);paths.setLayout(layout);
 const index=await new AtomicJsonStore({filePath:paths.index}).readBounded(null,{maxBytes:4*1024*1024}),row=index?.workspaces?.find(v=>v.idea_workspace_id===id),binding=layout?.workspaces?.[id];
 if(!row&&!binding)throw fail('IDEA_WORKSPACE_UNAVAILABLE','Идея отсутствует в реестре.');
 const workspace=paths.workspace(id);if(row?.storage_key&&row.storage_key!==workspace.storageKey)throw fail('TARGET_MISMATCH','Адрес идеи изменился.');
 await noLinks(paths.projectStore,workspace.root);const retained=[path.basename(workspace.implementation)],files=[];let bytes=0;
 async function walk(dir,depth=0){if(depth>32)throw fail('IDEA_DELETE_LIMIT','Слишком глубокое хранилище идеи.');let entries;try{entries=await fs.readdir(dir,{withFileTypes:true});}catch(error){if(error.code==='ENOENT')return;throw error;}
  for(const entry of entries){const file=path.join(dir,entry.name),relative=path.relative(workspace.root,file).replaceAll('\\','/');if(relative==='.deleted.json'||relative==='.delete-intent.json'||retained.some(v=>relative===v||relative.startsWith(v+'/')))continue;
   if(entry.isSymbolicLink())throw fail('TARGET_MISMATCH','В идее обнаружена ссылка; удаление остановлено.');
   if(entry.isDirectory())await walk(file,depth+1);else if(entry.isFile()){const stat=await fs.stat(file);bytes+=stat.size;if(files.length>=10000||bytes>256*1024*1024||stat.size>64*1024*1024)throw fail('IDEA_DELETE_LIMIT','Превышен бюджет проверки удаления.');const body=await fs.readFile(file),after=await fs.stat(file);if(stat.size!==after.size||stat.mtimeMs!==after.mtimeMs||stat.ctimeMs!==after.ctimeMs)throw fail('STALE_REVISION','Документ изменился при подготовке удаления.');files.push({path:relative,bytes:body.length,sha256:hash(body)});}
  }
 }
 await walk(workspace.root);files.sort((a,b)=>a.path.localeCompare(b.path));
 const descriptor={projectId:store.projectId,workspaceId:id,root:workspace.root,binding:binding||null,indexRow:row||null,files,retained};return {...descriptor,revision:hash(descriptor),fileCount:files.length,bytes,title:row?.title||id};
}
async function finalizeDeleted(store,root){
 await noLinks(store.paths.projectStore,root);const file=fence.marker(root),marker=await new AtomicJsonStore({filePath:file}).readBounded(null,{maxBytes:4*1024*1024});
 if(!marker||marker.projectId!==store.projectId||marker.root!==root||store.paths.workspace(marker.workspaceId).root!==root||!Array.isArray(marker.retained)||marker.retained.some(v=>!['pkg','implementation'].includes(v)))throw fail('TARGET_MISMATCH','Квитанция удаления не соответствует идее.');
 await withLock(root+'.delete-fence',async()=>{
  for(const entry of await fs.readdir(root,{withFileTypes:true})){if(entry.name==='.deleted.json'||marker.retained.includes(entry.name))continue;const target=path.resolve(root,entry.name);if(!inside(root,target)||target===root||entry.isSymbolicLink())throw fail('TARGET_MISMATCH','Изменился состав удаляемой папки.');await fs.rm(target,{recursive:entry.isDirectory(),force:true,maxRetries:8,retryDelay:100});}
  await new AtomicJsonStore({filePath:file}).write({...marker,cleanupComplete:true,completedAt:new Date().toISOString()});
 });
 await store.mutateIndex(index=>({...index,last_opened_workspace_id:index.last_opened_workspace_id===marker.workspaceId?null:index.last_opened_workspace_id,workspaces:index.workspaces.filter(v=>v.idea_workspace_id!==marker.workspaceId)}));
 return {deleted:true,workspaceId:marker.workspaceId,cleanupComplete:true,retainedPublishedPackages:true,stopReceipts:marker.stopReceipts};
}
class IdeaWorkspaceDeletion {
 constructor({store,stopOwned=async()=>({stopped:true,receipts:[]}),onDeleted=()=>{},clock=Date.now}){Object.assign(this,{store,stopOwned,onDeleted,clock});this.previews=new Map();}
 async preview(workspaceId){
  const snapshot=await capture(this.store,workspaceId),token=crypto.randomUUID();this.previews.set(token,{snapshot,expires:this.clock()+5*60000});while(this.previews.size>50)this.previews.delete(this.previews.keys().next().value);
  return {previewId:token,workspaceId:snapshot.workspaceId,revision:snapshot.revision,title:snapshot.title,fileCount:snapshot.fileCount,bytes:snapshot.bytes,publishedPackagesRetained:true};
 }
 async remove({workspaceId,previewId,expectedRevision,confirmed}={}){
  if(confirmed!==true)throw fail('IDEA_DELETE_CONFIRM_REQUIRED','Подтвердите удаление конкретной идеи.');const preview=this.previews.get(previewId);if(!preview||preview.expires<this.clock()||preview.snapshot.workspaceId!==workspaceId||preview.snapshot.revision!==expectedRevision)throw fail('STALE_REVISION','Предпросмотр удаления устарел.');
  const store=this.store,root=preview.snapshot.root;
  return withLock(root+'.delete-command',async()=>{
   if(await fence.hasMarker(root)){const result=await finalizeDeleted(store,root);await this.onDeleted(store.projectId,workspaceId);return result;}
   const current=await capture(store,workspaceId);if(current.revision!==expectedRevision)throw fail('STALE_REVISION','Идея изменилась; проверьте удаление заново.');
   await withLock(root+'.delete-fence',async()=>{if((await capture(store,workspaceId)).revision!==expectedRevision)throw fail('STALE_REVISION','Идея изменилась перед подтверждением удаления.');await new AtomicJsonStore({filePath:fence.marker(root,'intent')}).write({schemaVersion:1,projectId:store.projectId,workspaceId,root,commandId:previewId,title:current.title,requestedAt:new Date(this.clock()).toISOString()});});
   const stop=await this.stopOwned({store,workspaceId});if(stop.stopped!==true)return {deleted:false,pending:true,workspaceId,reason:stop.reason||'Остановка собственной работы ещё не подтверждена.',stopReceipts:stop.receipts||[]};
   await withLock(root+'.delete-fence',async()=>{
    const final=await capture(store,workspaceId);if(final.root!==root||JSON.stringify(final.binding)!==JSON.stringify(current.binding))throw fail('TARGET_MISMATCH','Владелец идеи изменился перед удалением.');
    await new AtomicJsonStore({filePath:fence.marker(root)}).write({schemaVersion:1,projectId:store.projectId,workspaceId,root,commandId:previewId,retained:final.retained,manifest:final.files,stopReceipts:stop.receipts||[],deletedAt:new Date(this.clock()).toISOString(),cleanupComplete:false});
   });
   this.previews.delete(previewId);const result=await finalizeDeleted(store,root);await this.onDeleted(store.projectId,workspaceId);return result;
  });
 }
}
module.exports={IdeaWorkspaceDeletion,capture,finalizeDeleted};
