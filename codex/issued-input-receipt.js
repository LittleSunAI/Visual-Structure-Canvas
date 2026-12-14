"use strict";
const {createHash}=require('node:crypto');
const MAX_BYTES=128*1024,hash=text=>'sha256:'+createHash('sha256').update(text,'utf8').digest('hex');
// Optional observation only: failures/large input never reject a native turn.
function captureIssuedInput({ownerKind,ownerId,role,workingRoot,developerInstructions,input}={}){
 const base={schemaVersion:'NativeIssuedInput.v1',ownerKind:ownerKind??null,ownerId:ownerId??null,role:role??null,workingRoot:workingRoot??null,retained:false};
 try{if(typeof developerInstructions!=='string'||!Array.isArray(input))return {...base,reason:'input-unavailable'};const serialized=JSON.stringify(input),byteLength=Buffer.byteLength(serialized)+Buffer.byteLength(developerInstructions);if(byteLength>MAX_BYTES)return {...base,byteLength,reason:'input-exceeds-receipt-budget'};
 return {...base,retained:true,byteLength,developerInstructionHash:hash(developerInstructions),inputHash:hash(serialized),developerInstructions,input:JSON.parse(serialized)};
 }catch(_){return {...base,reason:'input-capture-unavailable'};}
}
function verifiedIssuedInput(value,{ownerKind,ownerId,role,threadId,turnId,delivery}={}){
 if(!value)return {available:false,reason:'not-recorded'};
 try{
  if(value.schemaVersion!=='NativeIssuedInput.v1'||value.ownerKind!==ownerKind||value.ownerId!==ownerId||value.role!==role||value.threadId!==threadId||value.turnId!==turnId||!threadId||!turnId||delivery?.ownerKind!==ownerKind||delivery.ownerId!==ownerId||delivery.role!==role||value.workingRoot!==delivery.workingRoot)return {available:false,reason:'subject-mismatch'};
  if(value.retained!==true)return {available:false,reason:value.reason||'not-retained'};
  const captured=captureIssuedInput(value);if(!captured.retained||captured.byteLength!==value.byteLength||captured.developerInstructionHash!==value.developerInstructionHash||captured.inputHash!==value.inputHash||value.developerInstructionHash!==delivery.developerInstructionHash)return {available:false,reason:'digest-mismatch'};
  return {available:true,receipt:structuredClone(value)};
 }catch(_){return {available:false,reason:'receipt-invalid'};}
}
module.exports={captureIssuedInput,verifiedIssuedInput,MAX_BYTES};
