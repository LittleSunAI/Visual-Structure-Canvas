"use strict";

const AUTOSAVE_DELAY_MS = 5 * 60 * 1000;
const SOURCE_DRAFT_DELAY_MS = 15 * 1000;

function shouldScheduleAutosave(snapshot, lastAutosaveHash) {
  return Boolean(snapshot) && snapshot !== lastAutosaveHash;
}

// Match the renderer's author-content comparison: revision metadata, view
// position and reconstructed attachment paths are not unsaved capsule edits.
function canonicalProjectJson(value) {
  try {
    const snapshot=typeof value==='string'?JSON.parse(value):JSON.parse(JSON.stringify(value));
    delete snapshot.exportedAt;
    delete snapshot.canvasRevision;
    if(snapshot.canvas){delete snapshot.canvas.zoom;delete snapshot.canvas.panX;delete snapshot.canvas.panY;}
    for(const node of snapshot.nodes||[])for(const asset of node.attachments||[]){delete asset.sourcePath;delete asset.source;delete asset.originalSource;}
    const ordered=item=>Array.isArray(item)?item.map(ordered):item&&typeof item==='object'?Object.fromEntries(Object.keys(item).sort().map(key=>[key,ordered(item[key])])):item;
    return JSON.stringify(ordered(snapshot));
  }catch(_){return '';}
}

const api = {AUTOSAVE_DELAY_MS,SOURCE_DRAFT_DELAY_MS,shouldScheduleAutosave,canonicalProjectJson};
if (typeof module !== "undefined") module.exports = api;
if (typeof window !== "undefined") window.ProjectSaveStatus = api;
