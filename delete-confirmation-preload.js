"use strict";

const {contextBridge,ipcRenderer}=require("electron");
contextBridge.exposeInMainWorld('canvasLocale',{
  initialBundle:ipcRenderer.sendSync('localization:bootstrap'),
  getState:()=>ipcRenderer.invoke('localization:get-state'),
  getBundle:()=>ipcRenderer.invoke('localization:get-bundle'),
  onChanged:callback=>{const listener=(_event,state)=>callback(state);ipcRenderer.on('localization:changed',listener);return ()=>ipcRenderer.removeListener('localization:changed',listener);}
});

contextBridge.exposeInMainWorld("deleteConfirmation",{
  getIntent:()=>ipcRenderer.invoke("delete-confirmation:intent"),
  cancel:()=>ipcRenderer.invoke("delete-confirmation:cancel"),
  confirm:()=>ipcRenderer.invoke("delete-confirmation:confirm")
});
