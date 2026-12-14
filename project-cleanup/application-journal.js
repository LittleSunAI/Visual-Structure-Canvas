"use strict";
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {guardedFileOperation,reservedPaths,nativeProcessRunning}=require('./guarded-file-operation');
const {relativePolicyPath}=require('./path-policy');
const hashPattern=/^sha256:[a-f0-9]{64}$/u;
const problem=(message,code='CLEANUP_RECOVERY_REQUIRED')=>Object.assign(new Error(message),{code,recoveryRequired:true});
const applicationSummary=journal=>({schemaVersion:2,applicationId:journal.applicationId,journalFile:journal.journalFile,status:journal.status,changes:journal.changes,retainedBackups:journal.retainedBackups||[]});
async function actualHash(root,relative){
 const normalized=relativePolicyPath(relative),target=path.resolve(root,normalized);let current=root;
 for(const part of normalized.split('/')){current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink())throw problem('Ссылка в пути переноса: '+relative);}catch(error){if(error.code==='ENOENT')return null;throw error;}}
 try{return await require('./workspace-service').hashFile(target);}catch(error){if(error.code==='ENOENT')return null;throw error;}
}
class CleanupApplicationJournal{
 constructor({store}){this.store=store;}
 async #write(journal){await new AtomicJsonStore({filePath:journal.journalFile}).write(journal);}
 async #read(file){
  try{return await new AtomicJsonStore({filePath:file}).read(null);}catch(error){
   throw Object.assign(problem('Не удаётся прочитать журнал переноса; исходные файлы и журнал сохранены: '+file),{journalFile:file,cause:error});
  }
 }
 #validate(journal,{projectId,sessionId,sourceRoot}){
  if(!journal||typeof journal!=='object'||Array.isArray(journal))throw problem('Журнал переноса отсутствует или повреждён.');
  const paths=this.store.sessionPaths(projectId,sessionId),expectedFile=path.join(path.dirname(paths.journal),String(journal.applicationId),'journal.json');
  if(journal.schemaVersion!==2||journal.projectId!==String(projectId)||journal.sessionId!==String(sessionId)||path.resolve(journal.sourceRoot||'')!==path.resolve(sourceRoot)||journal.journalFile!==expectedFile||!/^cleanup-application-[a-f0-9-]{36}$/u.test(journal.applicationId||'')||!Array.isArray(journal.changes))throw problem('Журнал переноса не подтверждает владельца и исходный проект.');
  const names=new Set();
  for(const change of journal.changes){const relative=relativePolicyPath(change.path);if(relative!==change.path||names.has(relative.toLowerCase())||(!change.beforeHash&&!change.afterHash)||[change.beforeHash,change.afterHash].some(hash=>hash!==null&&!hashPattern.test(hash||'')))throw problem('Неверная операция в журнале переноса.');names.add(relative.toLowerCase());
   for(const [key,kind] of [['holdingPath','held'],['preparedPath','prepared'],['rollbackHoldingPath','held'],['rollbackPreparedPath','prepared']])if(change[key]&&(!change[key].startsWith(relative+'.cleanup-'+kind+'.')||!new RegExp('^'+kind+'[.][a-f0-9]{32}$','u').test(change[key].slice((relative+'.cleanup-').length))))throw problem('Неверный резервный путь в журнале переноса.');
   if(!change.holdingPath||!change.preparedPath)throw problem('Журнал не содержит резервных путей.');
  }
  return journal;
 }
 async inspect(request){
  const paths=this.store.sessionPaths(request.projectId,request.sessionId),parent=path.dirname(paths.journal);let entries;
  try{entries=await fs.readdir(parent,{withFileTypes:true});}catch(error){if(error.code==='ENOENT')return [];throw error;}
  const result=[];
  for(const entry of entries.filter(entry=>entry.isDirectory()&&entry.name.startsWith('cleanup-application-'))){
   const file=path.join(parent,entry.name,'journal.json'),journal=await this.#read(file);if(!journal)throw problem('Не читается журнал '+file);
   this.#validate(journal,request);if(!['PREPARED','COMMITTED','RECOVERY_REQUIRED','ROLLED_BACK','FINALIZED'].includes(journal.status))throw problem('Неизвестное состояние переноса.');
   if(journal.status==='ROLLED_BACK')continue;
   result.push({...journal,nativeRunning:await nativeProcessRunning(journal.nativeProcess)});
  }
  return result.sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
 }
 async apply({projectId,sessionId,sourceRoot,changes,signal=null,context=null}){
  const paths=this.store.sessionPaths(projectId,sessionId),applicationId='cleanup-application-'+crypto.randomUUID(),journalFile=path.join(path.dirname(paths.journal),applicationId,'journal.json');
  const journal={schemaVersion:2,applicationId,journalFile,projectId:String(projectId),sessionId:String(sessionId),sourceRoot:path.resolve(sourceRoot),status:'PREPARED',createdAt:new Date().toISOString(),context,changes:changes.map(change=>({...change,...reservedPaths(change.path)})),nativeProcess:null};
  this.#validate(journal,{projectId,sessionId,sourceRoot});
  if((await this.inspect({projectId,sessionId,sourceRoot})).length)throw problem('Сначала требуется завершить прежний перенос этой сессии.');
  for(const change of journal.changes){if(signal?.aborted)throw Object.assign(new Error('Очистка остановлена.'),{code:'OPERATION_STOPPED'});if(await actualHash(sourceRoot,change.path)!==change.beforeHash)throw Object.assign(new Error('Оригинал изменился: '+change.path),{code:'CLEANUP_SOURCE_CHANGED',path:change.path});}
  await this.#write(journal);
  try{
   for(const change of journal.changes){
    const digest=change.afterHash?.slice(7),blob=digest?path.join(paths.blobs,digest.slice(0,2),digest):null;
    await guardedFileOperation({root:sourceRoot,relative:change.path,...change,blob,signal,onReady:async record=>{journal.nativeProcess={...record,path:change.path,action:change.afterHash?'write':'delete'};await this.#write(journal);}});
    change.applied=true;journal.nativeProcess=null;await this.#write(journal);
   }
   journal.status='COMMITTED';journal.committedAt=new Date().toISOString();await this.#write(journal);return applicationSummary(journal);
  }catch(error){const rollback=await this.revert({projectId,sessionId,sourceRoot,journalFile,error});if(rollback.recoveryRequired){error.recoveryRequired=true;error.rollback=rollback;}throw error;}
 }
 async #discard(journal,relative,hash){
  const current=await actualHash(journal.sourceRoot,relative);if(current===null)return;if(current!==hash)throw problem('Резерв изменён другим участником: '+relative);
  await guardedFileOperation({root:journal.sourceRoot,relative,beforeHash:hash,action:'discard',...reservedPaths(relative),onReady:async record=>{journal.nativeProcess={...record,path:relative,action:'discard'};await this.#write(journal);}});journal.nativeProcess=null;await this.#write(journal);
 }
 async revert({projectId,sessionId,sourceRoot,journalFile,error=null}){
  const journal=await this.#read(journalFile);if(!journal)throw problem('Журнал возврата отсутствует.');this.#validate(journal,{projectId,sessionId,sourceRoot});
  if(journal.status==='FINALIZED')return {recoveryRequired:true,status:'RECOVERY_REQUIRED',conflicts:[{reason:'accepted-application-cannot-be-rolled-back'}]};
  if(await nativeProcessRunning(journal.nativeProcess))return {recoveryRequired:true,status:'RECOVERY_REQUIRED',conflicts:[{reason:'native-operation-still-running'}]};
  const conflicts=[];
  for(const change of [...journal.changes].reverse())try{
   const actual=await actualHash(sourceRoot,change.path),held=await actualHash(sourceRoot,change.holdingPath);
   if(actual!==change.beforeHash){
    const gap=actual===null&&change.beforeHash&&held===change.beforeHash;
    if(actual!==change.afterHash&&!gap)throw problem('Чужие изменения после переноса: '+change.path);
    if(change.beforeHash&&held!==change.beforeHash)throw problem('Исходный файловый объект не подтверждён: '+change.path);
    if(!change.rollbackHoldingPath){const reserved=reservedPaths(change.path);change.rollbackHoldingPath=reserved.holdingPath;change.rollbackPreparedPath=reserved.preparedPath;await this.#write(journal);}
    await guardedFileOperation({root:sourceRoot,relative:change.path,beforeHash:actual,afterHash:change.beforeHash,action:change.beforeHash?'restore':'delete',restorePath:change.beforeHash?change.holdingPath:null,holdingPath:change.rollbackHoldingPath,preparedPath:change.rollbackPreparedPath,onReady:async record=>{journal.nativeProcess={...record,path:change.path,action:'rollback'};await this.#write(journal);}});
   }
   // Remove only journal-owned names whose exact bytes are still ours.
   for(const [relative,hash] of [[change.holdingPath,change.beforeHash],[change.preparedPath,change.afterHash],[change.rollbackHoldingPath,change.afterHash]])if(relative&&hash)await this.#discard(journal,relative,hash);
  }catch(rollbackError){conflicts.push({path:change.path,reason:rollbackError.message});}
  journal.status=conflicts.length?'RECOVERY_REQUIRED':'ROLLED_BACK';journal.conflicts=conflicts;journal.nativeProcess=null;journal.error=error?{code:error.code,message:error.message}:journal.error||null;
  try{await this.#write(journal);}catch(writeError){conflicts.push({path:journalFile,reason:writeError.message});}
  return {applicationId:journal.applicationId,status:conflicts.length?'RECOVERY_REQUIRED':'ROLLED_BACK',recoveryRequired:conflicts.length>0,conflicts};
 }
 async finalize(request){
  const journal=await this.#read(request.journalFile);this.#validate(journal,request);
  if(!['COMMITTED','FINALIZED'].includes(journal.status)||await nativeProcessRunning(journal.nativeProcess))throw problem('Перенос ещё не подтверждён.');
  if(journal.status==='COMMITTED')for(const change of journal.changes)if(await actualHash(journal.sourceRoot,change.path)!==change.afterHash)throw problem('Оригинал изменён до завершения: '+change.path);
  // Mark acceptance before backup disposal. A disposal error must never restart
  // an executor or attempt a rollback with an already disposed before object.
  journal.status='FINALIZED';journal.finalizedAt=new Date().toISOString();await this.#write(journal);
  journal.retainedBackups=[];
  for(const change of journal.changes)for(const [relative,hash] of [[change.holdingPath,change.beforeHash],[change.preparedPath,change.afterHash]])if(hash)try{await this.#discard(journal,relative,hash);}catch(error){journal.retainedBackups.push({path:relative,reason:error.message});}
  journal.nativeProcess=null;await this.#write(journal);return applicationSummary(journal);
 }
}
module.exports={CleanupApplicationJournal,actualHash,applicationSummary};
