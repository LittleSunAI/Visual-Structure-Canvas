"use strict";
const {EventEmitter}=require('node:events'),crypto=require('node:crypto');
const {WakeService}=require('./wake-service'),{WakeTraining}=require('./wake-training');
const fail=(code,message)=>Object.assign(Error(message),{code});
const copy=v=>JSON.parse(JSON.stringify(v));
const lean=value=>({settings:value.settings,availability:value.availability,accountGeneration:value.accountGeneration,conversationEpoch:value.conversationEpoch,live:value.live,liveContext:value.liveContext});
class AdvisorVoiceController extends EventEmitter {
 constructor({runtime,openWakeRoot,createHost,voiceSettings,localeService,clock=Date.now,wake,training}={}){
  super();Object.assign(this,{runtime,createHost,clock,voiceSettings,localeService});this.wake=wake||new WakeService({openWakeRoot});this.training=training||new WakeTraining({root:openWakeRoot,models:this.wake.models});
  this.revision=0;this.desired='off';this.host=null;this.pending=new Map();this.closed=false;this.lease=null;this.heldReplies=[];this.state={revision:0,availability:'off',capture:false,mode:'codex',ready:false};
  this.onRuntimeState=value=>{const previous=this.latest;this.latest=lean(value);if(previous&&(previous.accountGeneration!==value.accountGeneration||previous.conversationEpoch!==value.conversationEpoch)){++this.revision;this.desired='off';this.lease=null;this.inputProjectId=null;this.utterances.clear();void this.training.cancel();void runtime.setAvailability({state:'off'});if(this.host)void this.call('off',{},10000).catch(()=>{});}this.send('state',{state:this.latest});};
  this.onReply=value=>{void this.deliverReply(value).catch(error=>{this.state={...this.state,error:'Озвучка: '+String(error.message||error)};this.emit('state',this.snapshot());});};
  this.onWake=value=>this.send('wake',{event:value});
  this.unsubscribeCueLocale=localeService?.subscribe(state=>this.send('cue-locale',{locale:state.locale}));
  runtime.on('state',this.onRuntimeState);runtime.on('completed-reply',this.onReply);this.wake.on('event',this.onWake);
  runtime.voiceController=this;this.inputs=new Map();this.controlReceipts=new Map();this.utterances=new (require('./voice-utterances').VoiceUtterances)({clock});
 }
 isHost(sender){return Boolean(this.host&&!this.host.isDestroyed?.()&&sender===this.host.webContents);}
 snapshot(){return copy({...this.state,revision:this.revision,desired:this.desired,overlayEnabled:Boolean(this.overlay?.visible()),lease:this.lease?{id:this.lease.id,kind:this.lease.kind}:null});}
 send(type,payload){if(this.host&&!this.host.isDestroyed?.())this.host.webContents.send('advisor:audio-host-event',{type,...payload});}
 async ensureHost(){
  if(this.closed)throw fail('ADVISOR_VOICE_CLOSED','Голосовой контроллер завершён.');
  if(this.hostPromise)return this.hostPromise;
  this.hostPromise=(async()=>{
   const host=await this.createHost();if(this.closed){host.destroy();throw fail('ADVISOR_VOICE_CLOSED','Голосовой контроллер завершён.');}this.host=host;
   const failed=()=>{if(this.host!==host)return;this.host=null;this.hostPromise=null;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(fail('ADVISOR_AUDIO_HOST_LOST','Аудиослужба завершилась. Включите голос снова.'));}this.pending.clear();this.desired='off';this.state={...this.state,availability:'off',capture:false,ready:false};void this.wake.stop();void this.runtime.setAvailability({state:'off'});this.emit('state',this.snapshot());};
   host.once('closed',failed);host.webContents.once('render-process-gone',failed);
   await host.ready;
   if(this.closed)throw fail('ADVISOR_VOICE_CLOSED','Голосовой контроллер завершён.');
   if(this.localeService){
    let locale='ru';
    try{const bundle=this.localeService.bundle();locale=bundle.appliedLocale??bundle.state.locale;}catch(_){}
    this.send('cue-locale',{locale});
   }
   if(!this.latest)this.latest=lean(await this.runtime.publicState());this.send('state',{state:this.latest});this.send('address',{projectId:this.inputProjectId||null});return host;
  })().catch(error=>{this.hostPromise=null;throw error;});return this.hostPromise;
 }
 async deliverReply(event){
  if(this.runtime.availability==='off')return;if(this.lease){this.heldReplies.push(event);if(this.heldReplies.length>32)this.heldReplies.shift();return;}const settings=this.voiceSettings?(await this.voiceSettings.readDocument()).settings:null;
  if(settings&&(!settings.ttsEnabled||!event.notificationId&&!settings.speakResponses))return;
  await this.ensureHost();this.send('reply',{event});
 }
 async call(action,payload={},timeout=20000,revision=this.revision){
  await this.ensureHost();if(revision!==this.revision)throw fail('ADVISOR_VOICE_STALE','Голосовая команда заменена более новой.');
  if(['on','resume','apply','end-lease'].includes(action)){
   this.latest={...this.latest,settings:await this.runtime.settingsStore.get(),availability:this.runtime.availability,accountGeneration:this.runtime.accountGeneration(),conversationEpoch:this.runtime.manifestStore.value.conversationEpoch,live:this.runtime.live||this.latest?.live};
   if(revision!==this.revision)throw fail('ADVISOR_VOICE_STALE','Голосовая команда заменена более новой.');this.send('state',{state:this.latest});
  }
  const id=crypto.randomUUID();
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(fail('ADVISOR_AUDIO_ACK_TIMEOUT','Аудиослужба не подтвердила действие.'));},timeout);this.pending.set(id,{resolve,reject,timer,revision,action});this.send('command',{id,revision,action,payload});});
 }
 acknowledge(payload){
  const pending=this.pending.get(payload?.id);if(!pending)return {stale:true};this.pending.delete(payload.id);clearTimeout(pending.timer);
  if(payload.revision!==pending.revision)return pending.reject(fail('ADVISOR_AUDIO_ACK_STALE','Подтверждение относится к прежней команде.'));
  if(payload.error){pending.reject(fail(payload.error.code||'ADVISOR_AUDIO_COMMAND_FAILED',String(payload.error.message||'Ошибка аудиослужбы.')));return {accepted:true};}
  pending.resolve(payload.value);return {accepted:true};
 }
 report(payload){
  if(payload?.revision!==this.revision)return {stale:true};
  const {state}=payload;if(!state||!['off','sleep','active'].includes(state.availability))throw fail('ADVISOR_VOICE_STATE','Недопустимое состояние аудиослужбы.');
  if(this.desired==='off'&&state.capture&&!this.lease)return {stale:true};
  this.state={...this.state,...copy(state),...(state.mode==='codex'?{availability:this.runtime.availability,capture:false}:{}),revision:this.revision};this.emit('state',this.snapshot());return {accepted:true};
 }
 async availability({revision,state}={}){
  if(revision!==this.revision||this.desired==='off'&&state!=='off')return {stale:true};
  if(state==='off'&&!this.lease)this.desired='off';
  return this.runtime.setAvailability({state,assertCurrent:()=>{if(revision!==this.revision||this.desired==='off'&&state!=='off')throw fail('ADVISOR_VOICE_STALE','Состояние заменено новой командой.');}});
 }
 async identity(){
  const settings=await this.runtime.settingsStore.get();let name=settings.wakePhrase||'',modelId=null,verified=Boolean(name);
  if(settings.localWakeEngine==='openwakeword'){
   try{const model=await this.wake.models.resolve(settings.localWakeModelId);name=model.phrase;modelId=model.id;verified=!model.personal||model.verified===true;}catch(_){name='';verified=false;}
  }
  return {name,modelId,verified,settingsRevision:settings.revision,mode:settings.conversationMode,availability:this.runtime.availability,capture:this.state.capture===true};
 }
 async ingest(payload={}){
  const {classifyVoiceCommand}=require('./voice-commands'),manifest=await this.runtime.manifestStore.get(),account=this.runtime.accountGeneration();
  if(payload.expectedEpoch!==manifest.conversationEpoch||payload.expectedAccountGeneration!==account)throw fail('ADVISOR_QUEUE_ADDRESS_CHANGED','Разговор записи изменился.');
  const assembled=this.utterances.accept(payload);if(!assembled.complete)return {waiting:true};payload=assembled.payload;
  if(!String(payload.rawText||payload.text||'').trim()||!String(payload.text||'').trim())return {handled:true,empty:true};
  const id=String(payload.clientMessageId||'');if(!/^voice-[a-z0-9-]{1,100}$/iu.test(id))throw fail('ADVISOR_QUEUE_INVALID','Нужен идентификатор голосовой реплики.');
  const key=JSON.stringify([account,manifest.conversationEpoch,id]),hash=crypto.createHash('sha256').update(String(payload.rawText||payload.text||'')).digest('hex'),prior=this.inputs.get(key);
  if(prior){if(prior.hash!==hash)throw fail('ADVISOR_QUEUE_CONFLICT','Идентификатор уже принадлежит другой реплике.');return prior.promise;}
  const promise=(async()=>{
   const identity=await this.identity(),action=identity.verified&&classifyVoiceCommand(payload.rawText||payload.text,identity.name);
   if(action==='discard')return {handled:true,discarded:true};
   if(action==='sleep'||action==='off'){
    await this.runtime.saveTextInput({id,origin:'human',inputMode:'voice',accountGeneration:account,state:'completed',digest:hash});
    await this.runtime.timeline.append({eventId:id,kind:'userMessage',inputMode:'voice',text:String(payload.text||payload.rawText),status:'final'});
    const result=await this.command({action:action==='sleep'?'sleep':'off'});this.runtime.publish();return {handled:true,state:result.availability};
   }
   return this.runtime.messages.enqueue(payload);
  })();this.inputs.set(key,{hash,promise});while(this.inputs.size>256)this.inputs.delete(this.inputs.keys().next().value);
  try{return await promise;}catch(error){this.inputs.delete(key);throw error;}
 }
 async modelState(args,actor,bridge){
  const frame=await bridge.frame(actor),ref=await bridge.resolve(args.sourceInputRef,'human-input',actor);await bridge.requireCurrentHumanSource(ref,actor);await bridge.assertFrame(frame,actor);
  const key=JSON.stringify([frame.account,frame.epoch,actor.inputId,args.state]);if(this.controlReceipts.has(key))return this.controlReceipts.get(key);
  const result=await this.command({action:args.state==='off'?'off':'sleep'}),receipt={applied:true,state:args.state,revision:result.revision,sourceInputId:actor.inputId};this.controlReceipts.set(key,receipt);while(this.controlReceipts.size>256)this.controlReceipts.delete(this.controlReceipts.keys().next().value);return receipt;
 }
 async command({action,...payload}={}){
  if(this.closed||this.closing)throw fail('ADVISOR_VOICE_CLOSED','Голосовой контроллер завершён.');
  if(!['toggle','on','off','sleep','resume','apply','test','cancel-test','begin-lease','end-lease','preview','cancel-preview','stop-preview','volume','retry','record-training','stop-training','address'].includes(action))throw fail('ADVISOR_VOICE_COMMAND','Неизвестная команда голоса.');
  if(action==='address'){const projectId=payload.projectId||null;if(projectId&&!(await this.runtime.liveProjectRoots()).some(p=>p.projectId===projectId))throw fail('ADVISOR_PROJECT_NOT_OPEN','Проект голосовой реплики больше не открыт.');this.inputProjectId=projectId;this.send('address',{projectId});return {projectId};}
  if(['volume','stop-preview','cancel-preview'].includes(action)&&!this.host)return {stopped:true};
  if(action==='cancel-test'){if(this.lease?.kind!=='test')return {stale:true};return this.call('cancel-test',{},10000);}
  if(action==='toggle')action=this.desired==='off'?'on':'off';
  if((this.lease||this.leasePending)&&['on','resume','apply'].includes(action))throw fail('ADVISOR_CAPTURE_BUSY','Сначала завершите мастер обращения.');
  if(action==='test'){
   const {leaseId}=await this.command({action:'begin-lease',kind:'test'});
   try{return await this.call('test',payload,90000);}finally{await this.command({action:'end-lease',leaseId});}
  }
  if(['record-training','stop-training'].includes(action)){
   if(!this.lease||this.lease.id!==payload.leaseId||this.lease.kind!=='training')throw fail('ADVISOR_CAPTURE_BUSY','Запись не принадлежит текущему мастеру.');
   return this.call(action,payload,action==='record-training'?50000:10000);
  }
  if(['on','off','sleep','resume'].includes(action)){
   const revision=++this.revision,assertCurrent=()=>{if(revision!==this.revision)throw fail('ADVISOR_VOICE_STALE','Голосовая команда заменена более новой.');};this.desired=action==='off'?'off':action==='sleep'?'sleep':'active';
   if(action==='off'){this.heldReplies=[];this.utterances.clear();this.lease=null;await this.training.cancel();assertCurrent();await this.runtime.setAvailability({state:'off',assertCurrent});assertCurrent();if(!this.host){await this.wake.stop();return this.snapshot();}}
   if(action!=='off'){const settings=await this.runtime.settingsStore.get();assertCurrent();if(settings.conversationMode==='codex'){await this.runtime.setAvailability({state:this.desired,assertCurrent});assertCurrent();this.state={...this.state,availability:this.desired,capture:false,mode:'codex'};this.emit('state',this.snapshot());return this.snapshot();}}
   await this.call(action,payload,75000,revision);
   if(action==='off'&&this.revision===revision)await this.runtime.abandonLive?.({reason:'assistant_off'});
   return this.snapshot();
  }
  if(action==='begin-lease'){
   if(this.lease||this.leasePending)throw fail('ADVISOR_CAPTURE_BUSY','Уже открыт мастер обращения.');
   this.leasePending=true;const revision=this.revision;
   try{const settings=await this.runtime.settingsStore.get();if(revision!==this.revision)throw fail('ADVISOR_VOICE_STALE','Открытие мастера отменено новой командой.');const lease={id:crypto.randomUUID(),kind:payload.kind||'training',revision,desired:this.desired,account:this.runtime.accountGeneration(),epoch:this.runtime.manifestStore.value.conversationEpoch,settingsRevision:settings.revision};this.lease=lease;
    await this.call('lease',{leaseId:lease.id},20000,revision);return {leaseId:lease.id};}catch(error){if(revision===this.revision)this.lease=null;throw error;}finally{this.leasePending=false;}
  }
  if(action==='end-lease'){
   const lease=this.lease;if(!lease||lease.id!==payload.leaseId)return {stale:true};const revision=this.revision;this.lease=null;
   const settings=await this.runtime.settingsStore.get(),restore=lease.revision===this.revision&&lease.account===this.runtime.accountGeneration()&&lease.epoch===this.runtime.manifestStore.value.conversationEpoch&&lease.settingsRevision===settings.revision;
   await this.call('end-lease',{leaseId:lease.id,restore:restore?lease.desired:'off'},75000,revision);for(const event of this.heldReplies.splice(0))void this.deliverReply(event).catch(()=>{});return {restored:restore};
  }
  return this.call(action,payload,action==='test'?90000:action==='preview'?90000:20000);
 }
 async dispose(){
  this.unsubscribeCueLocale?.();
  this.utterances.clear();
  await this.overlay?.dispose();
  this.closing=true;++this.revision;this.desired='off';this.runtime.removeListener('state',this.onRuntimeState);this.runtime.removeListener('completed-reply',this.onReply);this.wake.removeListener('event',this.onWake);
  if(this.host){try{await this.call('off',{},5000);}catch(_){}const host=this.host;this.host=null;if(!host.isDestroyed())host.destroy();}
  this.closed=true;
  for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(fail('ADVISOR_VOICE_CLOSED','Аудиослужба завершена.'));}this.pending.clear();await Promise.all([this.wake.stop(),this.training.cancel()]);
 }
}
module.exports={AdvisorVoiceController,lean};
