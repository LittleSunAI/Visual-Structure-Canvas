"use strict";
const {WakeService}=require("../advisor/wake-service");
const {WakeTraining}=require("../advisor/wake-training");
const {nativeDialogText}=require("../localization/native-dialog-text");

function registerAdvisorIpc({ipcMain,getMainWindow,runtime,dialog,projectCatalog,openWakeRoot,voiceController,voiceSettingsService,readDialogText=nativeDialogText}={}){
  const wake=voiceController?.wake||new WakeService({openWakeRoot});
  const training=voiceController?.training||new WakeTraining({root:openWakeRoot,models:wake.models});
  const hostChannels=new Set(["advisor:wake-start","advisor:wake-mode","advisor:wake-stop","advisor:wake-audio","advisor:start-live","advisor:live-event","advisor:abandon-live","advisor:enqueue-message","advisor:resume-wake-queue","advisor:set-behavior","advisor:finish-live-notification","advisor:finish-spoken-notification"]);
  const assertSender=(event,channel)=>{if(voiceController?.isHost(event.sender)&&hostChannels.has(channel)&&(!event.senderFrame||event.senderFrame===event.sender.mainFrame))return;const window=getMainWindow?.();if(!window||window.isDestroyed?.()||event.sender!==window.webContents||(event.senderFrame&&event.senderFrame!==event.sender.mainFrame))throw Object.assign(new Error("Advisor IPC is available only to the main Canvas window."),{code:"INVALID_ADVISOR_SENDER"});};
  const handle=(channel,fn)=>ipcMain.handle(channel,async(event,...args)=>{assertSender(event,channel);return fn(...args);});
  handle("advisor:get-state",()=>runtime.publicState());
  handle("advisor:set-availability",payload=>voiceController?voiceController.command({action:payload?.state==="active"?"on":payload?.state==="sleep"?"sleep":"off"}):runtime.setAvailability(payload||{}));
  handle("advisor:ack-notification-presentation",payload=>runtime.notificationPresentation.acknowledge(payload||{}));
  handle("advisor:read-result-images",payload=>runtime.resultPresentation.read(payload||{}));
  handle("advisor:read-questions",payload=>runtime.questionView.list(payload||{}));
  handle("advisor:answer-inbox-question",payload=>runtime.questionView.answer({...payload,approved:true}));
  handle("advisor:claim-live-notification",payload=>runtime.claimLiveNotification(payload||{}));
  handle("advisor:finish-live-notification",payload=>runtime.finishLiveNotification(payload||{}));
  handle("advisor:finish-spoken-notification",async payload=>{
    if(payload?.conversationEpoch!==runtime.manifestStore.value?.conversationEpoch||payload.accountGeneration!==runtime.accountGeneration())return {stale:true};
    await runtime.activityQueue.delivered(payload.sourceId);return {delivered:true};
  });
  handle("advisor:retry-live-notification",payload=>runtime.retryLiveNotification(payload||{}));
  handle("advisor:mark-activity-delivered",payload=>runtime.markActivityDelivered(payload?.sourceId));
  handle("advisor:send-text",payload=>runtime.sendText(payload||{}));
  handle("advisor:enqueue-message",payload=>runtime.messages.enqueue(payload||{}));
  handle("advisor:queue-control",payload=>runtime.messages.control(payload||{}));
  handle("advisor:resume-wake-queue",()=>runtime.messages.resumeRestartHold());
  handle("advisor:read-role-chat",payload=>runtime.readRoleChat(payload||{}));
  handle("advisor:send-role-message",payload=>runtime.sendRoleMessage(payload||{}));
  handle("advisor:new-analysis",payload=>runtime.analysis.start(payload||{}));
  handle("advisor:attach-materials",async(payload={})=>{
    const manifest=await runtime.manifestStore.get(),assignments=await runtime.documents.get("assignments");
    const focus=payload.assignmentId?await runtime.analysis.entry(payload.assignmentId):payload.workItemId?(await runtime.openWorkItem(payload.workItemId)).item:Object.hasOwn(payload,"projectId")?null:assignments.entries.find(item=>item.id===assignments.currentFocus);
    const projectId=focus?.projectId||payload.projectId||null;if(projectId)await runtime.analysis.project(projectId);
    const picked=await dialog.showOpenDialog(getMainWindow(),{title:readDialogText()("advisorMaterials"),properties:["openFile","multiSelections"]});if(picked.canceled)return {cancelled:true};
    const added=await runtime.materials.importFiles(picked.filePaths,{conversationEpoch:manifest.conversationEpoch,projectId,workItemId:focus?.kind==="work-item"?focus.id:focus?.workItemId||null});runtime.publish();return {added};
  });
  handle("advisor:list-materials",()=>runtime.materials.list());
  handle("advisor:new-conversation",()=>runtime.newConversation());
  handle("advisor:read-conversation-archive",payload=>runtime.readConversationArchive(payload?.archiveId));
  handle("advisor:start-realtime",payload=>runtime.startRealtime(payload||{}));
  handle("advisor:append-realtime-text",payload=>runtime.appendRealtimeText(payload||{}));
  handle("advisor:stop-realtime",payload=>runtime.stopRealtime(payload||{}));
  handle("advisor:start-live",payload=>runtime.startLive(payload||{}));
  handle("advisor:live-event",payload=>runtime.handleLiveEvent(payload||{}));
  handle("advisor:abandon-live",payload=>runtime.abandonLive(payload||{}));
  handle("advisor:wake-start",payload=>wake.start(payload||{}));
  handle("advisor:wake-mode",payload=>wake.setMode(payload||{}));
  handle("advisor:wake-stop",()=>wake.stop());
  handle("advisor:wake-models",()=>wake.models.list());
  handle("advisor:wake-train",payload=>{if(voiceController&&(!voiceController.lease||voiceController.lease.kind!=="training"||voiceController.lease.id!==payload?.leaseId))throw Object.assign(Error("Обучение не принадлежит открытому мастеру."),{code:"ADVISOR_CAPTURE_BUSY"});return training.start(payload||{});});
  handle("advisor:wake-training-state",async()=>{await training.restored;return training.status();});
  handle("advisor:wake-training-cancel",()=>training.cancel());
  training.on("progress",value=>{const window=getMainWindow?.();if(window&&!window.isDestroyed())window.webContents.send("advisor:wake-training-progress",value);});
  ipcMain.on("advisor:wake-audio",(event,data)=>{try{assertSender(event,"advisor:wake-audio");wake.audio(data);}catch(_){}});
  wake.on("event",value=>{const window=getMainWindow?.();if(window&&!window.isDestroyed())window.webContents.send("advisor:wake-event",value);});
  handle("advisor:stop",payload=>runtime.stop(payload||{}));
  handle("advisor:set-profile",payload=>runtime.setProfile(payload||{}));
  const setBehavior=async(payload={})=>{
    if(Object.hasOwn(payload,'localWakeModelId')){
      const current=await runtime.settingsStore.get(),engine=payload.localWakeEngine||current.localWakeEngine;
      if(engine==='openwakeword'){
        const model=await wake.models.resolve(payload.localWakeModelId);if(model.personal&&!model.verified)throw Error('Сначала проверьте распознавание нового обращения.');payload={...payload,localWakeModelPhrase:model.phrase};
      }else{
        if(payload.localWakeModelId!==(current.localWakeModelId||"hey_jarvis"))throw Error('Выбирать модель OpenWakeWord можно в режиме OpenWakeWord.');payload={...payload,localWakeModelPhrase:current.localWakeModelPhrase||'hey jarvis'};
      }
    }else if(Object.hasOwn(payload,'localWakeModelPhrase'))throw Error('Выберите модель обращения из списка.');
    return runtime.setBehavior(payload);
  };
  handle("advisor:set-behavior",setBehavior);
  if(voiceController&&voiceSettingsService){const coordinator=new (require('../advisor/voice-settings-coordinator').AdvisorVoiceSettingsCoordinator)({runtime,voiceSettings:voiceSettingsService,controller:voiceController,setBehavior});handle('advisor:save-voice-settings',payload=>coordinator.save(payload));}
  handle("advisor:list-analyst-models",()=>runtime.analysis.models());
  handle("advisor:mutate-document",payload=>runtime.mutateDocument(payload||{}));
  handle("advisor:save-record",payload=>runtime.saveRecord(payload||{}));
  handle("advisor:archive-record",payload=>runtime.archiveRecord(payload||{}));
  handle("advisor:list-attached-scopes",()=>runtime.scopes.list());
  handle("advisor:attach-project",async payload=>{const expectedRevision=payload?.expectedScopeRevision,project=await projectCatalog.resolve(String(payload?.projectId||""),{requireUuid:false});return runtime.attachRoot(project.sourceRoot,{expectedRevision,projectId:project.projectId,origin:"registered-project"});});
  handle("advisor:attach-folder",async payload=>{const result=await dialog.showOpenDialog(getMainWindow(),{title:readDialogText()("advisorFolder"),properties:["openDirectory"]});if(result.canceled||!result.filePaths?.[0])return runtime.scopes.list();return runtime.attachRoot(result.filePaths[0],{expectedRevision:payload?.expectedScopeRevision,origin:"folder-picker"});});
  handle("advisor:detach-scope",payload=>runtime.detachRoot(payload?.grantId,payload?.expectedScopeRevision));
  handle("advisor:overview",()=>runtime.overview());
  handle("advisor:run-project-action",payload=>runtime.runProjectAction(payload||{}));
  handle("advisor:stop-action",payload=>runtime.stopAction(payload?.actionRunId));
  handle("advisor:preview-full-reset",()=>runtime.previewFullReset());
  handle("advisor:confirm-full-reset",payload=>runtime.confirmFullReset(payload||{}));
  handle("advisor:set-history-retention",payload=>runtime.setHistoryRetention(payload||{}));
  handle("advisor:export-timeline",async()=>{
    const text=readDialogText();
    const result=await dialog.showSaveDialog(getMainWindow(),{
      title:text("advisorHistory"),defaultPath:"canvas-advisor-history.zip",
      filters:[{name:text("zipArchive"),extensions:["zip"]}],properties:["showOverwriteConfirmation"]
    });
    if(result.canceled||!result.filePath)return {cancelled:true};
    return runtime.exportTimeline(result.filePath);
  });
  runtime.on("state",state=>{const window=getMainWindow?.();if(window&&!window.isDestroyed())window.webContents.send("advisor:state",state);});
  runtime.on("message",event=>{const window=getMainWindow?.();if(window&&!window.isDestroyed())window.webContents.send("advisor:message",event);});
  runtime.on("stream",event=>{const window=getMainWindow?.();if(window&&!window.isDestroyed())window.webContents.send("advisor:stream",event);});
  runtime.on("completed-reply",event=>{const window=getMainWindow?.();if(window&&!window.isDestroyed())window.webContents.send("advisor:completed-reply",event);});
  runtime.on("live-transcript",event=>{const window=getMainWindow?.();if(window&&!window.isDestroyed())window.webContents.send("advisor:live-transcript",event);});
  runtime.on("analysis-result",event=>{const window=getMainWindow?.();if(window&&!window.isDestroyed())window.webContents.send("advisor:analysis-result",event);});
  const removeVoiceIpc=voiceController?require('./advisor-voice').registerAdvisorVoiceIpc({ipcMain,getMainWindow,controller:voiceController}):()=>{};
  return {dispose:async()=>{removeVoiceIpc();if(voiceController)await voiceController.dispose();else await Promise.all([wake.stop(),training.cancel()]);}};
}

module.exports={registerAdvisorIpc};
