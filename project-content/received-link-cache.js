"use strict";
const {invariant}=require('../multi-project/errors'),{fingerprint,clone}=require('./contracts'),{AtomicJsonStore}=require('../multi-project/atomic-json-store'),{readReceivedLink,validateLinkEvidence}=require('./received-link-reader');
class ContentReceivedLinkCache{
 constructor({adapter,ref,readLink=readReceivedLink}){Object.assign(this,{adapter,ref,readLink});this.store=adapter.service.store;this.active=new Map();}
 async saved(){const saved=await require('./receiving-plan').resolveReceivingSaved(this.store,this.ref,await this.adapter.read(this.ref));invariant(saved.operation.type==='receive'&&saved.operation.status==='running'&&!saved.operation.controlRequest&&!saved.operation.resultRef&&saved.receiving.method==='link','CONTENT_RECEIVE_LINK_OWNER_INVALID','Link availability belongs to its frozen running intake or acknowledged whole native search.');return saved;}
 validate(value,saved,index){
  const {receiptHash,...body}=value||{},item=(saved.receiving||saved.input.receiving).items[index];invariant(item&&value?.schemaVersion==='ContentReceivedLink.v1'&&value.projectId===saved.operation.projectId&&value.taskId===saved.operation.taskId&&value.operationId===saved.operation.id&&value.inputHash===saved.operation.inputHash&&value.index===index&&value.type===item.type&&receiptHash===fingerprint(body),'CONTENT_RECEIVE_LINK_CHANGED','Link receipt lost its native frozen identity.');validateLinkEvidence(item,value.network);return value;
 }
 receive(index,options){if(this.active.has(index))return this.active.get(index);const pending=this.publish(index,options).finally(()=>{if(this.active.get(index)===pending)this.active.delete(index);});this.active.set(index,pending);return pending;}
 async waitForIdle(){await Promise.allSettled([...this.active.values()]);}
 async publish(index,{permit,signal=null}){
  let saved=await this.saved();const item=saved.receiving.items[index];invariant(item,'CONTENT_RECEIVE_TARGET_MISSING','Link index is outside its frozen batch.');
  const check=()=>{invariant(!signal?.aborted,'OPERATION_STOPPED','Link receive stopped.');const owner=permit.validate(saved.binding.claims,{requiresModel:false});invariant(owner?.projectId===this.ref.projectId&&owner.ownerType===this.ref.ownerType&&owner.ownerId===this.ref.ownerId,'TARGET_MISMATCH','Link receive requires its exact live native parent.');return owner;};check();
  const fileId='receive-link-'+index,json=new AtomicJsonStore({filePath:await this.store.operationArtifactPath(this.ref.projectId,this.ref.ownerId,fileId)});let value=await json.read(null);
  if(!value){const network=await this.readLink({item,validate:check,signal});check();saved=await this.saved();check();validateLinkEvidence(item,network);const body={schemaVersion:'ContentReceivedLink.v1',projectId:saved.operation.projectId,taskId:saved.operation.taskId,operationId:saved.operation.id,inputHash:saved.operation.inputHash,index,type:item.type,network:clone(network)};value={...body,receiptHash:fingerprint(body)};this.validate(value,saved,index);check();await json.write(value);}
  this.validate(value,saved,index);invariant(fingerprint(await json.read(null))===fingerprint(value),'CONTENT_RECEIVE_LINK_CHANGED','Read back the exact native link evidence before publishing a reference.');check();
  return {index,origin:'found',file:{type:item.type,...(item.title!==undefined?{title:item.title}:{}),...(item.usage!==undefined?{usage:item.usage}:{})},receiveRef:{fileId,hash:fingerprint(value)},source:{url:item.url,method:'link'},link:{available:true,downloaded:false,evidence:clone(value.network)},...(item.scope?{scope:clone(item.scope)}:{})};
 }
}
module.exports={ContentReceivedLinkCache};
