"use strict";
function registerAdvisorVoiceIpc({ipcMain,getMainWindow,controller}){
 const channels=[],listeners=[];
 const main=event=>{const win=getMainWindow();return win&&!win.isDestroyed()&&event.sender===win.webContents&&(!event.senderFrame||event.senderFrame===event.sender.mainFrame);};
 const host=event=>controller.isHost(event.sender)&&(!event.senderFrame||event.senderFrame===event.sender.mainFrame);
 const handle=(name,authorize,fn)=>{ipcMain.handle(name,(event,payload)=>{if(!authorize(event))throw Object.assign(Error('Недопустимый отправитель аудиокоманды.'),{code:'INVALID_ADVISOR_SENDER'});return fn(payload||{});});channels.push(name);};
 handle('advisor:voice-command',main,payload=>controller.command(payload));
 handle('advisor:voice-state',main,()=>controller.snapshot());
 handle('advisor:overlay-state',event=>main(event)||controller.overlay?.isSender(event),()=>controller.snapshot());
 handle('advisor:overlay-command',event=>main(event)||controller.overlay?.isSender(event),payload=>controller.overlay.command(payload));
 handle('advisor:ui-preferences',main,()=>controller.uiPreferences.read());
 handle('advisor:save-ui-preferences',main,payload=>controller.uiPreferences.save(payload));
 handle('advisor:voice-input',host,payload=>controller.ingest(payload));
 handle('advisor:audio-host-ack',host,payload=>controller.acknowledge(payload));
 handle('advisor:audio-host-state',host,payload=>controller.report(payload));
 handle('advisor:audio-host-availability',host,payload=>controller.availability(payload));
 const publish=state=>{const window=getMainWindow();if(window&&!window.isDestroyed())window.webContents.send('advisor:voice-state',state);};controller.on('state',publish);listeners.push(()=>controller.removeListener('state',publish));
 return()=>{for(const channel of channels)ipcMain.removeHandler(channel);for(const remove of listeners)remove();};
}
module.exports={registerAdvisorVoiceIpc};
