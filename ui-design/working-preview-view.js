"use strict";
const crypto = require("crypto");
const {readWorkingPreview} = require("./working-preview");

// A native child renderer occupies only the sample rectangle of the existing
// dialog. Its session and preload are completely separate from Canvas.
function createWorkingPreviewViews({BrowserWindow, WebContentsView, session}) {
  const views = new Map(), tails = new Map(), epochs = new Map(), watched = new WeakSet(); let isolated;
  function close(senderId) {
    epochs.set(senderId,(epochs.get(senderId)||0)+1);
    const entry = views.get(senderId); if (!entry) return;
    views.delete(senderId);
    if (!entry.window.isDestroyed()) entry.window.contentView.removeChildView(entry.view);
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
  }
  async function create(sender, store, taskId, previewId, bounds, epoch) {
    if (sender.isDestroyed() || epoch !== (epochs.get(sender.id)||0)) return {canceled:true};
    const window = BrowserWindow.fromWebContents(sender);
    if (!window || window.isDestroyed()) throw new Error("Окно предпросмотра закрыто.");
    const size = window.getContentSize(), clipped = {
      x: Math.max(0, Math.round(Number(bounds?.x))), y: Math.max(0, Math.round(Number(bounds?.y))),
      width: Math.round(Number(bounds?.width)), height: Math.round(Number(bounds?.height))
    };
    if (!Object.values(clipped).every(Number.isFinite) || clipped.width < 1 || clipped.height < 1 || clipped.x + clipped.width > size[0] + 2 || clipped.y + clipped.height > size[1] + 2) throw new Error("Область работающего предпросмотра вне окна.");
    const key = `${store.projectId}/${taskId}/${previewId}`, current = views.get(sender.id);
    if (current?.key === key && !current.view.webContents.isDestroyed()) {current.view.setBounds(clipped); return {opened:true};}
    const preview = await readWorkingPreview(store, taskId, previewId);
    if (sender.isDestroyed() || window.isDestroyed() || epoch !== (epochs.get(sender.id)||0)) return {canceled:true};
    const previous=views.get(sender.id);
    if(previous){views.delete(sender.id);window.contentView.removeChildView(previous.view);if(!previous.view.webContents.isDestroyed())previous.view.webContents.close();}
    if (!isolated) {
      isolated = session.fromPartition(`ui-design-preview-${crypto.randomUUID()}`);
      isolated.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
      isolated.setPermissionCheckHandler(()=>false);
      isolated.webRequest.onBeforeRequest({urls:["<all_urls>"]},(details,callback)=>callback({cancel:! /^(about|data|blob):/i.test(details.url)}));
      isolated.on("will-download",event=>event.preventDefault());
    }
    const view = new WebContentsView({webPreferences:{session:isolated,contextIsolation:true,sandbox:true,nodeIntegration:false}});
    view.webContents.setWindowOpenHandler(()=>({action:"deny"}));
    view.webContents.on("will-frame-navigate",event=>event.preventDefault());
    view.webContents.on("before-input-event",(event,input)=>{
      if(input.type === "keyDown" && input.key === "Escape") {event.preventDefault();close(sender.id);if(!sender.isDestroyed()){sender.focus();sender.send("ui-design:preview-closed");}}
    });
    view.webContents.setBackgroundThrottling(false);
    view.setBounds(clipped);window.contentView.addChildView(view);
    views.set(sender.id,{key,view,window});
    const senderId=sender.id;if(!watched.has(sender)){watched.add(sender);sender.once("destroyed",()=>{close(senderId);epochs.delete(senderId);});}
    try {
      await view.webContents.loadURL("about:blank");
      if (views.get(sender.id)?.view !== view) return {canceled:true};
      await view.webContents.executeJavaScript(`document.open();document.write(${JSON.stringify(preview.html)});document.close();`);
    } catch(error) {
      if(views.get(sender.id)?.view !== view || sender.isDestroyed() || view.webContents.isDestroyed()) return {canceled:true};
      close(sender.id);throw error;
    }
    return {opened:true,title:preview.title};
  }
  function open(sender,...args) {
    const epoch=epochs.get(sender.id)||0;
    const next=(tails.get(sender.id)||Promise.resolve()).catch(()=>{}).then(()=>create(sender,...args,epoch));
    tails.set(sender.id,next);return next.finally(()=>{if(tails.get(sender.id)===next)tails.delete(sender.id);});
  }
  return {open,close};
}
module.exports = {createWorkingPreviewViews};
