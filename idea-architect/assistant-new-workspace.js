'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {invariant}=require('../multi-project/errors');
const {hash,snapshot}=require('./assistant-work');
const nativeCreation=require('./workspace-creation');

async function canvas(adapter,context){
 const service=adapter.service,store=service.store(context.sourceRoot),storage=service.workflowStore.storage;
 if(storage?.repositoryFor){
  const repository=storage.repositoryFor(context.sourceRoot);
  invariant(physicalPath(repository.storeRoot)===physicalPath(context.canvasStoreRoot),'TARGET_MISMATCH','Canvas source belongs to a different project store.');
  // Native projection reads canonical capsule bodies, never connects/creates a store.
  return repository.legacyProjection();
 }
 const file=service.workflowStore.paths(context.sourceRoot).projectJson;invariant(typeof file==='string','ADVISOR_IDEA_SOURCE_UNAVAILABLE','Canvas source is not available.');
 await nativeCreation.ordinary(store.paths.projectStore,file);
 return new AtomicJsonStore({filePath:file}).readBounded(null,{maxBytes:16*1024*1024});
}
function subject(state,id){
 invariant(state&&Array.isArray(state.nodes),'ADVISOR_IDEA_SOURCE_UNAVAILABLE','Native canvas source is unavailable.');
 const matches=state.nodes.filter(node=>String(node.id)===id);invariant(matches.length===1,'ADVISOR_IDEA_SUBJECT_UNAVAILABLE','Выбранная капсула не найдена либо её адрес неоднозначен.');
 const node=matches[0];return {revision:state.version||null,capsuleIds:[node.id],subject:{id:String(node.id),title:node.title||node.name||node.id,description:node.description||''},capsules:[node]};
}
async function subjects(adapter,context){
 try{
  const state=await canvas(adapter,context);invariant(Array.isArray(state?.nodes),'ADVISOR_IDEA_SOURCE_UNAVAILABLE','Canvas capsule list unavailable.');
  return {subjects:state.nodes.slice(0,1000).map(node=>({subjectId:String(node.id),title:String(node.title||node.name||node.id).slice(0,180)})),subjectsCoverage:{complete:state.nodes.length<=1000,total:state.nodes.length}};
 }catch(error){return {subjects:[],subjectsCoverage:{complete:false,issues:[{code:error.code||'ADVISOR_IDEA_SOURCE_UNAVAILABLE'}]}};}
}
async function prepare(adapter,{projectId,goal,settingsOverride}){
 invariant(Object.keys(settingsOverride).every(key=>['action','subjectId','title'].includes(key)),'ADVISOR_IDEA_SETTINGS_INVALID','Для новой проработки выберите капсулу; существующий workspaceId сюда не передаётся.');
 if(!settingsOverride.subjectId)return {state:'needs-input',missing:['subjectId'],message:'Какую капсулу проработать? Выберите её по названию из subjects; технический адрес берёт Ассистент.'};
 invariant(typeof settingsOverride.subjectId==='string'&&(!Object.hasOwn(settingsOverride,'title')||typeof settingsOverride.title==='string'&&settingsOverride.title.trim().length>0&&settingsOverride.title.length<=180)&&typeof goal==='string'&&goal.trim()&&Buffer.byteLength(goal)<=32*1024,'ADVISOR_IDEA_SETTINGS_INVALID','Нужны выбранная капсула и содержательное поручение до32КиБ.');
 const context=await adapter.resolveProject(projectId),selectedProfile=adapter.profile(),source=subject(await canvas(adapter,context),settingsOverride.subjectId);
 invariant(same(source,subject(await canvas(adapter,context),settingsOverride.subjectId)),'CENTER_READ_CHANGED','Капсула изменилась во время подготовки.');
 const instructionSet=adapter.service.captureStageInstructions?.()??null;
 return {settingsSnapshot:{entry:'new-discussion',subjectId:settingsOverride.subjectId,title:settingsOverride.title||String(source.subject.title).slice(0,180),sourceSnapshot:source,documentRoot:adapter.service.store(context.sourceRoot).paths.root,selectedProfile,...(instructionSet?{stageInstructionSet:instructionSet}:{}),promptHash:hash(await adapter.service.promptLibrary.foundationStart({autonomyMode:'COLLABORATIVE',context:'',instructionSet}))}};
}
async function resolve(adapter,draft,{create=false,assertCurrent=()=>{}}={}){
 if(draft.settingsSnapshot.entry!=='new-discussion')return draft;
 const context=await adapter.resolveProject(draft.projectId),store=adapter.service.store(context.sourceRoot),settings=draft.settingsSnapshot;
 const creation={commandId:draft.id,fingerprint:draft.fingerprint},workspaceId=nativeCreation.identity(draft.projectId,draft.id);
 invariant(store.projectId===draft.projectId&&physicalPath(settings.documentRoot)===physicalPath(store.paths.root),'TARGET_MISMATCH','Создание относится к другому проекту.');
 const input={subjectType:'CAPSULE',subjectId:settings.subjectId,subjectTitle:settings.sourceSnapshot.subject.title,title:settings.title,flowVersion:2,sourceSnapshot:settings.sourceSnapshot,foundationIntentText:draft.goal,...(settings.stageInstructionSet?{stageInstructionSet:settings.stageInstructionSet}:{})};
 const saved=await nativeCreation.read(store,creation);
 if(saved.record)invariant(saved.record.inputHash===hash(input),'IDEA_CREATION_CONFLICT','Принятое создание содержит другое основание.');
 if(!saved.record&&!create)return null;
 if(!saved.record||saved.record.state!=='completed'){
  if(!create)return null;
  invariant(same(settings.sourceSnapshot,subject(await canvas(adapter,context),settings.subjectId)),'STALE_REVISION','Исходная капсула изменилась до создания проработки.');
  await adapter.withPreparation(context,draft,guard=>adapter.runInProject(context,()=>store.createWorkspace(input,{creation,assertCurrent:guard})),assertCurrent);
 }
 const owner=await store.readWorkspaceMetadataReadonly(workspaceId);assertCurrent();
 invariant(owner&&same(owner.metadata.assistant_creation,creation),'IDEA_CREATION_CONFLICT','Привязка созданной проработки изменилась.');
 const operation=await store.readOperationReadonly(workspaceId,adapter.identity(draft).operationId),bound=operation?.assistant_settings;
 if(bound){invariant(operation.assistant_creation?.commandId===draft.id&&operation.assistant_creation.fingerprint===draft.fingerprint&&bound.workspaceId===workspaceId,'IDEA_CREATION_CONFLICT','Операция создания имеет другое поручение.');return {...draft,settingsSnapshot:bound};}
 invariant(same(settings.sourceSnapshot,subject(await canvas(adapter,context),settings.subjectId)),'STALE_REVISION','Капсула изменилась до запуска основания; новая версия не подставлена.');
 const initial=await snapshot(adapter.service,store,workspaceId,settings.selectedProfile);
 invariant(initial.stage==='FOUNDATION'&&initial.promptHash===settings.promptHash,'STALE_REVISION','Инструкция основания изменилась после подготовки.');
 return {...draft,settingsSnapshot:initial};
}
module.exports={subjects,prepare,resolve};
