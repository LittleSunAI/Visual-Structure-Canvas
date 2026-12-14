"use strict";
const {invariant}=require("../multi-project/errors"),{fingerprint,clone,hash}=require("./contracts"),{evaluationRequest}=require("./evaluation-request");
const {resolveDiscoveredText}=require("./discovered-text");

// Frozen catalog records, not live selection or renderer supplied paths.
async function captureCatalogSelection(records,payload){
 const request=evaluationRequest(payload);if(request.scope!=="materials")return null;
 const head=await records.read("catalog","project");invariant(head?.revision===request.catalogRevision,"CONTENT_STALE_CURSOR","Selected evaluation uses a different catalog revision.");
 const wanted=new Set(request.materialIds),found=new Map();let total=0;
 for(const ref of head.pages){
  const page=await records.read("catalog-pages",ref.id);invariant(page&&fingerprint(page)===ref.hash&&page.materials.length===ref.count,"CONTENT_CATALOG_CORRUPT","Evaluation catalog page changed.");total+=page.materials.length;
  for(const material of page.materials)if(wanted.has(material.materialId)){invariant(!found.has(material.materialId),"CONTENT_CATALOG_CORRUPT","Duplicate selected catalog material.");found.set(material.materialId,material);}
 }
 invariant(total===head.total&&found.size===wanted.size,"CONTENT_EVALUATION_MATERIAL_MISSING","A selected material no longer exists in this catalog.");
 const materials=request.materialIds.map(id=>found.get(id));
 return {schemaVersion:"ContentEvaluationSelection.v1",catalogRef:{id:head.id,revision:head.revision,hash:fingerprint(head)},materials:clone(materials)};
}
async function captureEvaluationSelection(records,payload,analysisTypes){
 const selected=await captureCatalogSelection(records,payload);if(!selected)return null;
 const {materials}=selected;
 for(const material of materials)invariant(material.type==="text"&&analysisTypes?.includes("text")&&/^sha256:[a-f0-9]{64}$/u.test(material.sourceVersion||"")&&material.source?.hash===material.sourceVersion&&typeof material.source?.relativePath==="string"&&["file","utf16"].includes(material.source?.locator?.kind),"CONTENT_EVALUATION_MATERIAL_UNSUPPORTED","This selected evaluation supports addressed text findings; missing/binary/foreign records are not silently replaced by project evaluation.");
 return selected;
}
function selectionManifest(selection){
 return {kind:"materials",selectionHash:fingerprint(selection),catalogRef:selection.catalogRef,materials:selection.materials.map(material=>({materialId:material.materialId,title:material.title,sourceVersion:material.sourceVersion,relativePath:material.source.relativePath,locator:material.source.locator,snapshotPath:`text/materials/${material.materialId}.md`}))};
}
async function projectEvaluationSelection({capture,input,sourceRoot,validate,signal=null}){
 const request=evaluationRequest(input.request.payload),selected=input.evaluationSelection;
 invariant(request.scope==="materials"&&selected?.schemaVersion==="ContentEvaluationSelection.v1"&&selected.catalogRef.revision===request.catalogRevision&&fingerprint(selected.materials.map(m=>m.materialId))===fingerprint(request.materialIds),"CONTENT_EVALUATION_SELECTION_CHANGED","Native input lost its frozen catalog selection.");
 const texts=new Map(),readInputs=[],paths=new Set();
 for(const material of selected.materials){
  validate();const fragment=material.source.locator.kind==="utf16";
  invariant(!fragment||material.scope?.kind==="fragment"&&typeof material.scope.quote==="string","CONTENT_EVALUATION_SELECTION_CHANGED","A selected fragment lost its exact quote.");
  const actual=await resolveDiscoveredText({sourceRoot,capture,descriptor:{path:material.source.relativePath,title:material.title,...(fragment?{quote:material.scope.quote}:{})},expectedLocator:material.source.locator,validate,signal});
  invariant(actual.materialId===material.materialId&&actual.sourceVersion===material.sourceVersion&&fingerprint(actual.source)===fingerprint(material.source),"CONTENT_EVALUATION_SOURCE_STALE","Selected text no longer matches its frozen catalog bytes/locator.");
  const name=`materials/${material.materialId}.md`,text=fragment?material.scope.quote:capture.snapshot.redactedTexts.get(material.source.relativePath);texts.set(name,text);readInputs.push({path:name,excerptDigest:hash(Buffer.from(text)).slice(7)});paths.add(material.source.relativePath);
 }
 const selection=selectionManifest(selected),sourceFingerprint=fingerprint({source:capture.index.sourceFingerprint,selection}).slice(7),inventory=capture.index.inventory.filter(file=>paths.has(file.path)).map(file=>({...file,evaluatedTextPaths:selection.materials.filter(m=>m.relativePath===file.path).map(m=>m.snapshotPath)}));
 const index={...capture.index,sourceFingerprint,selection,inventory,resources:[],storageCandidates:[],diagnostics:capture.index.diagnostics.filter(d=>paths.has(d.scope)),denied:[],changes:Object.fromEntries(Object.entries(capture.index.changes).map(([kind,values])=>[kind,values.filter(name=>paths.has(name))])),coverage:{...capture.index.coverage,scope:"materials",selectedMaterialCount:texts.size,mechanicalTextFileCount:inventory.length,redactedTextFileCount:texts.size,resourceCandidateCount:0,verifiedMediaHashCount:0,binaryHashesVerified:false,blockingScopes:capture.index.coverage.blockingScopes.filter(scope=>paths.has(scope.scope)),unselectedContentHidden:true}};
 await capture.verify();validate();
 return {index,snapshot:{...capture.snapshot,inventory,readInputs,redactedTexts:texts},verify:async()=>{await capture.verify();validate();return sourceFingerprint;}};
}
module.exports={captureCatalogSelection,captureEvaluationSelection,selectionManifest,projectEvaluationSelection};
