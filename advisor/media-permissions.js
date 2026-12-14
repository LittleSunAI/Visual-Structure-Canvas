"use strict";
const {pathToFileURL}=require('node:url');
const sessions=new WeakMap();
function registerAudioPage(window,file){
 const contents=window.webContents,session=contents.session;let allowed=sessions.get(session);
 if(!allowed){
  allowed=new Map();sessions.set(session,allowed);
  const trusted=(sender,details)=>{
   if(!sender||sender.isDestroyed?.()||details.isMainFrame===false)return false;
   const expected=allowed.get(sender.id);if(!expected)return false;
   const urls=[sender.getURL?.(),details.requestingUrl].filter(Boolean);
   return urls.length>0&&urls.every(value=>{try{const u=new URL(value);u.hash='';u.search='';return u.href===expected;}catch(_){return false;}});
  };
  session.setPermissionCheckHandler((sender,permission,_origin,details={})=>permission==='media'&&details.mediaType==='audio'&&trusted(sender,details));
  session.setPermissionRequestHandler((sender,permission,callback,details={})=>{const types=details.mediaTypes;callback(permission==='media'&&Array.isArray(types)&&types.length>0&&types.every(type=>type==='audio')&&trusted(sender,details));});
 }
 allowed.set(contents.id,pathToFileURL(file).href);const id=contents.id;contents.once('destroyed',()=>allowed.delete(id));
}
module.exports={registerAudioPage};
