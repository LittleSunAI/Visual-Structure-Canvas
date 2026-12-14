"use strict";
const {randomUUID}=require('node:crypto'),{invariant}=require('../multi-project/errors');
// nativeImage decodes PNG/JPEG, not portable WebP:
// https://www.electronjs.org/docs/latest/api/native-image#supported-formats
// A fresh hidden sandbox decodes only supplied preflight-bounded bytes. No
// preload, Node, disk/network source, application IPC or screen capture.
async function inspectChromiumWebP(bytes,before,{preview=false,BrowserWindow=require('electron').BrowserWindow,timeoutMs=10000}={}){
 invariant(before?.container==='webp'&&bytes.length<=32*1024*1024&&before.width*before.height<=16*1024*1024&&typeof BrowserWindow==='function','CONTENT_IMPORT_IMAGE_DECODER_UNAVAILABLE','Bounded Chromium WebP decoder is unavailable.');
 const window=new BrowserWindow({show:false,width:1,height:1,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,webSecurity:true,partition:'content-image-decode-'+randomUUID()}});
 let timer;try{
  const contents=window.webContents;
  contents.setWindowOpenHandler(()=>({action:'deny'}));contents.on('will-navigate',event=>event.preventDefault());contents.session.setPermissionRequestHandler((_contents,_permission,reply)=>reply(false));
  contents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','file://*/*']},(_details,reply)=>reply({cancel:true}));
  const pending=(async()=>{
   const html='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; connect-src \'none\'; object-src \'none\'; frame-src \'none\'">';await contents.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
   const value=await contents.executeJavaScript(`(async()=>{const image=new Image();image.src='data:image/webp;base64,'+${JSON.stringify(bytes.toString('base64'))};await image.decode();const width=image.naturalWidth,height=image.naturalHeight;if(width!==${before.width}||height!==${before.height})throw Error('Decoded WebP dimensions differ from preflight');${preview?"const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;canvas.getContext('2d').drawImage(image,0,0);return {width,height,mime:'image/png',dataUrl:canvas.toDataURL('image/png')};":"return {width,height};"}})()`);
   invariant(value?.width===before.width&&value.height===before.height&&(!preview||value.mime==='image/png'&&typeof value.dataUrl==='string'&&value.dataUrl.startsWith('data:image/png;base64,')&&value.dataUrl.length<=96*1024*1024),'CONTENT_IMPORT_IMAGE_INVALID','Chromium did not confirm bounded actual WebP pixels.');return {container:'webp',...value};
  })();
  return await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('Bounded WebP decoder timed out.'),{code:'CONTENT_IMPORT_IMAGE_INVALID'})),timeoutMs);})]);
 }catch(error){if(!error.code)error.code='CONTENT_IMPORT_IMAGE_INVALID';throw error;}
 finally{clearTimeout(timer);if(!window.isDestroyed())window.destroy();}
}
module.exports={inspectChromiumWebP};
