"use strict";

const {contextBridge,ipcRenderer}=require("electron");

contextBridge.exposeInMainWorld("deleteConfirmation",{
  getIntent:()=>ipcRenderer.invoke("delete-confirmation:intent"),
  cancel:()=>ipcRenderer.invoke("delete-confirmation:cancel"),
  confirm:()=>ipcRenderer.invoke("delete-confirmation:confirm")
});
