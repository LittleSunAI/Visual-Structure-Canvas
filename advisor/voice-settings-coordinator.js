"use strict";
class AdvisorVoiceSettingsCoordinator {
 constructor({runtime,voiceSettings,controller,setBehavior}){Object.assign(this,{runtime,voiceSettings,controller,setBehavior});this.queue=Promise.resolve();}
 save(payload){const frozen=JSON.parse(JSON.stringify(payload));const next=this.queue.catch(()=>{}).then(()=>this.commit(frozen));this.queue=next;return next;}
 async commit(payload){
  const stages={profile:{status:'skipped'},behavior:{status:'pending'},voice:{status:payload.voice?'pending':'skipped'},apply:{status:'pending'}};
  let stage='profile';
  try{
   if(this.controller.lease)throw Object.assign(Error('Завершите проверку или обучение обращения перед сохранением.'),{code:'ADVISOR_CAPTURE_BUSY'});
   const before=await this.runtime.settingsStore.get(),patch={...payload.behavior},profileId=patch.profileId;delete patch.profileId;
   if(patch.conversationMode&&patch.conversationMode!==before.conversationMode)await this.controller.command({action:'off'});
   if(profileId&&profileId!==before.profileId){const result=await this.runtime.setProfile({profileId,expectedRevision:patch.expectedRevision});patch.expectedRevision=result.revision;stages.profile={status:'committed',revision:result.revision};}
   stage='behavior';const behavior=await this.setBehavior(patch);stages.behavior={status:'committed',revision:behavior.revision};
   stage='voice';if(payload.voice){const saved=await this.voiceSettings.save({settings:payload.voice.settings,expectedRevision:payload.voice.expectedRevision});stages.voice={status:'committed',revision:saved.revision};}
   stage='apply';if(this.controller.desired!=='off')await this.controller.command({action:'apply'});stages.apply={status:'applied'};
   return {saved:true,stages};
  }catch(error){stages[stage]={status:'failed',code:error.code||'VOICE_SETTINGS_SAVE_FAILED',message:String(error.message||error)};return {saved:false,stages,failedStage:stage,code:error.code||'VOICE_SETTINGS_SAVE_FAILED',message:String(error.message||error)};}
 }
}
module.exports={AdvisorVoiceSettingsCoordinator};
