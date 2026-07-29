const electron = require("electron");
const {contextBridge, ipcRenderer} = electron;

contextBridge.exposeInMainWorld("desktopAPI", {
  openProject: projectRoot => ipcRenderer.invoke("project:open", projectRoot),
  saveProject: payload => ipcRenderer.invoke("project:save", payload),
  chooseFiles: () => ipcRenderer.invoke("files:choose","files"),
  chooseFolder: () => ipcRenderer.invoke("files:choose","folder"),
  exportProject: payload => ipcRenderer.invoke("project:export", payload),
  ui: {
    setZoomFactor: factor => ipcRenderer.invoke("ui:set-zoom-factor", factor),
    setTitleBarTheme: theme => ipcRenderer.invoke("ui:set-titlebar-theme", theme),
    windowState: () => ipcRenderer.invoke("ui:window-state"),
    windowControl: action => ipcRenderer.send("ui:window-control", action),
    onWindowStateChanged: callback => {const listener=(_event,value)=>callback(value);ipcRenderer.on("ui:window-state-changed",listener);return()=>ipcRenderer.removeListener("ui:window-state-changed",listener);}
  },
  recovery: {
    saveSnapshot: payload => ipcRenderer.invoke("recovery:save-snapshot", payload || {}),
    inspect: payload => ipcRenderer.invoke("recovery:inspect", payload || {}),
    read: id => ipcRenderer.invoke("recovery:read", id || null),
    discard: () => ipcRenderer.invoke("recovery:discard"),
    markDurable: projectJson => ipcRenderer.invoke("recovery:mark-durable", projectJson),
    saveSourceDraft: payload => ipcRenderer.invoke("recovery:save-source-draft", payload || {}),
    readSourceDraft: payload => ipcRenderer.invoke("recovery:read-source-draft", payload || {}),
    discardSourceDraft: relativePath => ipcRenderer.invoke("recovery:discard-source-draft", relativePath)
  },
  git: {
    status: () => ipcRenderer.invoke("git:status"),
    refs: () => ipcRenderer.invoke("git:refs"),
    summary: options => ipcRenderer.invoke("git:summary", options || {}),
    diff: options => ipcRenderer.invoke("git:diff", options || {})
  },
  aiSafety: {
    settings: () => ipcRenderer.invoke("ai-safety:settings"),
    updateSettings: patch => ipcRenderer.invoke("ai-safety:update-settings", patch || {}),
    preflight: options => ipcRenderer.invoke("ai-safety:preflight", options || {}),
    messagePreflight: options => ipcRenderer.invoke("ai-safety:message-preflight", options || {}),
    approve: options => ipcRenderer.invoke("ai-safety:approve", options || {})
  },
  release: {
    info: () => ipcRenderer.invoke("release:info"),
    checkUpdate: () => ipcRenderer.invoke("release:check-update"),
    exportSupport: () => ipcRenderer.invoke("release:export-support"),
    onUpdateStatus: callback => {const listener=(_event,value)=>callback(value);ipcRenderer.on("release:update-status",listener);return()=>ipcRenderer.removeListener("release:update-status",listener);}
  },
  journal: {
    openWindow: () => ipcRenderer.invoke("journal:open-window"),
    get: () => ipcRenderer.invoke("journal:get"),
    list: filters => ipcRenderer.invoke("journal:list", filters),
    updateSettings: patch => ipcRenderer.invoke("journal:update-settings", patch),
    record: entry => ipcRenderer.invoke("journal:record", entry),
    clearMemory: () => ipcRenderer.invoke("journal:clear-memory"),
    exportJson: () => ipcRenderer.invoke("journal:export"),
    runCodeMapDiagnostics: checks => ipcRenderer.invoke("journal:run-code-map-diagnostics", {checks}),
    onCodeMapDiagnosticsProgress: callback => { const listener = (_event, progress) => callback(progress); ipcRenderer.on("journal:code-map-diagnostics-progress", listener); return () => ipcRenderer.removeListener("journal:code-map-diagnostics-progress", listener); },
    subscribe: callback => { const listener = (_event, change) => callback(change); ipcRenderer.on("journal:changed", listener); return () => ipcRenderer.removeListener("journal:changed", listener); }
  },
  codeMap: {
    status: () => ipcRenderer.invoke("code-map:status"),
    prepare: () => ipcRenderer.invoke("code-map:prepare"),
    load: () => ipcRenderer.invoke("code-map:load"),
    projectTree: () => ipcRenderer.invoke("code-map:project-tree"),
    loadDescriptions: () => ipcRenderer.invoke("code-map:load-descriptions"),
    saveDescriptions: descriptions => ipcRenderer.invoke("code-map:save-descriptions", descriptions),
    reconcileDescriptions: () => ipcRenderer.invoke("code-map:reconcile-descriptions"),
    descriptionJobStatus: () => ipcRenderer.invoke("code-map:description-job-status"),
    startDescriptionJob: options => ipcRenderer.invoke("code-map:description-job-start", options || {}),
    pauseDescriptionJob: () => ipcRenderer.invoke("code-map:description-job-pause"),
    stopDescriptionJob: () => ipcRenderer.invoke("code-map:description-job-stop"),
    requestTrashProjectItem: request => ipcRenderer.invoke("code-map:request-trash-project-item", request || {}),
    onItemTrashed: callback => { const listener = (_event, payload) => callback(payload); ipcRenderer.on("code-map:item-trashed", listener); return () => ipcRenderer.removeListener("code-map:item-trashed", listener); },
    onDiagnosticsRequest: callback => { const listener = (_event, payload) => callback(payload); ipcRenderer.on("code-map:diagnostics-request", listener); return () => ipcRenderer.removeListener("code-map:diagnostics-request", listener); },
    sendDiagnosticsProgress: payload => ipcRenderer.send("code-map:diagnostics-progress", payload),
    sendDiagnosticsResponse: payload => ipcRenderer.send("code-map:diagnostics-response", payload),
    saveLayout: layout => ipcRenderer.invoke("code-map:save-layout", layout),
    scan: () => ipcRenderer.invoke("code-map:scan"),
    symbolSource: symbolId => ipcRenderer.invoke("code-map:symbol-source", symbolId),
    readSourceFile: relativePath => ipcRenderer.invoke("code-map:read-source-file", relativePath),
    readProjectFile: relativePath => ipcRenderer.invoke("code-map:read-project-file", relativePath),
    createProjectItem: request => ipcRenderer.invoke("code-map:create-project-item", request),
    moveProjectItem: request => ipcRenderer.invoke("code-map:move-project-item", request),
    moveProjectFile: request => ipcRenderer.invoke("code-map:move-project-file", request),
    saveTextFile: request => ipcRenderer.invoke("code-map:save-text-file", request),
    saveTextDraft: request => ipcRenderer.invoke("code-map:save-text-draft", request),
    saveSourceFile: request => ipcRenderer.invoke("code-map:save-source-file", request),
    saveSourceDraft: request => ipcRenderer.invoke("code-map:save-source-draft", request),
    rescanSourceFile: relativePath => ipcRenderer.invoke("code-map:rescan-source-file", relativePath),
    runExport: request => ipcRenderer.invoke("code-map:run-export", request)
  },
  tasks: {
    openCenter: navigation => ipcRenderer.invoke("tasks:open-center", navigation),
    chooseProject: () => ipcRenderer.invoke("tasks:choose-project"),
    connectProject: projectRoot => ipcRenderer.invoke("tasks:connect-project", projectRoot),
    list: () => ipcRenderer.invoke("tasks:list"),
    overview: () => ipcRenderer.invoke("tasks:overview"),
    detail: id => ipcRenderer.invoke("tasks:detail", id),
    queueState: () => ipcRenderer.invoke("tasks:queue-state"),
    setQueuePaused: paused => ipcRenderer.invoke("tasks:set-queue-paused", paused),
    defaults: () => ipcRenderer.invoke("tasks:defaults"),
    updateDefaults: patch => ipcRenderer.invoke("tasks:update-defaults", patch),
    modelTemplates: () => ipcRenderer.invoke("tasks:model-templates"),
    saveModelTemplate: input => ipcRenderer.invoke("tasks:save-model-template", input),
    create: input => ipcRenderer.invoke("tasks:create", input),
    update: (id, patch) => ipcRenderer.invoke("tasks:update", id, patch),
    updatePlan: (id, input) => ipcRenderer.invoke("tasks:update-plan", id, input),
    updateStageRoute: (id, stageId, input) => ipcRenderer.invoke("tasks:update-stage-route", id, stageId, input),
    updateStageRoutes: (id, input) => ipcRenderer.invoke("tasks:update-stage-routes", id, input),
    runSafe: id => ipcRenderer.invoke("tasks:run-safe", id),
    reopenIncomplete: id => ipcRenderer.invoke("tasks:reopen-incomplete", id),
    sendToCodex: id => ipcRenderer.invoke("tasks:send-to-codex", id),
    pause: id => ipcRenderer.invoke("tasks:pause", id),
    stop: id => ipcRenderer.invoke("tasks:stop", id),
    cancel: id => ipcRenderer.invoke("tasks:cancel", id),
    retry: id => ipcRenderer.invoke("tasks:retry", id),
    reorder: (id, queuePosition) => ipcRenderer.invoke("tasks:reorder", id, queuePosition),
    approveExecution: id => ipcRenderer.invoke("tasks:approve-execution", id),
    subscribe: callback => { const listener = () => callback(); ipcRenderer.on("tasks:changed", listener); return () => ipcRenderer.removeListener("tasks:changed", listener); },
    subscribeNavigation: callback => { const listener = (_event, navigation) => callback(navigation || {}); ipcRenderer.on("tasks:navigate", listener); return () => ipcRenderer.removeListener("tasks:navigate", listener); }
  },
  openFile: sourcePath => ipcRenderer.invoke("file:open", sourcePath),
  previewFile: sourcePath => ipcRenderer.invoke("file:preview", sourcePath),
  revealFile: sourcePath => ipcRenderer.invoke("file:reveal", sourcePath),
  openExternal: url => ipcRenderer.invoke("external:open", url),
  codex: {
    getStatus: () => ipcRenderer.invoke("codex:get-status"),
    testConnection: () => ipcRenderer.invoke("codex:test-connection"),
    startLogin: () => ipcRenderer.invoke("codex:start-login"),
    stop: () => ipcRenderer.invoke("codex:stop"),
    subscribeToStatus: callback => {
      const listener = (_event, status) => callback(status);
      ipcRenderer.on("codex:status", listener);
      return () => ipcRenderer.removeListener("codex:status", listener);
    },
    getChatState: () => ipcRenderer.invoke("codex:get-chat-state"),
    sendChatMessage: payload => ipcRenderer.invoke("codex:send-chat-message", payload),
    getManagedMode: () => ipcRenderer.invoke("codex:get-managed-mode"),
    setManagedMode: patch => ipcRenderer.invoke("codex:set-managed-mode", patch),
    sendManagedMessage: payload => ipcRenderer.invoke("codex:send-managed-message", payload),
    stopChatTurn: () => ipcRenderer.invoke("codex:stop-chat-turn"),
    loadModels: () => ipcRenderer.invoke("codex:load-models"),
    updateSettings: patch => ipcRenderer.invoke("codex:update-settings", patch),
    chooseAttachments: () => ipcRenderer.invoke("codex:choose-attachments"),
    addAttachments: paths => ipcRenderer.invoke("codex:stage-attachments", paths),
    addClipboardImage: dataUrl => ipcRenderer.invoke("codex:clipboard-image", dataUrl),
    removeAttachment: id => ipcRenderer.invoke("codex:remove-attachment", id),
    clearAttachments: () => ipcRenderer.invoke("codex:clear-attachments"),
    decideApproval: (id, decision) => ipcRenderer.invoke("codex:decide-approval", id, decision),
    newChat: () => ipcRenderer.invoke("codex:new-chat"),
    listChats: options => ipcRenderer.invoke("codex:list-chats", options),
    openChat: threadId => ipcRenderer.invoke("codex:open-chat", threadId),
    renameChat: title => ipcRenderer.invoke("codex:rename-chat", title),
    archiveChat: () => ipcRenderer.invoke("codex:archive-chat"),
    unarchiveChat: threadId => ipcRenderer.invoke("codex:unarchive-chat", threadId),
    deleteChat: () => ipcRenderer.invoke("codex:delete-chat"),
    renameThread: (threadId, title) => ipcRenderer.invoke("codex:rename-thread", threadId, title),
    archiveThread: threadId => ipcRenderer.invoke("codex:archive-thread", threadId),
    deleteThread: threadId => ipcRenderer.invoke("codex:delete-thread", threadId),
    restoreChat: () => ipcRenderer.invoke("codex:restore-chat"),
    subscribeToChatState: callback => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on("codex:chat-state", listener);
      return () => ipcRenderer.removeListener("codex:chat-state", listener);
    }
  },
  clearProjectContext: () => ipcRenderer.invoke("project:clear-context"),
  getFilePath: file => electron.webUtils?.getPathForFile
    ? electron.webUtils.getPathForFile(file)
    : (file.path || "")
});
