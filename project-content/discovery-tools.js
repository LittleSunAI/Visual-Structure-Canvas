"use strict";
const path=require("node:path"),{invariant}=require("../multi-project/errors"),{physicalPath}=require("../multi-project/model-source-permissions"),{fingerprint}=require("./contracts");
const {createAnalysisSnapshotReader}=require("./analysis-snapshot"),{ContentDiscoveredTextRegistry}=require("./discovered-text-registry");
const CONTENT_DISCOVERY_TOOLS=Object.freeze([{type:"function",name:"content_register_text",description:"Register a discovered text from the current redacted analysis snapshot. Supply its ORIGINAL source-relative path (without text/), optional exact quote and occurrence, and a title. Canvas computes identity, source version and offsets. This saves a provisional finding; it does not edit the project, publish or accept materials.",inputSchema:{type:"object",properties:{path:{type:"string"},quote:{type:"string"},occurrence:{type:"integer",minimum:0},title:{type:"string"}},required:["path"],additionalProperties:false}}]);
const fields=new Set(["path","quote","occurrence","title"]);
const CONTENT_MEDIA_DISCOVERY_TOOLS=Object.freeze([{type:'function',name:'content_register_media',description:'Register a selected media source from index/resources by its ORIGINAL source-relative path and exact selected type. Canvas verifies the actual captured bytes and computes identity. This is a provisional catalog address, not decoded pixels, audio/video quality, an owned copy, acceptance or application.',inputSchema:{type:'object',properties:{path:{type:'string'},type:{type:'string',enum:['image','audio','video']},title:{type:'string',maxLength:300}},required:['path','type'],additionalProperties:false}}]);
function toolsForDiscovery(context){return context.mediaDiscovery===true?[...CONTENT_DISCOVERY_TOOLS,...CONTENT_MEDIA_DISCOVERY_TOOLS]:CONTENT_DISCOVERY_TOOLS;}
function validateDiscoveryPublication(saved,prepared){
  const {operation,binding,input}=saved,index=prepared?.capture?.index,publication=prepared?.publication,manifest=publication?.manifest;
  invariant(fingerprint(manifest?.selection||null)===fingerprint(input?.evaluationSelection?require("./evaluation-selection").selectionManifest(input.evaluationSelection):null),"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Host tools cannot broaden the captured material evaluation.");
  invariant(["discover","evaluate"].includes(operation.type)&&operation.status==="running"&&typeof prepared?.capture?.verify==="function"&&index?.schemaVersion==="ContentMechanicalIndex.v1"&&manifest?.schemaVersion==="ContentAnalysisSnapshot.v1"&&path.isAbsolute(publication.root||"")&&publication.inputHash===operation.inputHash&&manifest.inputHash===operation.inputHash&&publication.manifestHash===fingerprint(manifest)&&index.scopeKey===fingerprint(binding.sourceRoot)&&manifest.scopeKey===index.scopeKey&&manifest.sourceFingerprint===index.sourceFingerprint&&manifest.indexHash===fingerprint(index)&&fingerprint(manifest.analysisTypes)===fingerprint(index.analysisTypes)&&Array.isArray(input?.taskSnapshot?.settings?.analysisTypes)&&fingerprint([...new Set(input.taskSnapshot.settings.analysisTypes)].sort())===fingerprint([...index.analysisTypes].sort())&&physicalPath(path.dirname(publication.root))===binding.artifactRoot&&path.basename(publication.root)===`analysis-${operation.inputHash.slice(7)}`,"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Discovery needs this operation's immutable native publication and captured content selection.");
}

// Trusted native turn factory only. The existing chat workspace stays pinned;
// host reads target the current immutable snapshot under its separately admitted
// artifact scope. A model gets two readonly tools and one addressed provisional
// finding tool, not a live filesystem root or an alternate executor.
async function createContentDiscoveryTools({adapter,ref,prepared,permit,workspaceRoot,validate,validateCall,signal=null}){
  invariant(adapter&&ref&&prepared?.publication&&prepared?.capture&&path.isAbsolute(workspaceRoot||"")&&typeof validate==="function"&&typeof validateCall==="function","CONTENT_DISCOVERY_BOUNDARY_REQUIRED","Discovery tools need the native channel workspace and current exact-call guard.");
  await validate();const saved=await adapter.read(ref),{operation,binding}=saved;
  validateDiscoveryPublication(saved,prepared);
  invariant(operation.turn?.role==="analyst","CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Native tools need the addressed analyst invocation.");
  const scopes=[...binding.claims];
  if(physicalPath(workspaceRoot)!==binding.artifactRoot)scopes.push({resourceRoot:physicalPath(workspaceRoot),domain:"documents",namespace:"project-content-artifacts",mode:"read",confidence:"exact"});
  const lease=permit.validate(scopes,{requiresModel:false});invariant(lease?.projectId===ref.projectId&&lease.ownerType===ref.ownerType&&lease.ownerId===ref.ownerId,"TARGET_MISMATCH","Current snapshot and native workspace need the same full-cycle owner.");await validate();
  const reader=createAnalysisSnapshotReader({publication:prepared.publication,validate,validateCall,signal});
  if(operation.type==="evaluate")return {snapshotReader:{...reader,root:path.resolve(workspaceRoot),publishedRoot:reader.root,get sourceReadCount(){return reader.sourceReadCount;},get activeReadCount(){return reader.activeReadCount;},waitForIdle:()=>reader.waitForIdle()},waitForIdle:()=>reader.waitForIdle()};
  const registry=new ContentDiscoveredTextRegistry({adapter,ref,prepared,permit,validateCall,signal});
  const mediaRegistry=prepared.capture.index.analysisTypes.some(type=>['image','audio','video'].includes(type))?new (require('./discovered-media-registry').ContentDiscoveredMediaRegistry)({adapter,ref,prepared,permit,validateCall,signal}):null;
  const waitForIdle=async()=>{await Promise.all([reader.waitForIdle(),registry.waitForIdle(),mediaRegistry?.waitForIdle()]);};
  const root=path.resolve(workspaceRoot);
  return {reader,registry,mediaRegistry,snapshotReader:{...reader,root,publishedRoot:reader.root,get sourceReadCount(){return reader.sourceReadCount;},get activeReadCount(){return reader.activeReadCount+registry.activeCallCount+(mediaRegistry?.activeCallCount||0);},waitForIdle},
    projectContent:{schemaVersion:"ContentDiscoveryTools.v1",mediaDiscovery:Boolean(mediaRegistry),root,taskId:ref.nativeRef.taskId,validateCall,async handleTool(name,args,params){
      if(name==='content_register_media'){
        invariant(mediaRegistry&&params?.tool===name&&args&&typeof args==='object'&&!Array.isArray(args)&&Object.keys(args).every(key=>['path','type','title'].includes(key))&&typeof args.path==='string'&&['image','audio','video'].includes(args.type)&&(args.title===undefined||typeof args.title==='string'),'CONTENT_DISCOVERY_TOOL_INVALID','Media registration requires the selected native media tool and bounded descriptive arguments.');
        await validateCall(params);return mediaRegistry.register(args,params);
      }
      invariant(name==="content_register_text"&&params?.tool===name,"CONTENT_DISCOVERY_TOOL_INVALID","Unsupported Content discovery tool.");
      invariant(args&&typeof args==="object"&&!Array.isArray(args)&&Object.keys(args).every(key=>fields.has(key))&&typeof args.path==="string"&&(args.quote===undefined||typeof args.quote==="string")&&(args.title===undefined||typeof args.title==="string")&&(args.occurrence===undefined||Number.isSafeInteger(args.occurrence)&&args.occurrence>=0),"CONTENT_DISCOVERY_TOOL_INVALID","Only a source path, quote, occurrence and title can be supplied by the model.");
      await validateCall(params);return registry.register(args,params);
    },waitForIdle},waitForIdle};
}
module.exports={CONTENT_DISCOVERY_TOOLS,CONTENT_MEDIA_DISCOVERY_TOOLS,toolsForDiscovery,createContentDiscoveryTools,validateDiscoveryPublication};
