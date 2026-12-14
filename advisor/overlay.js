"use strict";
const path=require('node:path');
function fitBounds(saved,displays){
 const width=Math.max(260,Math.min(640,saved?.width||350)),height=Math.max(48,Math.min(180,saved?.height||56));
 const areas=displays.map(d=>d.workArea),near=areas.find(a=>saved&&saved.x+width>a.x&&saved.x<a.x+a.width&&saved.y+height>a.y&&saved.y<a.y+a.height)||areas[0];
 return {x:Math.round(Math.max(near.x,Math.min(near.x+near.width-width,saved?.x??near.x+near.width-width-18))),y:Math.round(Math.max(near.y,Math.min(near.y+near.height-height,saved?.y??near.y+near.height-height-18))),width,height};
}
class AdvisorOverlay {
 constructor({controller,BrowserWindow,screen,appRoot,getMainWindow,secureWindow}){Object.assign(this,{controller,BrowserWindow,screen,appRoot,getMainWindow,secureWindow});this.window=null;this.closed=false;this.timer=null;this.onState=value=>this.publish(value);controller.on('state',this.onState);this.onDisplays=()=>{if(this.visible())this.window.setBounds(fitBounds(this.window.getBounds(),screen.getAllDisplays()));};for(const event of ['display-added','display-removed','display-metrics-changed'])screen.on(event,this.onDisplays);}
 visible(){return Boolean(this.window&&!this.window.isDestroyed()&&this.window.isVisible());}
 isSender(event){return this.window&&!this.window.isDestroyed()&&event.sender===this.window.webContents&&(!event.senderFrame||event.senderFrame===event.sender.mainFrame);}
 async start(){const preferences=await this.controller.uiPreferences.read();if(preferences.overlay.enabled)await this.show();}
 publish(value=this.controller.snapshot()){if(this.window&&!this.window.isDestroyed())this.window.webContents.send('advisor:overlay-state',value);}
 async show(){
  if(this.closed)return;if(!this.window||this.window.isDestroyed()){
   const saved=(await this.controller.uiPreferences.read()).overlay.bounds,geometry=fitBounds(saved,this.screen.getAllDisplays());
   const win=new this.BrowserWindow({...geometry,minWidth:260,minHeight:48,maxWidth:640,maxHeight:180,show:false,frame:false,transparent:true,resizable:true,skipTaskbar:true,alwaysOnTop:true,webPreferences:{preload:path.join(this.appRoot,'advisor-overlay-preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});this.window=win;this.secureWindow(win);win.setAlwaysOnTop(true,'floating');
   win.on('close',event=>{if(this.closed)return;event.preventDefault();void this.hide();});
   const save=()=>{clearTimeout(this.timer);this.timer=setTimeout(()=>{if(!win.isDestroyed())void this.controller.uiPreferences.save({overlay:{bounds:win.getBounds()}}).catch(()=>{});},250);};win.on('move',save);win.on('resize',save);
   await win.loadFile(path.join(this.appRoot,'advisor-overlay.html'));
  }
  this.window.showInactive();await this.controller.uiPreferences.save({overlay:{enabled:true}});this.publish();this.controller.emit('state',this.controller.snapshot());return {enabled:true};
 }
 async hide(){if(this.window&&!this.window.isDestroyed())this.window.hide();await this.controller.uiPreferences.save({overlay:{enabled:false}});this.controller.emit('state',this.controller.snapshot());return {enabled:false};}
 async command({action}={}){
  if(action==='toggle')return this.visible()?this.hide():this.show();if(action==='show')return this.show();if(action==='hide'||action==='close')return this.hide();
  if(action==='chat'){const win=this.getMainWindow();if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.show();win.focus();win.webContents.send('advisor:open-chat');}return {opened:true};}
  if(['on','off','sleep','resume','toggle-voice'].includes(action))return this.controller.command({action:action==='toggle-voice'?'toggle':action});throw Error('Неизвестная команда мини-панели.');
 }
 async dispose(){this.closed=true;clearTimeout(this.timer);this.controller.removeListener('state',this.onState);for(const event of ['display-added','display-removed','display-metrics-changed'])this.screen.removeListener(event,this.onDisplays);if(this.window&&!this.window.isDestroyed())this.window.destroy();this.window=null;}
}
module.exports={AdvisorOverlay,fitBounds};
