"use strict";
const {invariant}=require('../multi-project/errors'),{clone,fingerprint}=require('./contracts'),{actualSourcePath}=require('../implementation-map/source-policy'),{captureCatalogSelection,selectionManifest,projectEvaluationSelection}=require('./evaluation-selection'),{resolveDiscoveredMedia}=require('./discovered-media');

// A frozen addressing component for preparation only. Text evaluation remains
// text-only. This does not enable a writer, publish preparation or accept media.
async function capturePreparationSelection(records,materialIds){
 const head=await records.read('catalog','project'),selected=await captureCatalogSelection(records,{kind:'quality',scope:'materials',catalogRevision:head?.revision,materialIds});
 invariant(selected,'CONTENT_PREPARATION_SELECTION_INVALID','Preparation needs exact selected catalog records.');
 for(const material of selected.materials){
  invariant(['text','image','audio','video'].includes(material.type)&&/^sha256:[a-f0-9]{64}$/u.test(material.sourceVersion||'')&&material.source?.hash===material.sourceVersion&&typeof material.source?.relativePath==='string'&&(material.type==='text'?['file','utf16'].includes(material.source?.locator?.kind):material.source?.locator?.kind==='file'&&Object.keys(material.source.locator).length===1),'CONTENT_PREPARATION_SELECTION_UNSUPPORTED','Preparation supports exact text addresses or whole media sources with a connected assigned replacement handler.');
  actualSourcePath(material.source.relativePath);
 }
 return selected;
}
function preparationSelectionTypes(selection){return [...new Set(selection.materials.map(material=>material.type))].sort();}
function preparationSelectionManifest(selection){
 if(selection.materials.every(material=>material.type==='text'))return selectionManifest(selection);
 return {kind:'materials',selectionHash:fingerprint(selection),catalogRef:clone(selection.catalogRef),materials:selection.materials.map(material=>({materialId:material.materialId,title:material.title,sourceVersion:material.sourceVersion,relativePath:material.source.relativePath,locator:clone(material.source.locator),type:material.type,...(material.type==='text'?{snapshotPath:`text/materials/${material.materialId}.md`}:{resourcePath:material.source.relativePath})}))};
}
async function projectPreparationSelection({capture,input,sourceRoot,validate,signal=null}){
 const selected=input.preparation?.selection;
 invariant(selected?.schemaVersion==='ContentEvaluationSelection.v1'&&Array.isArray(selected.materials)&&selected.materials.length&&selected.materials.every(material=>['text','image','audio','video'].includes(material.type)),'CONTENT_PREPARATION_SELECTION_INVALID','Native preparation lost its frozen selected sources.');
 const texts=selected.materials.filter(material=>material.type==='text'),images=selected.materials.filter(material=>material.type!=='text'),projectText=async materials=>projectEvaluationSelection({capture,input:{evaluationSelection:{...selected,materials},request:{payload:{kind:'quality',scope:'materials',materialIds:materials.map(m=>m.materialId),catalogRevision:selected.catalogRef.revision}}},sourceRoot,validate,signal});
 if(!images.length)return projectText(texts);
 const resources=[];for(const material of images){
  const actual=await resolveDiscoveredMedia({sourceRoot,capture,descriptor:{path:material.source.relativePath,type:material.type,title:material.title},validate,signal});
  invariant(actual.materialId===material.materialId&&actual.sourceVersion===material.sourceVersion&&fingerprint(actual.source)===fingerprint(material.source),'CONTENT_PREPARATION_SOURCE_STALE','Media destination no longer has its captured native address and bytes.');
  resources.push(clone(capture.index.resources.find(file=>file.path===material.source.relativePath&&file.contentType===material.type)));
 }
 const textCapture=texts.length?await projectText(texts):null,paths=new Set(selected.materials.map(m=>m.source.relativePath)),selection=preparationSelectionManifest(selected),sourceFingerprint=fingerprint({source:capture.index.sourceFingerprint,selection}).slice(7),index={...capture.index,analysisTypes:preparationSelectionTypes(selected),sourceFingerprint,selection,inventory:textCapture?.index.inventory||[],resources,storageCandidates:[],diagnostics:capture.index.diagnostics.filter(d=>paths.has(d.scope)),denied:[],changes:Object.fromEntries(Object.entries(capture.index.changes).map(([kind,names])=>[kind,names.filter(name=>paths.has(name))])),coverage:{...capture.index.coverage,scope:'materials',selectedMaterialCount:selected.materials.length,mechanicalTextFileCount:textCapture?.index.inventory.length||0,redactedTextFileCount:texts.length,resourceCandidateCount:resources.length,verifiedMediaHashCount:resources.length,binaryHashesVerified:true,binaryReviewCompleted:false,blockingScopes:capture.index.coverage.blockingScopes.filter(scope=>paths.has(scope.scope)),unselectedContentHidden:true}};
 await capture.verify();validate();
 return {index,snapshot:{...capture.snapshot,inventory:index.inventory,resources,redactedTexts:textCapture?.snapshot.redactedTexts||new Map(),readInputs:textCapture?.snapshot.readInputs||[]},verify:async()=>{await capture.verify();validate();return sourceFingerprint;}};
}
module.exports={capturePreparationSelection,preparationSelectionTypes,preparationSelectionManifest,projectPreparationSelection};
