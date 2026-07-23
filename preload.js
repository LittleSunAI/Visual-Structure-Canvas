const electron = require("electron");
const {contextBridge, ipcRenderer} = electron;

contextBridge.exposeInMainWorld("desktopAPI", {
  openProject: () => ipcRenderer.invoke("project:open"),
  saveProject: payload => ipcRenderer.invoke("project:save", payload),
  chooseFiles: () => ipcRenderer.invoke("files:choose","files"),
  chooseFolder: () => ipcRenderer.invoke("files:choose","folder"),
  exportProject: payload => ipcRenderer.invoke("project:export", payload),
  openFile: sourcePath => ipcRenderer.invoke("file:open", sourcePath),
  revealFile: sourcePath => ipcRenderer.invoke("file:reveal", sourcePath),
  getFilePath: file => electron.webUtils?.getPathForFile
    ? electron.webUtils.getPathForFile(file)
    : (file.path || "")
});
