"use strict";
const fs=require('node:fs/promises'),path=require('node:path');
function workspaceRootFor(file){
 const full=path.resolve(file),parts=full.split(path.sep);
 for(let i=parts.length-3;i>=0;i--)if(parts[i].toLowerCase()==='ia'&&parts[i+1]?.toLowerCase()==='w'||parts[i].toLowerCase()==='idea-architect'&&parts[i+1]?.toLowerCase()==='workspaces')return parts.slice(0,i+3).join(path.sep);
 return null;
}
const marker=(root,kind='deleted')=>path.join(root,kind==='deleted'?'.deleted.json':'.delete-intent.json');
async function hasMarker(root,kind='deleted'){
 try{const stat=await fs.lstat(marker(root,kind));if(stat.isSymbolicLink()||!stat.isFile())throw Error('Idea deletion marker is redirected.');return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}
}
async function assertNotDeleted(root){if(await hasMarker(root))throw Object.assign(Error('Идея удалена. Поздняя запись отклонена.'),{code:'IDEA_WORKSPACE_DELETED'});}
async function assertAccepting(root){await assertNotDeleted(root);if(await hasMarker(root,'intent'))throw Object.assign(Error('Идея ожидает завершения удаления. Новая работа не запускается.'),{code:'IDEA_WORKSPACE_DELETING'});}
module.exports={workspaceRootFor,marker,hasMarker,assertNotDeleted,assertAccepting};
