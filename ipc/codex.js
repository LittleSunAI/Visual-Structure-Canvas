function registerCodexIpc({ipcMain, getWindows, connectionService, chatService, usageStatisticsService=null, sendChatMessage=null, sendManagedMessage=null, queueChatMessage=null, steerChatMessage=null, stopChatTurn=null, operationService=null, implementationDocumentService=null, getProjectRoot=null, isCurrentOperation=null, openOutgoingFolder=null, getAdvisorTransfer=null, getAdvisorTransferContext=null, dialog, getMainWindow}) {
  ipcMain.handle("codex:get-status", () => connectionService.getStatus());
  ipcMain.handle("codex:test-connection", () => connectionService.checkConnection());
  ipcMain.handle("codex:start-login", () => connectionService.startLogin());
  ipcMain.handle("codex:stop", () => connectionService.stop());
  ipcMain.handle("codex:get-chat-state", () => chatService.getState());
  const outgoingRead=operation=>require('../multi-project/bounded-file-read').createNativeReadBudget(20*1024*1024).run(operation);
  ipcMain.handle("codex:get-outgoing-workspace", (_event,request)=>outgoingRead(()=>chatService.outgoingWorkspaceReadonly(request||{})));
  ipcMain.handle('codex:get-library-state',(_event,request)=>outgoingRead(()=>chatService.libraryStateReadonly(request||{})));
  ipcMain.handle('codex:get-library-preview',(_event,request)=>require('../multi-project/bounded-file-read').createNativeReadBudget(256*1024*1024).run(()=>chatService.libraryPreviewReadonly(request||{})));
  const clearLibrary=(_event,request)=>chatService.clearOrdinaryLibrary(request||{});
  clearLibrary.nativeCommandReplay=({args})=>outgoingRead(()=>chatService.libraryCleanupReceiptReadonly(args[0]||{}));
  ipcMain.handle('codex:clear-chat-library',clearLibrary);
  const setLibraryRetention=(_event,request)=>chatService.setOrdinaryLibraryRetention(request||{});
  setLibraryRetention.nativeCommandReplay=({args})=>outgoingRead(()=>chatService.libraryRetentionReceiptReadonly(args[0]||{}));
  ipcMain.handle('codex:set-library-retention',setLibraryRetention);
  const createOutgoingWorkspace=(_event,request)=>outgoingRead(()=>chatService.ensureOutgoingWorkspace(request||{}));
  createOutgoingWorkspace.nativeCommandReplay=({args})=>outgoingRead(()=>chatService.readOutgoingWorkspaceReceiptReadonly(args[0]||{}));
  ipcMain.handle("codex:create-outgoing-workspace",createOutgoingWorkspace);
  ipcMain.handle("codex:open-outgoing-workspace",async(_event,request)=>{
    const value=await outgoingRead(()=>chatService.outgoingWorkspaceFolderReadonly(request||{}));
    if(!value.exists||!value.coverage?.complete||!openOutgoingFolder)throw Object.assign(Error('Папка разговора недоступна.'),{code:'CHAT_WORKSPACE_UNCONFIRMED'});
    return openOutgoingFolder(value.folder);
  });
  ipcMain.handle("codex:get-transfer-preview", (_event, request) => chatService.previewOrdinaryTransferReadonly(request || {}));
  ipcMain.handle("codex:get-captured-transfer", (_event, request) => {const sourceRoot=getProjectRoot?.();return chatService.readCapturedOrdinaryTransferReadonly(request||{},{sourceRoot,projectId:sourceRoot&&chatService.projectIdForSourceReadonly?.(sourceRoot),allowAbsent:true});});
  const createTransferBundle=(_event,request)=>chatService.prepareOrdinaryTransfer(request || {});
  createTransferBundle.nativeCommandReplay=({args})=>chatService.readOrdinaryTransferReceiptReadonly(args[0] || {});
  ipcMain.handle("codex:create-transfer-bundle", createTransferBundle);
  if(getAdvisorTransfer&&getAdvisorTransferContext){
    const readAdvisor=operation=>require('../multi-project/bounded-file-read').createNativeReadBudget(96*1024*1024).run(operation);
    const context=async()=>{const root=getProjectRoot?.(),projectId=root&&chatService.projectIdForSourceReadonly?.(root);if(!projectId)throw Object.assign(Error('Откройте исходный проект.'),{code:'TARGET_MISMATCH'});return getAdvisorTransferContext(projectId);};
    const owner=()=>{const value=getAdvisorTransfer();if(!value)throw Object.assign(Error('Ассистент ещё загружается.'),{code:'ADVISOR_TRANSFER_UNAVAILABLE'});return value;};
    ipcMain.handle('codex:get-advisor-transfer-target',()=>readAdvisor(async()=>owner().targetReadonly(await context())));
    ipcMain.handle('codex:get-advisor-transfer-receipt',(_event,request)=>readAdvisor(async()=>owner().receiptReadonly(await context(),request||{})));
    const receive=(_event,request)=>require('../multi-project/bounded-file-read').createNativeReadBudget(256*1024*1024).run(async()=>{
      const captured=await context(),assertCurrent=async()=>{if(JSON.stringify(await context())!==JSON.stringify(captured))throw Object.assign(Error('Проект передачи изменился.'),{code:'TARGET_MISMATCH'});},receiver=owner();receiver.request(request);const prior=await receiver.receiptReadonly(captured,request);if(prior)return prior;
      return receiver.receive(captured,request,{assertCurrent});
    });
    receive.nativeCommandReplay=({args})=>readAdvisor(async()=>{const receipt=await owner().receiptReadonly(await context(),args[0]||{});if(!receipt)throw Object.assign(Error('Приём Ассистентом ещё не подтверждён.'),{code:'ADVISOR_TRANSFER_RECEIPT_UNAVAILABLE'});return receipt;});
    ipcMain.handle('codex:add-advisor-transfer',receive);
  }
  ipcMain.handle("codex:reset-rate-limit", () => usageStatisticsService?.consumeResetCredit());
  ipcMain.handle("codex:send-chat-message", (_event, payload) => sendChatMessage ? sendChatMessage(payload) : chatService.sendMessage(payload));
  ipcMain.handle("codex:queue-chat-message", (_event, payload) => queueChatMessage ? queueChatMessage(payload) : chatService.enqueueOrdinaryMessage(payload));
  ipcMain.handle("codex:release-queued-message", (_event, queueId, conversationTarget) => chatService.releaseQueuedMessage(queueId, conversationTarget || null));
  ipcMain.handle("codex:cancel-queued-submission", (_event, queueId, conversationTarget) => chatService.cancelQueuedSubmission(queueId, conversationTarget || null));
  ipcMain.handle("codex:steer-queued-message", (_event, queueId, conversationTarget) => chatService.steerQueuedMessage(queueId, conversationTarget || null));
  ipcMain.handle("codex:remove-queued-message", (_event, queueId, conversationTarget) => chatService.removeQueuedMessage(queueId, conversationTarget || null));
  ipcMain.handle("codex:remove-active-canvas-context", (_event, value) => chatService.removeActiveCanvasContextItem(value || {}));
  ipcMain.handle("codex:clear-active-canvas-context", () => chatService.clearActiveCanvasContextItems());
  ipcMain.handle("codex:clear-added-context", (_event,expectedComposer) => chatService.clearAddedContextItems({expectedComposer}));
  ipcMain.handle("codex:begin-queued-message-edit", (_event, queueId, conversationTarget) => chatService.beginQueuedMessageEdit(queueId, conversationTarget || null));
  const queueEditErrorPresentation=require('../localization/codex-error-presentation');
  ipcMain.handle("codex:save-queued-message-edit", async (_event, queueId, payload, conversationTarget) => {
    try{return await chatService.saveQueuedMessageEdit(queueId,payload||{},conversationTarget||null);}
    catch(error){
      if(!queueEditErrorPresentation.lookup(error))throw error;
      return {queueEditError:{code:error.code,userMessage:error.userMessage,technicalMessage:error.technicalMessage,presentation:error.presentation}};
    }
  });
  ipcMain.handle("codex:cancel-queued-message-edit", (_event, queueId, conversationTarget) => chatService.cancelQueuedMessageEdit(queueId, conversationTarget || null));
  ipcMain.handle("codex:ordinary-dispatcher-overview", () => chatService.dispatcherOrdinaryOverview());
  ipcMain.handle("codex:update-queued-message", (_event, queueId, payload) => chatService.updateQueuedMessage(queueId, payload || {}));
  ipcMain.handle("codex:remove-queued-attachment", (_event, queueId, attachmentId) => chatService.removeQueuedAttachment(queueId, attachmentId));
  ipcMain.handle("codex:stage-queued-attachments", (_event, queueId, paths) => chatService.addAttachmentsToQueue(queueId, Array.isArray(paths) ? paths : []));
  ipcMain.handle("codex:choose-queued-attachments", async (_event, queueId) => {
    const result = await dialog.showOpenDialog(getMainWindow(), {title:"Прикрепить файлы к сообщению очереди", properties:["openFile", "multiSelections"]});
    return result.canceled ? chatService.dispatcherOrdinaryOverview() : chatService.addAttachmentsToQueue(queueId, result.filePaths);
  });
  ipcMain.handle("codex:resume-chat-queue", (_event, conversationTarget) => chatService.resumeOrdinaryQueue(conversationTarget || null));
  ipcMain.handle("codex:steer-chat-message", (_event, payload) => steerChatMessage ? steerChatMessage(payload) : chatService.steerActiveTurn(payload));
  ipcMain.handle("codex:stop-chat-turn", (_event, conversationTarget) => stopChatTurn ? stopChatTurn(conversationTarget || null) : chatService.stopActiveTurn(conversationTarget || null));
  ipcMain.handle("codex:operation-action", async (_event, payload = {}) => {
    const root=getProjectRoot?.(),projected=chatService.getState()?.operationProjection?.operation,currentAllowed=projected?.operationId===payload.operationId||await isCurrentOperation?.(payload.operationId),record=root&&operationService?await operationService.store.get(root,payload.operationId):null,current=projected?.operationId===payload.operationId?projected:record?operationService.projection.fromRecords([record],()=>true):null;
    if(!operationService||!root||!currentAllowed||!record)throw new Error("Операция больше не является активной для этого чата.");
    if(payload.action==="check")return operationService.check(root,record.operationId);
    if(payload.action==="stop")return record.owner==="ordinary-chat"?(stopChatTurn?stopChatTurn():chatService.stopActiveTurn()):operationService.requestStop(root,record.operationId);
    if(payload.action==="close")return operationService.event(root,record.operationId,{type:"pill-closed",sourceEventId:`pill-close:${record.attemptId}`});
    if(payload.action==="repeat"){
      if(!current?.terminal||!["error","stopped","lost"].includes(current.result))throw new Error("Повтор доступен только после завершённой неуспешной попытки.");
      const lastUser=[...(chatService.active()?.messages||[])].reverse().find(message=>message.role==="user"&&!message.managedTaskBridge);
      const text=String(lastUser?.text||"").trim();
      if(!text)throw new Error("Исходный запрос недоступен для безопасного повтора.");
      if (record.owner === "managed-task") {
        if(!sendManagedMessage)throw new Error("Managed repeat route is unavailable.");
        return sendManagedMessage({text, source:"operation-repeat", taskId:record.ownerRef?.taskId||record.correlation?.taskId||null, runId:record.correlation?.runId||null, threadId:record.ownerRef?.threadId||record.correlation?.threadId||null});
      }
      return chatService.sendMessage({text, source:"operation-repeat", threadId:record.ownerRef?.threadId||record.correlation?.threadId||null});
    }
    throw new Error("Недоступное действие операции.");
  });
  ipcMain.handle("codex:load-models", () => chatService.loadModels());
  ipcMain.handle("codex:update-settings", (_event, patch) => chatService.updateSettings(patch || {}));
  ipcMain.handle("codex:choose-attachments", async (_event,expectedComposer) => {
    const captured=chatService.captureComposerMaterialOwner(expectedComposer);
    const result = await dialog.showOpenDialog(getMainWindow(), {title: "Прикрепить файлы к сообщению Codex", properties: ["openFile", "multiSelections"]});
    chatService.captureComposerMaterialOwner(captured);return result.canceled ? chatService.getState() : chatService.addAttachments(result.filePaths,{expectedComposer:captured});
  });
  ipcMain.handle("codex:stage-attachments", (_event, paths,expectedComposer) => chatService.addAttachments(Array.isArray(paths) ? paths : [],{expectedComposer}));
  ipcMain.handle("codex:list-implementation-documents", () => implementationDocumentService ? implementationDocumentService.list(getProjectRoot?.()) : []);
  ipcMain.handle("codex:attach-implementation-documents", async (_event, ids,expectedComposer) => {
    const captured=chatService.captureComposerMaterialOwner(expectedComposer);
    if (!implementationDocumentService) throw new Error("Документы подготовки внедрения недоступны.");
    const paths = await implementationDocumentService.resolve(getProjectRoot?.(), ids);
    return chatService.addAttachments(paths,{expectedComposer:captured});
  });
  ipcMain.handle("codex:clipboard-image", (_event, dataUrl,expectedComposer) => chatService.addClipboardImage(dataUrl,{expectedComposer}));
  ipcMain.handle("codex:remove-attachment", (_event, id,expectedComposer) => chatService.removeAttachment(id,{expectedComposer}));
  ipcMain.handle("codex:clear-attachments", (_event,expectedComposer) => chatService.clearAttachments({expectedComposer}));
  ipcMain.handle("codex:decide-approval", (_event, id, decision) => chatService.decideApproval(id, decision));
  ipcMain.handle("codex:new-chat", () => chatService.createNewChatDraft());
  ipcMain.handle("codex:list-chats", (_event, options) => chatService.loadHistory(options || {}));
  ipcMain.handle("codex:open-chat", (_event, threadId) => chatService.openThread(threadId));
  ipcMain.handle("codex:rename-chat", (_event, title) => chatService.renameActive(title));
  ipcMain.handle("codex:archive-chat", () => chatService.archiveActive());
  ipcMain.handle("codex:unarchive-chat", (_event, threadId) => chatService.unarchiveThread(threadId));
  ipcMain.handle("codex:delete-chat", () => chatService.deleteActive());
  ipcMain.handle("codex:rename-thread", (_event, threadId, title) => chatService.renameThread(threadId, title));
  ipcMain.handle("codex:archive-thread", (_event, threadId) => chatService.archiveThread(threadId));
  ipcMain.handle("codex:delete-thread", (_event, threadId) => chatService.deleteThread(threadId));
  ipcMain.handle("codex:restore-chat", () => chatService.restoreProject());
  ipcMain.handle("codex:restore-ordinary-chat", () => chatService.restoreOrdinaryProject());
  connectionService.on("status", status => {
    for (const window of getWindows()) {
      if (!window.isDestroyed()) window.webContents.send("codex:status", status);
    }
  });
  chatService.on("state", state => {
    for (const window of getWindows()) {
      if (!window.isDestroyed()) window.webContents.send("codex:chat-state", state);
    }
  });
  chatService.on("patch", patch => {
    for (const window of getWindows()) {
      if (!window.isDestroyed()) window.webContents.send("codex:chat-patch", patch);
    }
  });
}

module.exports = {registerCodexIpc};
