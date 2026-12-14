"use strict";

function registerIdeaArchitectIpc({ipcMain, service, chooseFoundationFiles = null,sendEvent=()=>{}}) {
  const handle = (channel, operation, phaseQueued=false) => {
    const listener=(_event,payload={})=>operation(payload||{});
    if(phaseQueued)listener.nativePhaseQueueAdmission=payload=>service.nativePhaseQueueAdmissionReadonly?.(channel,payload||{})||false;
    return ipcMain.handle(channel,listener);
  };
  handle("idea-architect:list", payload => service.listWorkspaces(payload));
  handle('idea-architect:execution-context',()=>service.executionContextReadonly());
  handle('idea-architect:execution-command',request=>service.controlExecution(request));
  handle("idea-architect:catalog", payload => service.catalog(payload));
  handle("idea-architect:related-groups", payload => service.relatedGroupSources(payload.subjectId));
  handle("idea-architect:create", payload => service.createWorkspace(payload));
  handle("idea-architect:view", payload => service.viewModel(payload.workspaceId, payload));
  const screens = new Map();
  const cancelled = () => Object.assign(new Error("Открытие идеи отменено."),{code:"WORKSPACE_READ_CANCELLED"});
  function screen(event,payload,mode){
    const {epoch,workspaceId}=payload||{},sender=event.sender;
    if(!Number.isSafeInteger(epoch)||epoch<0||sender.isDestroyed())throw cancelled();
    let state=screens.get(sender);
    if(!state){
      state={epoch:-1,workspaceId:null,controller:null,projectRoot:service.projectRoot()};
      screens.set(sender,state);
      const clear=()=>{state.controller?.abort();screens.delete(sender);};
      sender.once("destroyed",clear);
      sender.on("did-start-navigation",(_event,_url,inPlace,mainFrame)=>{if(mainFrame&&!inPlace)clear();});
    }
    if(epoch<state.epoch)throw cancelled();
    if(mode==="close"){
      state.controller?.abort();
      Object.assign(state,{epoch,workspaceId:null,controller:null});
      return;
    }
    if(mode==="read"&&epoch>state.epoch){
      state.controller?.abort();
      Object.assign(state,{epoch,workspaceId,controller:new AbortController(),projectRoot:service.projectRoot()});
    }
    if(state.epoch!==epoch||state.workspaceId!==workspaceId||!state.controller)throw cancelled();
    return state.controller.signal;
  }
  ipcMain.handle("idea-architect:read-screen", (event,payload) => {
    const signal=screen(event,payload,"read");
    return service.readWorkspaceScreen(payload.workspaceId,payload.stage,payload.technicalWorkspaceId,{signal});
  });
  ipcMain.handle("idea-architect:cancel-screen", (event,payload) => {screen(event,payload,"close");return true;});
  ipcMain.handle("idea-architect:open-screen-chat", (event,payload) => {
    const signal=screen(event,payload,"chat");
    return service.openStage(payload.workspaceId,payload.stage,payload.technicalWorkspaceId,null,{chatOnly:true,signal});
  });
  handle("idea-architect:open-workspace", payload => service.openWorkspace(payload.workspaceId));
  handle("idea-architect:open-stage", payload => service.openStage(payload.workspaceId, payload.stage, payload.technicalWorkspaceId));
  handle("idea-architect:document-revision", payload => service.documentRevision(payload.workspaceId, payload));
  handle("idea-architect:close", payload => service.closeWorkbench(payload));
  handle("idea-architect:compact-stage-context", payload => service.compactStageContext(payload));
  handle("idea-architect:send", payload => service.submitMessage(payload),true);
  handle("idea-architect:message-status", payload => service.messageStatus(payload));
  handle("idea-architect:check-stage", payload => service.checkStage(payload),true);
  handle("idea-architect:create-technical", payload => service.createTechnicalWorkspace(payload.workspaceId, payload),true);
  handle("idea-architect:continue-phase-operation", payload => service.continuePhaseOperation(payload),true);
  handle("idea-architect:cancel-phase-operation", payload => service.cancelPhaseOperation(payload),true);
  handle("idea-architect:restart-phase-operation", payload => service.restartPhaseOperation(payload),true);
  handle("idea-architect:create-plan", payload => service.createPlan(payload.workspaceId,payload));
  handle("idea-architect:continue-plan", payload => service.continuePlan(payload.workspaceId,payload));
  handle("idea-architect:plan-control", payload => service.planControl(payload));
  handle("idea-architect:plan-view", payload => service.planView(payload.workspaceId,payload.planWorkspaceId));
  handle("idea-architect:plan-progress", payload => service.planProgress(payload));
  handle("idea-architect:plan-conversation", payload => service.planConversation(payload));
  handle("idea-architect:open-ordinary-chat", payload => service.openOrdinaryChat(payload.workspaceId,payload));
  handle("idea-architect:open-implementation-chat", payload => service.openImplementationChat(payload.workspaceId, payload));
  handle("idea-architect:stop-phase-operation", payload => service.stopPhaseOperation(payload||{}));
  handle("idea-architect:select-technical", payload => service.selectTechnicalWorkspace(payload.workspaceId, payload.technicalWorkspaceId));
  handle("idea-architect:sync-subject", payload => service.syncSubject(payload.workspaceId));
  handle("idea-architect:update-view", payload => service.updateViewState(payload.workspaceId, payload.patch));
  handle("idea-architect:update-settings", payload => service.updateSettings(payload.workspaceId, payload.patch, payload.technicalWorkspaceId, {expectedWorkspaceSettingsRevision:payload.expectedWorkspaceSettingsRevision,expectedTechnicalSettingsRevision:payload.expectedTechnicalSettingsRevision}));
  handle('idea-architect:preview-workspace-deletion',payload=>service.previewWorkspaceDeletion(payload.workspaceId));
  handle('idea-architect:delete-workspace',async payload=>{const root=service.projectRoot();const result=await service.deleteWorkspace(payload);if(result.deleted)for(const state of screens.values())if(state.workspaceId===payload.workspaceId&&state.projectRoot===root)state.controller?.abort();return result;});
  handle("idea-architect:archive", payload => service.archiveWorkspace(payload.workspaceId, payload.archived !== false));
  handle("idea-architect:update-foundation", payload => service.updateFoundation(payload));
  handle("idea-architect:choose-foundation-materials", async payload => {
    if (typeof chooseFoundationFiles !== "function") throw new Error("Выбор материалов основания недоступен.");
    const paths = await chooseFoundationFiles();
    if (!paths?.length) return {cancelled:true,viewModel:await service.viewModel(payload.workspaceId)};
    return service.addFoundationMaterials({...payload,paths});
  });
  handle("idea-architect:add-foundation-materials", payload => service.addFoundationMaterials(payload));
  handle("idea-architect:remove-foundation-material", payload => service.removeFoundationMaterial(payload));
  handle("idea-architect:foundation-thumbnail", payload => service.foundationThumbnail(payload));
  handle("idea-architect:launch-foundation", payload => service.launchFoundation(payload));
  handle("idea-architect:stop-foundation-launch", payload => service.stopFoundationLaunch(payload));
  const pending=new Map();let scheduled=false,disposed=false;
  const changed=event=>{if(disposed||typeof event?.projectId!=='string'||!event.projectId||event.projectId.length>1024)return;pending.set(event.projectId,{projectId:event.projectId});if(scheduled)return;scheduled=true;setImmediate(()=>{scheduled=false;if(disposed)return;for(const value of pending.values())sendEvent('idea-architect:execution-changed',value);pending.clear();});};
  for(const event of ['idea-general-execution-changed','idea-phase-activity-changed','idea-stage-activity-changed'])service.chatService?.on?.(event,changed);
  return()=>{disposed=true;pending.clear();for(const event of ['idea-general-execution-changed','idea-phase-activity-changed','idea-stage-activity-changed'])service.chatService?.off?.(event,changed);};
}

module.exports = {registerIdeaArchitectIpc};
