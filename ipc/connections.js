"use strict";

function registerConnectionsIpc({ipcMain,getMainWindow,credentialsService}={}){
  const assertSender=event=>{
    const window=getMainWindow?.();
    if(!window||window.isDestroyed?.()||event.sender!==window.webContents||event.senderFrame&&event.senderFrame!==event.sender.mainFrame)throw new Error("Connections IPC is available only to the main Canvas window.");
  };
  const handle=(channel,fn)=>ipcMain.handle(channel,async(event,...args)=>{assertSender(event);return fn(...args);});
  handle("connections:get-state",()=>credentialsService.publicState());
  handle("connections:save",payload=>credentialsService.save(payload?.provider,payload?.apiKey));
  handle("connections:remove",payload=>credentialsService.remove(payload?.provider));
}

module.exports={registerConnectionsIpc};
