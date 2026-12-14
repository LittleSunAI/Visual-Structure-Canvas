'use strict';
function registerLocalizationIpc({ipcMain,service,getMainWindow,isOwnedWindow,getWindows,previewInstruction=require('../localization/instruction-preview').createInstructionPreview()}){
 function authorize(event,write=false){
  if(!event?.sender||event.sender.isDestroyed?.()||!event.senderFrame||event.senderFrame!==event.sender.mainFrame)throw new Error('Locale IPC requires an owned top-level window.');
  if(write?event.sender!==getMainWindow()?.webContents:!isOwnedWindow(event.sender))throw new Error('Locale IPC sender is not authorized.');
 }
 const handle=(channel,action,write=false)=>ipcMain.handle(channel,(event,...args)=>{authorize(event,write);return action(...args);});
 handle('localization:get-state',()=>service.snapshot());
 handle('localization:get-bundle',()=>service.bundle());
 handle('localization:preview-instruction',request=>previewInstruction(request));
 handle('localization:save-preference',request=>service.save(request),true);
 const bootstrap=event=>{try{authorize(event);event.returnValue={ok:true,...service.bundle()};}catch(error){event.returnValue={ok:false,code:error.code||'LOCALE_BOOTSTRAP_FAILED'};}};
 ipcMain.on('localization:bootstrap',bootstrap);
 const unsubscribe=service.subscribe(state=>{for(const window of getWindows()){if(window.isDestroyed?.()||!isOwnedWindow(window.webContents))continue;try{window.webContents.send('localization:changed',state);}catch(_){}}});
 return ()=>{unsubscribe();for(const channel of ['localization:get-state','localization:get-bundle','localization:preview-instruction','localization:save-preference'])ipcMain.removeHandler(channel);ipcMain.removeListener('localization:bootstrap',bootstrap);};
}
module.exports={registerLocalizationIpc};
