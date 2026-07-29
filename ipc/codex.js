function registerCodexIpc({ipcMain, getWindows, connectionService, chatService, sendChatMessage=null, stopChatTurn=null, dialog, getMainWindow}) {
  ipcMain.handle("codex:get-status", () => connectionService.getStatus());
  ipcMain.handle("codex:test-connection", () => connectionService.checkConnection());
  ipcMain.handle("codex:start-login", () => connectionService.startLogin());
  ipcMain.handle("codex:stop", () => connectionService.stop());
  ipcMain.handle("codex:get-chat-state", () => chatService.getState());
  ipcMain.handle("codex:send-chat-message", (_event, payload) => sendChatMessage ? sendChatMessage(payload) : chatService.sendMessage(payload));
  ipcMain.handle("codex:stop-chat-turn", () => stopChatTurn ? stopChatTurn() : chatService.stopActiveTurn());
  ipcMain.handle("codex:load-models", () => chatService.loadModels());
  ipcMain.handle("codex:update-settings", (_event, patch) => chatService.updateSettings(patch || {}));
  ipcMain.handle("codex:choose-attachments", async () => {
    const result = await dialog.showOpenDialog(getMainWindow(), {title: "Прикрепить файлы к сообщению Codex", properties: ["openFile", "multiSelections"]});
    return result.canceled ? chatService.getState() : chatService.addAttachments(result.filePaths);
  });
  ipcMain.handle("codex:stage-attachments", (_event, paths) => chatService.addAttachments(Array.isArray(paths) ? paths : []));
  ipcMain.handle("codex:clipboard-image", (_event, dataUrl) => chatService.addClipboardImage(dataUrl));
  ipcMain.handle("codex:remove-attachment", (_event, id) => chatService.removeAttachment(id));
  ipcMain.handle("codex:clear-attachments", () => chatService.clearAttachments());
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
}

module.exports = {registerCodexIpc};
