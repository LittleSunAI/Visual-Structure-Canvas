"use strict";
const {fingerprint,serialize,hash,clone}=require('./contracts');
const {bodies:reviewBodies,materialReviewMessage}=require('./material-review-language');
const {sourceImageMessage,ownedFileMessage}=require('./preparation-source-language');
const {editorPreparationMessage}=require('./preparation-editor-language');
const nativeReview=key=>reviewBodies[key.slice('review-'.length)];
function preparationModelContext(input){
 const preparation=clone(input.preparation);
 // The native input keeps complete CAS/provenance. The model receives only
 // assigned owned-file identity; cache/source addresses grant it no capability.
 for(const assignment of preparation.importAssignments||[])if(assignment.material?.source?.method!=='link'&&['audio','video'].includes(assignment.material?.file?.type)){
  const material=assignment.material;assignment.material={file:{type:material.file.type},asset:{hash:material.asset.hash,byteLength:material.asset.byteLength}};
 }
 return preparation;
}
function withPreparationContext(capture,input){
 for(const job of input.preparation.jobs.filter(job=>job.scope?.kind==='fragment')){
  const scope=job.scope,material=job.material,source=capture.snapshot.redactedTexts.get(`materials/${job.materialId}.md`),base=material.source.locator.kind==='utf16'?material.source.locator.start:0,start=scope.locator.start-base,end=scope.locator.end-base;
  require('../multi-project/errors').invariant(scope.materialId===job.materialId&&scope.sourceVersion===material.sourceVersion&&typeof source==='string'&&Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>start&&end<=source.length&&source.slice(start,end)===scope.quote,'CONTENT_PREPARATION_FRAGMENT_CHANGED','The fragment address must match the actual selected native source bytes before model dispatch.');
 }
 const content=serialize(preparationModelContext(input)),name='preparation.json',redactedTexts=new Map(capture.snapshot.redactedTexts);redactedTexts.set(name,content);
 const index={...capture.index,sourceFingerprint:fingerprint({source:capture.index.sourceFingerprint,preparationHash:fingerprint(input.preparation)}).slice(7),preparation:{contextPath:`text/${name}`,hash:fingerprint(input.preparation)}};
 return {index,snapshot:{...capture.snapshot,redactedTexts,readInputs:[...capture.snapshot.readInputs,{path:name}]},verify:async()=>{await capture.verify();return index.sourceFingerprint;}};
}
function preparationMessage(saved,prepared,options={}){return (options.stage??materialReviewStageMessage())+preparationRoleMessage(saved,prepared,options);}
function materialReviewStageMessage(){return 'Текущий этап — подготовка и независимая проверка материалов ДО применения. Typography/CSS/font/color/межстрочный интервал и actual-display проверяет отдельный implementation-reviewer ПОСЛЕ native применения. Сохрани эти требования для внедрения и pending actual-display, не подтверждай их выполненными. Их отсутствие в ещё не применённом документе НЕ является revise материального проверяющего и не требует переписывать готовый literal или отправлять редактора в цикл. Pass на этой стадии относится только к назначенным доступным материальным критериям; actualDisplayChecked остаётся false. Если прежнее замечание требовало только post-apply display, редактор сохраняет готовую версию и complete, затем материальный проверяющий независимо проверяет текст/назначение и исправляет свой прежний stage mismatch. Иной недоступный обязательный критерий, относящийся именно к материалу, остаётся revise. ';}
function preparationRoleMessage(saved,prepared,{first,role,correction=null,reviewInstructions=null,editorInstructions,sourceInstructions}={}){
 const assignments=saved.input.preparation.importAssignments||[],hasImages=assignments.some(a=>a.material.source?.method!=='link'&&a.material.file.type==='image'),hasLinks=assignments.some(a=>a.material.source?.method==='link'),hasFiles=assignments.some(a=>a.material.source?.method!=='link'&&['audio','video'].includes(a.material.file.type));
 const sourceImages=sourceImageMessage(saved.input,role,role==='material-reviewer'?prepared.value.reviewJobIds:null,sourceInstructions);
 const ownedMessage=ownedFileMessage(saved.input,role,hasFiles,sourceInstructions);
 if(role==='material-reviewer')return sourceImages+ownedMessage+materialReviewMessage(reviewInstructions||nativeReview,{
  jobIds:prepared.value.reviewJobIds,root:prepared.value.publication.root,hasImages,hasReferences:assignments.length>0,hasLinks
 });
 return editorPreparationMessage({
  first,hasFiles,hasLinks,hasImages,hasReferences:assignments.length>0,selection:first&&prepared.publication.manifest.selection,correction,sourceImages,ownedMessage
 },editorInstructions);
}
function preparationContextMatches(input,prepared){const index=prepared.capture.index,manifest=prepared.publication.manifest,file=manifest.files.find(value=>value.path==='text/preparation.json');return index.preparation?.hash===fingerprint(input.preparation)&&index.preparation.contextPath==='text/preparation.json'&&file?.hash===hash(Buffer.from(serialize(preparationModelContext(input))));}
module.exports={withPreparationContext,preparationMessage,preparationContextMatches,preparationModelContext,materialReviewStageMessage};
