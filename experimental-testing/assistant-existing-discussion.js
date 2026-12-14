'use strict';
const {isDeepStrictEqual:same}=require('node:util'),{invariant}=require('../multi-project/errors');
function basis(state,taskId){
 const task=state?.tasks.find(t=>t.taskId===taskId);invariant(task&&!task.archivedAt&&!task.assistantInitializationPending,'ADVISOR_TESTING_TASK_UNAVAILABLE','Выберите существующую открытую задачу Тестирования.');
 invariant(!task.pendingJournalId&&task.fileRecovery?.status!=='RECOVERY_REQUIRED'&&!task.stoppedAdvisorMessageId&&['DISCUSSION','RESULTS_READY','READY_TO_APPLY','APPLIED','NEEDS_ATTENTION'].includes(task.status)&&!['RUNNING','QUEUED','STOPPED'].includes(task.advisorStatus),'ADVISOR_TESTING_BUSY','Сначала завершите или восстановите существующую работу задачи.');
 return {taskId,revision:task.revision,threadId:task.threadId||null,settings:structuredClone(task.settings),lastAdvisorOperationId:task.lastAdvisorOperationId||null};
}
async function prepare(adapter,projectId,s){
 invariant(Object.keys(s).every(k=>k==='taskId')&&typeof s.taskId==='string'&&/^[-A-Za-z0-9_]{1,150}$/u.test(s.taskId),'ADVISOR_TESTING_SETTINGS_INVALID','Для нового сообщения существующему советчику выберите только taskId; настройки задачи сохраняются.');
 const c=await adapter.capture(projectId),taskBasis=basis(c.state,s.taskId);
 invariant(c.basis.status==='READY','ADVISOR_TESTING_BUSY','Рабочая копия задачи должна быть готова.');
 return {settingsSnapshot:{settings:taskBasis.settings,sourceRoot:c.sourceRoot,testingRoot:c.testingRoot,preferencesRevision:c.preferencesRevision,preferencesHash:require('node:crypto').createHash('sha256').update(JSON.stringify(c.settings)).digest('hex'),basis:c.basis,entry:'discussion',existingTaskId:s.taskId,taskBasis}};
}
function assertBasis(draft,state){if(draft.settingsSnapshot.existingTaskId)invariant(same(draft.settingsSnapshot.taskBasis,basis(state,draft.settingsSnapshot.existingTaskId)),'STALE_REVISION','Существующая задача или её условия изменились до передачи сообщения.');}
module.exports={prepare,assertBasis};
