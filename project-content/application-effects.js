'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const {invariant}=require('../multi-project/errors');

// Combines independent parent/local and native-child observations. No private
// poll loop, persisted phase or control ACK is introduced here. Only the whole
// result can be cycleTerminal; a paused/completed child remains parent work.
class ContentApplicationEffects {
 constructor({adapter,children}){Object.assign(this,{adapter,children});}
 async combine(ref,parent){
  const {operation}=await this.adapter.read(ref,{verifyRuntime:false});
  invariant(isApplicationOperation(operation),'CONTENT_APPLICATION_NOT_READY','Application effect proof belongs only to the exact apply owner.');
  invariant(parent&&typeof parent.effectStopped==='boolean'&&typeof parent.effectActive==='boolean','CONTENT_NATIVE_STOP_REQUIRED','Native children cannot replace parent effect observation.');
  const children=await this.children.observe(ref),effectActive=parent.effectActive||children.effectActive,unknown=parent.unknown===true||children.unknown===true;
  const effectStopped=parent.effectStopped===true&&!parent.effectActive&&children.nativeOnly===true&&children.nativeChildrenStopped===true&&!children.effectActive&&!unknown;
  return {...parent,effectStopped,effectActive,unknown:unknown||!effectStopped&&!effectActive,resumeSafe:effectStopped&&parent.resumeSafe===true,notStarted:effectStopped&&parent.notStarted===true&&operation.executionStarted!==true&&!operation.handoffs?.length,nativeChildrenStopped:children.nativeChildrenStopped===true,nativeChildrenTerminal:children.nativeChildrenTerminal===true,nativeChildren:children.children,cycleTerminal:false};
 }
}
module.exports={ContentApplicationEffects};
