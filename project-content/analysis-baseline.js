"use strict";
const path=require('node:path');
const {invariant}=require('../multi-project/errors');
const {fingerprint,safeId}=require('./contracts');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {createAnalysisSnapshotReader,readPublishedAnalysisManifest}=require('./analysis-snapshot');

// Optional native history, never a renderer path or a semantic coverage claim.
async function captureAnalysisBaseline(records,binding){
  const head=await records.read('catalog','project'),token=head?.discoveryPublication;
  if(!token)return null;
  safeId(token.operationId);
  const op=await records.read('operations',token.operationId);
  if(op?.status!=='completed'||op.type!=='discover'||op.resultRef?.state!=='completed')return null;
  const input=await records.read('inputs',op.id),old=input?.request?.binding;
  invariant(input&&fingerprint(input)===op.inputHash&&token.inputHash===op.inputHash&&input.request.projectId===op.projectId&&input.request.type==='discover'&&old?.sourceRoot===binding.sourceRoot&&old.owned?.root===binding.owned.root,'CONTENT_ANALYSIS_BASELINE_CHANGED','Previous analysis lost its exact project/source/input identity.');
  invariant(old.artifactRoot===physicalPath(path.join(binding.owned.root,'artifacts','operations',op.id))&&/^sha256:[a-f0-9]{64}$/u.test(token.manifestHash),'CONTENT_ANALYSIS_BASELINE_CHANGED','Previous analysis has no canonical immutable manifest identity.');
  return {operationId:op.id,inputHash:op.inputHash,manifestHash:token.manifestHash,resultRef:op.resultRef,sourceRoot:old.sourceRoot,artifactRoot:old.artifactRoot};
}

function baselineClaim(baseline){return {resourceRoot:baseline.artifactRoot,domain:'documents',namespace:'project-content-artifacts',mode:'read',confidence:'exact'};}

async function readAnalysisBaseline({store,projectId,baseline,binding,validate}){
  if(!baseline)return null;
  safeId(baseline.operationId);invariant(baseline.artifactRoot===physicalPath(path.join(binding.owned.root,'artifacts','operations',baseline.operationId)),'CONTENT_ANALYSIS_BASELINE_CHANGED','Previous snapshot path is outside its exact native operation.');validate();
  const op=await store.read(projectId,'operations',baseline.operationId),input=await store.read(projectId,'inputs',baseline.operationId);
  invariant(op?.projectId===projectId&&op.type==='discover'&&op.status==='completed'&&op.inputHash===baseline.inputHash&&input&&fingerprint(input)===baseline.inputHash&&fingerprint(op.resultRef)===fingerprint(baseline.resultRef)&&input.request.binding.sourceRoot===binding.sourceRoot&&baseline.sourceRoot===binding.sourceRoot&&input.request.binding.artifactRoot===baseline.artifactRoot&&input.request.binding.owned.root===binding.owned.root,'CONTENT_ANALYSIS_BASELINE_CHANGED','Frozen analysis baseline changed after command capture.');
  const root=path.join(baseline.artifactRoot,`analysis-${baseline.inputHash.slice(7)}`),manifest=await readPublishedAnalysisManifest(root,validate);
  invariant(fingerprint(manifest)===baseline.manifestHash&&manifest.inputHash===baseline.inputHash&&manifest.scopeKey===fingerprint(binding.sourceRoot)&&!manifest.selection,'CONTENT_ANALYSIS_BASELINE_CHANGED','Previous index is not the exact whole mechanical snapshot.');
  const reader=createAnalysisSnapshotReader({publication:{root,manifest,manifestHash:baseline.manifestHash,inputHash:baseline.inputHash},validate}),inventory=[];
  for(const file of manifest.pages.inventory){let offset=0,text='';do{const page=await reader.handleTool('map_snapshot_read',{path:file,offset});text+=page.text;offset=page.nextOffset;}while(offset!==null);const rows=JSON.parse(text);invariant(Array.isArray(rows),'CONTENT_ANALYSIS_BASELINE_CHANGED','Previous inventory page changed.');inventory.push(...rows);}
  validate();return {schemaVersion:'ContentMechanicalIndex.v1',scopeKey:manifest.scopeKey,inventory};
}
module.exports={captureAnalysisBaseline,baselineClaim,readAnalysisBaseline};
