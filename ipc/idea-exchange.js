"use strict";

function registerIdeaExchangeIpc({ipcMain, service}) {
  const handle = (channel, operation) => ipcMain.handle(channel, (_event, payload = {}) => operation(payload || {}));
  handle("idea-exchange:get-state", payload => service.getState(payload));
  handle("idea-exchange:list-snapshots", payload => service.listSnapshots(payload));
  handle("idea-exchange:create-snapshot", payload => service.createSnapshot(payload));
  handle("idea-exchange:prepare-snapshot", payload => service.prepareSnapshot(payload));
  handle("idea-exchange:commit-snapshot", payload => service.commitSnapshot(payload));
  handle("idea-exchange:exclude-snapshot-file", payload => service.excludeSnapshotFile(payload));
  handle("idea-exchange:restore-snapshot-file", payload => service.restoreSnapshotFile(payload));
  handle("idea-exchange:add-snapshot-files", payload => service.addSnapshotFiles(payload));
  handle("idea-exchange:snapshot-freshness", payload => service.snapshotFreshness(payload));
  handle("idea-exchange:snapshot-delete-impact", payload => service.snapshotDeleteImpact(payload));
  handle("idea-exchange:delete-snapshot", payload => service.deleteSnapshot(payload));
  handle("idea-exchange:start-export-draft", payload => service.startExportDraft(payload));
  handle("idea-exchange:prepare-export-preview", payload => service.prepareExportPreview(payload));
  handle("idea-exchange:write-export", payload => service.writeExport(payload));
  handle("idea-exchange:copy-export-file", payload => service.copyExportFile(payload));
  handle("idea-exchange:save-export-copy", payload => service.saveExportCopy(payload));
  handle("idea-exchange:reveal-export-file", payload => service.revealExportFile(payload));
  handle("idea-exchange:select-import-archive", payload => service.selectImportArchive(payload));
  handle("idea-exchange:validate-import", payload => service.validateImport(payload));
  handle("idea-exchange:resolve-content-review", payload => service.resolveContentReview(payload));
  handle("idea-exchange:prepare-draft-recovery", payload => service.prepareDraftRecovery(payload));
  handle("idea-exchange:prepare-draft-recovery-ai", payload => service.prepareDraftRecoveryAI(payload));
  handle("idea-exchange:commit-draft-recovery", payload => service.commitDraftRecovery(payload));
  handle("idea-exchange:commit-draft-recovery-ai", payload => service.commitDraftRecoveryAI(payload));
  handle("idea-exchange:commit-new-workspace", payload => service.commitNewWorkspace(payload));
  handle("idea-exchange:prepare-replacement", payload => service.prepareReplacement(payload));
  handle("idea-exchange:prepare-merge", payload => service.prepareMerge(payload));
  handle("idea-exchange:resolve-conflict", payload => service.resolveConflict(payload));
  handle("idea-exchange:commit-merge", payload => service.commitMerge(payload));
  handle("idea-exchange:retry-failed", payload => service.retryFailed(payload));
  handle("idea-exchange:undo-merge", payload => service.undoMerge(payload));
  handle("idea-exchange:cancel", payload => service.cancel(payload));
}

module.exports = {registerIdeaExchangeIpc};
