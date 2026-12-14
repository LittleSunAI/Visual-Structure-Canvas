'use strict';
const {invariant}=require('../multi-project/errors');
const {safeId,fingerprint,clone}=require('./contracts');
const {ContentPreparedAcceptance}=require('./prepared-acceptance');

// Native capture foundation only. This freezes an already accepted subset,
// without fetching provisional artifacts, starting a child or granting IO.
// Public apply remains disabled until transfer and final review are connected.
function validateApplicationInput(input,{projectId,taskId}={}){
 safeId(projectId,'projectId');safeId(taskId,'taskId');
 invariant(input?.schemaVersion==='ContentApplicationInput.v1'&&input.projectId===projectId&&input.taskId===taskId&&Object.keys(input).every(k=>['schemaVersion','projectId','taskId','acceptedSetRef','acceptedSetHash','acceptedSetSnapshot'].includes(k)),
  'CONTENT_APPLICATION_INPUT_CHANGED','Application input belongs to another task or contains an unbound override.');
 const ref=input.acceptedSetRef,value=input.acceptedSetSnapshot;
 invariant(ref?.kind==='accepted'&&Object.keys(ref).length===2&&safeId(ref.id)&&value?.id===ref.id&&value.projectId===projectId&&value.taskId===taskId&&fingerprint(value)===input.acceptedSetHash,
  'CONTENT_ACCEPTED_SET_CHANGED','Application must retain the exact immutable native accepted set.');
 // Reuse the existing acceptance contract, including independent whole review
 // and selected job order/exclusions. This does not certify current source or
 // owned bytes; those need admitted revalidation before the native transfer.
 ContentPreparedAcceptance.prototype.validate(value);
 return input;
}

async function captureApplicationInput(records,task,payload){
 invariant(task?.projectId&&task.id&&payload&&typeof payload==='object'&&!Array.isArray(payload),
  'CONTENT_APPLICATION_INPUT_REQUIRED','Apply requires its native task and an accepted set reference.');
 const ref=payload.acceptedSetRef;
 invariant(ref?.kind==='accepted'&&Object.keys(ref).length===2&&typeof payload.acceptedSetHash==='string'&&/^sha256:[a-f0-9]{64}$/u.test(payload.acceptedSetHash),
  'CONTENT_APPLICATION_INPUT_REQUIRED','Apply requires the accepted version shown to the user.');
 const value=await records.read('accepted',safeId(ref.id,'acceptedSetId'));
 invariant(value&&fingerprint(value)===payload.acceptedSetHash,'CONTENT_ACCEPTED_SET_CHANGED','Accepted set is absent or differs from the requested version.');
 return validateApplicationInput({schemaVersion:'ContentApplicationInput.v1',projectId:task.projectId,taskId:task.id,acceptedSetRef:clone(ref),acceptedSetHash:payload.acceptedSetHash,acceptedSetSnapshot:clone(value)},
  {projectId:task.projectId,taskId:task.id});
}
module.exports={captureApplicationInput,validateApplicationInput};
