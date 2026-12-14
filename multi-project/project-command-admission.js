"use strict";
const fs=require("node:fs/promises");

// These are actual provider entry points. Native background commands acquire
// their own turn slots after saving the existing native job/ACK.
const MODEL_CHANNELS=new Set(["codex:send-chat-message","codex:send-managed-message","idea-architect:send","idea-architect:check-stage","idea-architect:create-technical","idea-architect:continue-phase-operation","idea-architect:launch-foundation","idea-architect:restart-phase-operation"]);
const SOURCE_WRITES=new Set(["code-map:create-project-item","code-map:move-project-item","code-map:move-project-file","code-map:save-text-file","code-map:save-source-file","code-map:request-trash-project-item","code-map:run-export"]);
const SOURCE_READS=new Set(["code-map:scan","code-map:rescan-source-file","documents:collect","idea-exchange:create-snapshot","idea-exchange:prepare-snapshot","idea-exchange:add-snapshot-files"]);
// Snapshot staging/receipts are independent of import transactions. Shared
// exchange indexes are already protected by their native atomic store locks.
// Keep source reads and a real metadata lease; do not bypass admission.
const SNAPSHOT_CHANNELS=new Set(["create-snapshot","prepare-snapshot","commit-snapshot","exclude-snapshot-file","restore-snapshot-file","add-snapshot-files","delete-snapshot"].map(name=>"idea-exchange:"+name));
const TRANSFER_CHANNELS=new Set(["start-export-draft","prepare-export-preview","write-export","copy-export-file","save-export-copy","reveal-export-file","select-import-archive","validate-import","resolve-content-review","prepare-draft-recovery","prepare-draft-recovery-ai","commit-draft-recovery","commit-draft-recovery-ai","commit-new-workspace","prepare-replacement","prepare-merge","resolve-conflict","commit-merge","retry-failed","undo-merge"].map(name=>"idea-exchange:"+name));
const CHECK_WRITES=new Set(["apply-quick-mutations","rollback-quick-pass"]);
const ROOT_STORES=["project:save","project:create","capsule-documents:","capsules:","canvas-trash:","documents:","materials:","recovery:"];
const PROJECT_CENTER_DOCUMENTS=new Set(["project-center:save-settings","project-center:patch-settings","project-center:save-prompt","project-center:save-prompt-bundle","project-center:save-document","project-center:create-task-draft","project-center:add-chat-transfer"]);

async function projectCommandAdmission({channel,runtime,envelope,ordinaryAccessMode="none",advisorMaterialRoot=null}){
 const sourceRoot=await fs.realpath(runtime.sourceRoot),storeRoot=await fs.realpath(runtime.canvasStoreRoot);
 const claim=(resourceRoot,domain,mode="write",namespace="project-baseline")=>({resourceRoot,domain,mode,namespace,confidence:"exact"});
 const source=mode=>claim(sourceRoot,"source",mode),metadata=(domain,namespace)=>claim(storeRoot,domain,"write",namespace);
 const args=envelope?.payload?.args||[],input=args.find(item=>item&&typeof item==="object"&&!Array.isArray(item))||{};
 let claims=[];
 if(channel==="codex:send-chat-message")claims=ordinaryAccessMode==="none"?[]:ordinaryAccessMode==="fullAccess"?[{domain:"source",mode:"write",namespace:"system-wide",confidence:"exact"}]:[source(ordinaryAccessMode==="workspaceWrite"?"write":"read")];
 else if(channel==="codex:restore-chat")claims=[metadata("documents","ordinary-chat-state"),metadata("documents","ordinary-chat-materials")];
 else if(channel.startsWith("idea-architect:"))claims=[metadata("documents","idea-architect-documents")];
 else if(channel==="project-center:send-message")claims=[metadata("documents","project-conversation-documents")];
 else if(["codex:create-transfer-bundle","codex:create-outgoing-workspace","codex:clear-chat-library","codex:set-library-retention"].includes(channel))claims=[metadata("documents","ordinary-chat-materials")];
 else if(channel==='codex:add-advisor-transfer'){
  require('./errors').invariant(typeof advisorMaterialRoot==='string'&&require('node:path').isAbsolute(advisorMaterialRoot),'ADVISOR_TRANSFER_UNAVAILABLE','Native Assistant material owner is unavailable.');
  // One existing broker lease covers source binding and receiver file/index
  // commit. The Assistant text queue acquires its model slot independently.
  const receiverRoot=await fs.realpath(advisorMaterialRoot);claims=[metadata('documents','ordinary-chat-materials'),claim(receiverRoot,'documents','write','advisor-materials')];
 }
 else if(channel==="project-center:add-chat-transfer")claims=[metadata("documents","project-conversation-documents"),metadata("documents","ordinary-chat-materials")];
 else if(PROJECT_CENTER_DOCUMENTS.has(channel))claims=[metadata("documents","project-conversation-documents")];
 else if(channel==="project-center:command")claims=[]; // native saved acceptance/control
 else if(channel==="code-map:description-job-start")claims=[]; // native per-turn admission
 else if(channel==="project-checks:command"){
  const writing=CHECK_WRITES.has(input.type)||["restore-baseline","cancel-session"].includes(input.type)&&input.confirmed===true;
  const reading=["restore-baseline","cancel-session"].includes(input.type);
  claims=writing?[source("write")]:reading?[source("read")]:[];
 }else if(channel==="project-logging:start"||channel==="project-logging:advisor-message")claims=[]; // native lifecycle
 else if(SOURCE_WRITES.has(channel))claims=[source("write")];
 else if(SOURCE_READS.has(channel))claims=[source("read"),metadata("documents",SNAPSHOT_CHANNELS.has(channel)?"idea-exchange-snapshots":"canvas-metadata")];
 else if(ROOT_STORES.some(prefix=>channel===prefix||prefix.endsWith(":")&&channel.startsWith(prefix)))claims=[metadata("documents","canvas-metadata")];
 else if(channel.startsWith("code-map:"))claims=[metadata("documents","code-map-documents")];
 else if(channel.startsWith("idea-exchange:"))claims=[metadata("documents",SNAPSHOT_CHANNELS.has(channel)?"idea-exchange-snapshots":TRANSFER_CHANNELS.has(channel)?"idea-exchange-transfers":"idea-exchange")];
 else if(channel.startsWith("project-logging:"))claims=[metadata("logging","project-baseline")];
 else if(channel.startsWith("experimental-testing:"))claims=[metadata("testing","project-baseline")];
 else if(channel.startsWith("project-autotests:"))claims=[metadata("autotests","project-baseline")];
 else if(channel.startsWith("project-cleanup:"))claims=[metadata("cleanup","project-baseline")];
 else if(channel.startsWith("project-checks:"))claims=[metadata("checks","project-baseline")];
 else if(channel.startsWith("ui-design:"))claims=[metadata("ui-design","project-baseline")];
 else if(channel==="implementation-map:v1:set-view-preferences")claims=[metadata("documents","canvas-metadata")]; // UI state, same native metadata resource as Canvas save
 else if(channel.startsWith("implementation-map:")||channel.startsWith("implementation-projection:"))claims=[metadata("canvas","project-baseline")];
 else claims=[source("write")]; // unclassified mutation stays conservative
 return {claims,requiresModel:MODEL_CHANNELS.has(channel)};
}
module.exports={projectCommandAdmission,MODEL_CHANNELS,SOURCE_WRITES,SOURCE_READS};
