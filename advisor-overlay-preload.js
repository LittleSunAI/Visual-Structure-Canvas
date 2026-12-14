"use strict";
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('canvasLocale',{
 initialBundle:ipcRenderer.sendSync('localization:bootstrap'),getState:()=>ipcRenderer.invoke('localization:get-state'),getBundle:()=>ipcRenderer.invoke('localization:get-bundle'),
 onChanged:callback=>{const listener=(_event,state)=>callback(state);ipcRenderer.on('localization:changed',listener);return ()=>ipcRenderer.removeListener('localization:changed',listener);}
});
contextBridge.exposeInMainWorld('advisorOverlay',{command:payload=>ipcRenderer.invoke('advisor:overlay-command',payload),state:()=>ipcRenderer.invoke('advisor:overlay-state'),subscribe:callback=>{const handler=(_event,state)=>callback(state);ipcRenderer.on('advisor:overlay-state',handler);return()=>ipcRenderer.removeListener('advisor:overlay-state',handler);}});
