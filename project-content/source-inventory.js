"use strict";
const fs=require("node:fs/promises"),path=require("node:path");
const {InputSnapshotService}=require("../implementation-map/input-snapshot");
const {actualSourcePath}=require("../implementation-map/source-policy");
const {physicalPath}=require("../multi-project/model-source-permissions");
const {invariant}=require("../multi-project/errors");
const {fingerprint}=require("./contracts");
const TYPES=new Set(["text","image","video","audio"]);
const {MEDIA,fingerprintMedia}=require("./media-fingerprint");
const knownHash=value=>typeof value==="string"&&/^[a-f0-9]{64}$/u.test(value);

function selectedTypes(value) {
  invariant(Array.isArray(value)&&value.length&&value.every(type=>TYPES.has(type)),"CONTENT_ANALYSIS_TYPES_REQUIRED","Select the content types for this analysis.");
  return [...new Set(value)].sort();
}
function sourceChanges(current,previous,scopeKey) {
  if(!previous)return {added:current.map(file=>file.path),modified:[],deleted:[],unchanged:[]};
  invariant(previous.schemaVersion==="ContentMechanicalIndex.v1"&&previous.scopeKey===scopeKey&&Array.isArray(previous.inventory),"CONTENT_ANALYSIS_INDEX_CHANGED","Previous mechanical index belongs to another source.");
  const old=new Map();
  for(const file of previous.inventory){actualSourcePath(file.path);invariant(!old.has(file.path)&&knownHash(file.sha256),"CONTENT_ANALYSIS_INDEX_CHANGED","Previous mechanical file identity is invalid.");old.set(file.path,file.sha256);}
  const changes={added:[],modified:[],deleted:[],unchanged:[]};
  for(const file of current){changes[!old.has(file.path)?"added":old.get(file.path)===file.sha256?"unchanged":"modified"].push(file.path);old.delete(file.path);}
  changes.deleted=[...old.keys()].sort();return changes;
}

// Backend-only mechanical input, reusing the native code-map scanner, pinned
// reads and secret redaction. It neither invokes a model nor publishes material
// records. A source file is a search candidate, not a semantic material.
class ContentSourceInventory {
  constructor({codeMapService,ownedRoots=[]}) {
    invariant(Array.isArray(ownedRoots)&&ownedRoots.every(root=>path.isAbsolute(root)),"CONTENT_ANALYSIS_ROOT_INVALID","Only backend-owned absolute exclusions are accepted.");
    this.snapshots=new InputSnapshotService({codeMapService,ownedRoots,sourceProfile:"authored"});
  }
  async capture({sourceRoot,analysisTypes,sessionKey,previous=null,signal=null,validate}) {
    const types=selectedTypes(analysisTypes);
    invariant(path.isAbsolute(sourceRoot||"")&&typeof validate==="function","CONTENT_ANALYSIS_ROOT_INVALID","Mechanical scanning needs its native source root and synchronous resource guard.");
    const expected=physicalPath(sourceRoot),scopeKey=fingerprint(expected);
    const guard=()=>{
      invariant(!signal?.aborted,"OPERATION_STOPPED","Mechanical analysis was stopped.");
      const result=validate();
      if(result&&typeof result.then==="function"){
        // Refuse the asynchronous guard before any source read, while also
        // observing its rejection so it cannot become an unhandled failure.
        Promise.resolve(result).catch(()=>{});
        invariant(false,"CONTENT_ANALYSIS_GUARD_ASYNC","The native scanner guard must be synchronous.");
      }
    };
    const rootCheck=async()=>{guard();const stat=await fs.lstat(sourceRoot),actual=await fs.realpath(sourceRoot);invariant(stat.isDirectory()&&!stat.isSymbolicLink()&&physicalPath(actual)===expected,"CONTENT_ANALYSIS_ROOT_CHANGED","Mechanical source root was replaced or redirected.");guard();return actual;};
    const root=await rootCheck(),options={projectRoot:root,sessionKey,resourceGuard:guard,includeResources:true};
    const snapshot=await this.snapshots.capture(options);
    try {
      await rootCheck();
      const inputs=new Map(snapshot.readInputs.map(file=>[file.path,file]));
      const inventory=snapshot.inventory.map(file=>({...file,redactedSha256:inputs.get(file.path)?.excerptDigest||null,redactionCount:inputs.get(file.path)?.redactionCount||0,textAvailable:snapshot.redactedTexts.has(file.path)}));
      const resourcePaths=new Set(snapshot.resources.map(file=>file.path));
      const resourceSources=[...snapshot.resources,...inventory.filter(file=>path.posix.extname(file.path).toLowerCase()===".svg"&&!resourcePaths.has(file.path))];
      const resources=resourceSources.map(file=>({...file,contentType:Object.keys(MEDIA).find(type=>MEDIA[type].has(path.posix.extname(file.path).slice(1).toLowerCase()))||null})).filter(file=>types.includes(file.contentType));
      for(const resource of resources)Object.assign(resource,await fingerprintMedia({sourceRoot:root,relativePath:resource.path,contentType:resource.contentType,validate:guard,signal}));
      const verifiedMediaHashCount=resources.filter(file=>file.hashAvailable===true).length;
      const sourceFingerprint=resources.length?fingerprint({native:snapshot.fingerprint,media:resources}).slice(7):snapshot.fingerprint;
      const storageCandidates=snapshot.resources.filter(file=>[".db",".sqlite",".sqlite3"].includes(path.posix.extname(file.path).toLowerCase())).map(file=>({path:file.path,formatHint:path.posix.extname(file.path).slice(1),contentRead:false}));
      const index={schemaVersion:"ContentMechanicalIndex.v1",scopeKey,analysisTypes:types,sourceFingerprint,inventory,resources,storageCandidates,changes:sourceChanges(inventory,previous,scopeKey),diagnostics:snapshot.diagnostics,denied:snapshot.denied,
        coverage:{mechanicalTextFileCount:inventory.length,redactedTextFileCount:snapshot.redactedTexts.size,resourceCandidateCount:resources.length,verifiedMediaHashCount,semanticComplete:false,liveSourceRevalidated:false,fullProjectInventory:false,binaryHashesVerified:resources.length>0&&verifiedMediaHashCount===resources.length,binaryReviewCompleted:false,unrecognizedFormatsMayBeOmitted:true,materialRecordsPublished:false,blockingScopes:[...snapshot.diagnostics.filter(value=>value.severity==="blocking").map(value=>({code:value.code,scope:value.scope})),...resources.filter(file=>!file.hashAvailable).map(file=>({code:file.reasonCode,scope:file.path})),...storageCandidates.map(file=>({code:"CONTENT_DATABASE_CONTENT_UNAVAILABLE",scope:file.path}))]}};
      return {index,snapshot,verify:async()=>{await rootCheck();await this.snapshots.verify(snapshot,options);for(const resource of resources){const actual=await fingerprintMedia({sourceRoot:root,relativePath:resource.path,contentType:resource.contentType,validate:guard,signal});invariant(fingerprint(actual)===fingerprint(Object.fromEntries(Object.entries(resource).filter(([key])=>["byteLength","sha256","hashAvailable","reasonCode"].includes(key)))),"SNAPSHOT_STALE","Selected media bytes changed after mechanical capture.");}await rootCheck();return sourceFingerprint;}};
    }catch(error){snapshot.redactedTexts.clear();throw error;}
  }
}
module.exports={ContentSourceInventory,selectedTypes,sourceChanges};
