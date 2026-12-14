const fs = require("fs/promises");
const path = require("path");

function outboxInvocationFingerprint({projectPath,ownerKind,ownerId,targetKey,target=null,queueId,messageId,attempt}={}){
  const valid=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=4096&&!/[\r\n\0]/u.test(value),fail=()=>{throw Object.assign(Error('Exact native outbox invocation binding is required.'),{code:'TARGET_MISMATCH'});};
  if(typeof projectPath!=='string'||!path.isAbsolute(projectPath)||!['ordinary-chat','idea-architect'].includes(ownerKind)||![ownerId,targetKey,queueId,messageId].every(valid)||!Number.isSafeInteger(attempt)||attempt<1)fail();
  let scope=null;
  if(ownerKind==='ordinary-chat'){if(targetKey!==ownerId||target!==null)fail();}
  else{if(!target||typeof target!=='object'||Array.isArray(target)||Object.keys(target).some(key=>!['workspaceId','stage','technicalWorkspaceId','sessionKey'].includes(key))||target.workspaceId!==ownerId||!valid(target.stage)||[target.technicalWorkspaceId,target.sessionKey].some(value=>value!==undefined&&value!==null&&!valid(value)))fail();scope=[target.workspaceId,target.stage,target.technicalWorkspaceId??null,target.sessionKey??null];}
  const root=path.resolve(projectPath);return require('node:crypto').createHash('sha256').update(JSON.stringify(['native-outbox-invocation',process.platform==='win32'?root.toLowerCase():root,ownerKind,ownerId,targetKey,scope,queueId,messageId,attempt])).digest('hex');
}

const outboxTargetScope=target=>target?[target.workspaceId,target.stage,target.technicalWorkspaceId??null,target.sessionKey??null]:null;
const outboxSha=value=>require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Only native identities and hashes cross the scope boundary. Neither queue
// payloads nor attachment records are retained in a parent scope receipt.
const outboxItemHash=item=>outboxSha([item.createdAt??null,item.payload??null,item.dispatchHold??null,item.deliveryState==='failed'?'failed':'queued',item.attachmentRecords??[]]);
const outboxOwnerHash=queue=>{
  const mode=queue.ownerMode==='idea-architect'?'idea-architect':'ordinary';
  if(mode==='ordinary'&&queue.threadId!==undefined&&queue.threadId!==null&&queue.threadId!==(queue.targetKey??queue.threadId))throw Object.assign(Error('Original ordinary outbox owner changed.'),{code:'TARGET_MISMATCH'});
  return outboxSha([mode,outboxTargetScope(queue.target)]);
};
function outboxOriginalSubject(input){
  const fail=()=>{throw Object.assign(Error('Invalid bounded original outbox subject.'),{code:'INVALID_OUTBOX_SUBJECT'});},valid=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=4096&&!/[\r\n\0]/u.test(value),hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/u.test(value);
  if(!input||Object.keys(input).length!==2||input.kind!=='outbox-original-v1'||!Array.isArray(input.items)||!input.items.length||input.items.length>1000)fail();
  const ids=new Set(),messages=new Set(),owners=new Map(),items=[];let bytes=64;
  for(const item of input.items){
    if(!item||Object.keys(item).length!==7||!['targetKey','queueId','messageId'].every(key=>valid(item[key]))||!['ordinary','idea-architect'].includes(item.ownerMode)||!hash(item.ownerHash)||!hash(item.contentHash)||item.attempt!==null&&(!Number.isSafeInteger(item.attempt)||item.attempt<0)||ids.has(item.queueId)||messages.has(item.messageId))fail();
    const owner=JSON.stringify([item.ownerMode,item.ownerHash]);if(owners.has(item.targetKey)&&owners.get(item.targetKey)!==owner)fail();owners.set(item.targetKey,owner);ids.add(item.queueId);messages.add(item.messageId);
    const row={targetKey:item.targetKey,ownerMode:item.ownerMode,ownerHash:item.ownerHash,queueId:item.queueId,messageId:item.messageId,attempt:item.attempt,contentHash:item.contentHash};
    bytes+=Buffer.byteLength(JSON.stringify(row))+1;if(bytes>128*1024)throw Object.assign(Error('Original outbox subject byte limit exceeded.'),{code:'QUEUE_CONTROL_LIMIT'});items.push(row);
  }
  return {kind:'outbox-original-v1',items:items.sort((a,b)=>a.queueId<b.queueId?-1:a.queueId>b.queueId?1:0)};
}
function captureOutboxOriginalSubject(queues,{projected=false}={}){
  const items=[];let bytes=64;
  for(const queue of queues)for(const item of queue.items){
    if(items.length>=1000)throw Object.assign(Error('Original outbox subject item limit exceeded.'),{code:'QUEUE_CONTROL_LIMIT'});
    const row={targetKey:queue.targetKey??queue.threadId,ownerMode:queue.ownerMode==='idea-architect'?'idea-architect':'ordinary',ownerHash:outboxOwnerHash(queue),queueId:item.id,messageId:item.messageId??`outbox_${item.id}`,attempt:item.dispatchAttempt??null,contentHash:projected?item.contentHash:outboxItemHash(item)};
    bytes+=Buffer.byteLength(JSON.stringify(row))+1;if(bytes>128*1024)throw Object.assign(Error('Original outbox subject byte limit exceeded.'),{code:'QUEUE_CONTROL_LIMIT'});items.push(row);
  }
  return outboxOriginalSubject({kind:'outbox-original-v1',items});
}
function matchOutboxOriginalSubject(queues,subject,{allowMissing=false}={}){
  subject=outboxOriginalSubject(subject);const selected=[],ids=new Set(subject.items.map(item=>item.queueId)),messages=new Set(subject.items.map(item=>item.messageId)),byId=new Map();let count=0;
  if(!Array.isArray(queues)||queues.length>1000)throw Object.assign(Error('Native outbox match exceeds its queue bound.'),{code:'CENTER_READ_LIMIT'});
  for(const queue of queues)for(const item of queue.items){
    if(++count>10000)throw Object.assign(Error('Native outbox match exceeds its item bound.'),{code:'CENTER_READ_LIMIT'});
    if(byId.has(item.id)||messages.has(item.messageId??`outbox_${item.id}`)&&!ids.has(item.id))throw Object.assign(Error('Original outbox message identity was reused.'),{code:'TARGET_MISMATCH'});
    byId.set(item.id,{queue,item});
  }
  for(const ref of subject.items){
    const found=byId.get(ref.queueId);
    if(!found&&allowMissing)continue;
    const {queue,item}=found||{};
    if(!found||(queue.targetKey??queue.threadId)!==ref.targetKey||(queue.ownerMode==='idea-architect'?'idea-architect':'ordinary')!==ref.ownerMode||outboxOwnerHash(queue)!==ref.ownerHash||(item.messageId??`outbox_${item.id}`)!==ref.messageId||(item.dispatchAttempt??null)!==ref.attempt||outboxItemHash(item)!==ref.contentHash)throw Object.assign(Error('Original outbox subject changed or is unconfirmed.'),{code:'TARGET_MISMATCH'});
    if(queue.pauseReason==='restored-uncertain'||item.recoveryState==='inflight'||item.editing||item.delivering||item.steeredWith||['saving','dispatching'].includes(item.deliveryState))throw Object.assign(Error('Original outbox delivery or editing is unconfirmed.'),{code:'NATIVE_OUTBOX_DELIVERY_UNCONFIRMED'});
    selected.push({queue,item,ref});
  }
  return selected;
}
function outboxQueueRevision(queue,key=queue?.targetKey??queue?.threadId){
  if(!queue||!Array.isArray(queue.items)||typeof key!=='string'||!key)throw Object.assign(Error('Native outbox target is unavailable.'),{code:'TARGET_MISMATCH'});
  return 'sha256:'+outboxSha([key,queue.ownerMode==='idea-architect'?'idea-architect':'ordinary',outboxTargetScope(queue.target),queue.paused===true,queue.pauseReason??null,queue.items.map(item=>[item.id,item.messageId??`outbox_${item.id}`,item.dispatchAttempt??null,item.payload??null,item.dispatchHold??null,item.deliveryState==='failed'?'failed':'queued',item.attachmentRecords??[]])]);
}
function validateCancelledItems(items,fail){
  if(!Array.isArray(items)||items.length>10000)fail();const ids=new Set();
  for(const item of items){
    if(!item||Object.keys(item).length!==3||!['queueId','messageId'].every(key=>typeof item[key]==='string'&&item[key].trim()===item[key]&&item[key].length>0&&item[key].length<=4096&&!/[\r\n\0]/u.test(item[key]))||ids.has(item.queueId)||item.attempt!==null&&(!Number.isSafeInteger(item.attempt)||item.attempt<0))fail();
    ids.add(item.queueId);
  }
}
function outboxProjectRevision(queues){
  if(!Array.isArray(queues)||queues.length>1000)throw Object.assign(Error('Native project outbox scope exceeds its bound.'),{code:'CENTER_READ_LIMIT'});
  return outboxProjectRevisionFromRefs(queues.map(queue=>({targetKey:queue.targetKey??queue.threadId,queueRevision:outboxQueueRevision(queue)})));
}
function outboxProjectRevisionFromRefs(queues){
  if(!Array.isArray(queues)||queues.length>1000)throw Object.assign(Error('Native project outbox scope exceeds its bound.'),{code:'CENTER_READ_LIMIT'});
  const ids=new Set(),rows=queues.map(queue=>{if(typeof queue?.targetKey!=='string'||!queue.targetKey||ids.has(queue.targetKey)||typeof queue.queueRevision!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(queue.queueRevision))throw Object.assign(Error('Native project outbox refs are invalid.'),{code:'RECONCILE_REQUIRED'});ids.add(queue.targetKey);return [queue.targetKey,queue.queueRevision];}).sort(([a],[b])=>a<b?-1:a>b?1:0);
  return 'sha256:'+outboxSha(rows);
}
function validateCancelledQueues(queues,fail){
  if(!Array.isArray(queues)||queues.length>1000)fail();const keys=new Set(),ids=new Set(),valid=value=>typeof value==='string'&&value.trim()===value&&value&&value.length<=4096&&!/[\r\n\0]/u.test(value);let items=0;
  for(const queue of queues){
    if(!queue||Object.keys(queue).length!==4||!valid(queue.targetKey)||keys.has(queue.targetKey)||!['ordinary','idea-architect'].includes(queue.ownerMode))fail();keys.add(queue.targetKey);
    if(queue.ownerMode==='ordinary'?queue.target!==null:!queue.target||Array.isArray(queue.target)||typeof queue.target!=='object'||!valid(queue.target.workspaceId)||!valid(queue.target.stage)||Object.keys(queue.target).some(key=>!['workspaceId','stage','technicalWorkspaceId','sessionKey'].includes(key))||[queue.target.technicalWorkspaceId,queue.target.sessionKey].some(value=>value!==undefined&&value!==null&&!valid(value)))fail();
    validateCancelledItems(queue.items,fail);items+=queue.items.length;if(items>10000)fail();for(const item of queue.items){if(ids.has(item.queueId))fail();ids.add(item.queueId);}
  }
}
function outboxProjectStopRequest(projectKey,input={}){
  const valid=(value,max)=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=max&&!/[\r\n\0]/u.test(value),fail=()=>{throw Object.assign(Error('Exact native project outbox stop is invalid.'),{code:'INVALID_OUTBOX_CONTROL'});};
  if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).some(key=>!['commandId','projectId','basisRevision','expectedRevision','binding','replayOnly','originalSubject'].includes(key))||!valid(input.commandId,200)||!valid(input.projectId,4096)||!Number.isSafeInteger(input.basisRevision)||input.basisRevision<0||typeof input.expectedRevision!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(input.expectedRevision)||typeof input.binding!=='string'||!/^[a-f0-9]{64}$/u.test(input.binding)||input.replayOnly!==undefined&&typeof input.replayOnly!=='boolean')fail();
  const frozen=JSON.parse(JSON.stringify(input)),payload=[projectKey,'cancel-outboxes',frozen.projectId,frozen.basisRevision,frozen.expectedRevision,frozen.binding];if(frozen.originalSubject!==undefined){frozen.originalSubject=outboxOriginalSubject(frozen.originalSubject);payload.push(['original-subject',frozen.originalSubject]);}return {...frozen,fingerprint:outboxSha(payload)};
}
function outboxControlMetadata(value){
  const fail=()=>{throw Object.assign(Error('Native outbox control metadata is invalid.'),{code:'RECONCILE_REQUIRED'});},revision=value.revision??0,floor=value.controlReceiptFloor??0,receipts=value.controlReceipts??[];
  if(!Number.isSafeInteger(revision)||revision<0||!Number.isSafeInteger(floor)||floor<0||floor>revision||!Array.isArray(receipts)||receipts.length>256)fail();const ids=new Set();
  for(const receipt of receipts){if(!receipt||typeof receipt.commandId!=='string'||!receipt.commandId||receipt.commandId.length>200||ids.has(receipt.commandId)||!/^[a-f0-9]{64}$/u.test(receipt.fingerprint)||!Number.isSafeInteger(receipt.revision)||receipt.revision<=0||receipt.revision>revision||!['pause','resume','cancel-message','cancel-queue','cancel-outboxes'].includes(receipt.action)||typeof receipt.targetKey!=='string'||!receipt.targetKey)fail();ids.add(receipt.commandId);if(receipt.action==='cancel-queue')validateCancelledItems(receipt.cancelledItems,fail);if(receipt.action==='cancel-outboxes'){if(receipt.projectId!==receipt.targetKey)fail();validateCancelledQueues(receipt.cancelledQueues,fail);if(receipt.originalSubject!==undefined){const subject=outboxOriginalSubject(receipt.originalSubject),refs=receipt.cancelledQueues.flatMap(queue=>queue.items.map(item=>[queue.targetKey,queue.ownerMode,outboxOwnerHash(queue),item.queueId,item.messageId,item.attempt])).sort((a,b)=>a[3]<b[3]?-1:1);if(JSON.stringify(refs)!==JSON.stringify(subject.items.map(item=>[item.targetKey,item.ownerMode,item.ownerHash,item.queueId,item.messageId,item.attempt])))fail();}}}
  return {revision,controlReceiptFloor:floor,controlReceipts:receipts};
}
function outboxControlRequest(projectKey,input={}){
  const valid=(value,max=4096)=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=max&&!/[\r\n\0]/u.test(value),fail=()=>{throw Object.assign(Error('Exact native outbox command is invalid.'),{code:'INVALID_OUTBOX_CONTROL'});};
  if(!valid(input.commandId,200)||!valid(input.targetKey)||!['ordinary','idea-architect'].includes(input.ownerMode)||!['pause','resume','cancel-message','cancel-queue'].includes(input.action)||!Number.isSafeInteger(input.basisRevision)||input.basisRevision<0||typeof input.expectedRevision!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(input.expectedRevision)||typeof input.binding!=='string'||!/^[a-f0-9]{64}$/u.test(input.binding)||input.replayOnly!==undefined&&typeof input.replayOnly!=='boolean')fail();
  const target=input.target??null;if(input.ownerMode==='ordinary'?target!==null:!target||typeof target!=='object'||Array.isArray(target)||!valid(target.workspaceId)||!valid(target.stage)||Object.keys(target).some(key=>!['workspaceId','stage','technicalWorkspaceId','sessionKey'].includes(key))||[target.technicalWorkspaceId,target.sessionKey].some(value=>value!==undefined&&value!==null&&!valid(value)))fail();
  if(input.action==='cancel-message'? !valid(input.queueId)||input.expectedAttempt!==null&&(!Number.isSafeInteger(input.expectedAttempt)||input.expectedAttempt<0):input.queueId!==undefined||input.expectedAttempt!==undefined)fail();
  const scope=target?[target.workspaceId,target.stage,target.technicalWorkspaceId??null,target.sessionKey??null]:null,payload=[projectKey,input.action,input.targetKey,input.ownerMode,scope,input.queueId??null,input.expectedAttempt??null,input.basisRevision,input.expectedRevision,input.binding];
  return {...JSON.parse(JSON.stringify(input)),target:target?JSON.parse(JSON.stringify(target)):null,fingerprint:outboxSha(payload)};
}

const emptyDocument = () => ({schemaVersion: 1, updatedAt: null, queues: []});

class OrdinaryQueueStore {
  constructor({filePathForProject, attachmentRootForProject}) {
    this.filePathForProject = filePathForProject;
    this.attachmentRootForProject = attachmentRootForProject;
    this.writes = new Map();
  }
  key(projectPath) { return projectPath ? path.resolve(projectPath) : "__global__"; }
  file(projectPath) { return this.filePathForProject(projectPath || null); }
  attachmentDirectory(projectPath, queueId) { return path.join(this.attachmentRootForProject(projectPath || null), String(queueId)); }
  async load(projectPath) {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file(projectPath), "utf8"));
      return parsed && Array.isArray(parsed.queues) ? parsed : emptyDocument();
    } catch (error) {
      if (error?.code === "ENOENT") return emptyDocument();
      throw error;
    }
  }
  async readReadonly(projectPath,{signal,maxBytes=4*1024*1024,maxQueues=1000,maxItems=10000,includeControlState=false}={}){
    const fail=(message,code)=>{throw Object.assign(new Error(message),{code});};
    if(!Number.isSafeInteger(maxQueues)||maxQueues<1||maxQueues>1000||!Number.isSafeInteger(maxItems)||maxItems<1||maxItems>10000)fail('Invalid native outbox read limit.','CENTER_READ_LIMIT');
    const supplied=this.file(projectPath);if(typeof supplied!=='string'||!path.isAbsolute(supplied))fail('Native outbox owner path is unavailable.','CENTER_ACCESS_DENIED');
    const filename=path.resolve(supplied),directory=path.dirname(filename),key=value=>process.platform==='win32'?value.toLowerCase():value;
    const check=async()=>{
      signal?.throwIfAborted();if(path.resolve(this.file(projectPath))!==filename)fail('Native outbox owner path changed.','CENTER_READ_CHANGED');
      try{if(key(await fs.realpath(directory))!==key(directory))fail('Linked native outbox namespace is unavailable.','CENTER_ACCESS_DENIED');}catch(error){if(error.code!=='ENOENT')throw error;}
      let named=null;try{named=await fs.lstat(filename);if(named.isSymbolicLink())fail('Linked native outbox file is unavailable.','CENTER_ACCESS_DENIED');}catch(error){if(error.code!=='ENOENT')throw error;}return named;
    };
    const before=await check();let stored;
    try{stored=await new(require('../multi-project/atomic-json-store').AtomicJsonStore)({filePath:filename}).readBounded(null,{signal,maxBytes,withSource:true});}catch(error){if(error.code==='READ_LIMIT')error.code='CENTER_READ_LIMIT';throw error;}
    const after=await check();if(before===null?after!==null:after===null||['dev','ino','size','mtimeMs','ctimeMs'].some(field=>before[field]!==after[field]))fail('Native outbox changed during passive read.','CENTER_READ_CHANGED');if(stored===null)return {queues:[],revision:0,controlReceiptFloor:0,...(includeControlState?{controlReceipts:[]}:{}),sourceRevision:null,coverage:{complete:true,storeAbsent:true,savedOnly:true}};
    const value=stored.value;if(!value||value.schemaVersion!==1||!Array.isArray(value.queues))fail('Native outbox document is invalid.','RECONCILE_REQUIRED');
    if(value.queues.length>maxQueues)fail('Native outbox queue limit exceeded.','CENTER_READ_LIMIT');
    const targets=new Set(),ids=new Set(),validId=id=>typeof id==='string'&&id.trim()===id&&id.length>0&&id.length<=4096&&!/[\r\n\0]/u.test(id);let count=0;
    for(const queue of value.queues){
      const target=queue?.targetKey??queue?.threadId;
      if(!queue||!validId(target)||targets.has(target)||!Array.isArray(queue.items)||queue.ownerMode!==undefined&&!['ordinary','idea-architect'].includes(queue.ownerMode)||queue.paused!==undefined&&typeof queue.paused!=='boolean'||queue.pauseReason!==undefined&&queue.pauseReason!==null&&typeof queue.pauseReason!=='string'||queue.target!==undefined&&queue.target!==null&&(typeof queue.target!=='object'||Array.isArray(queue.target)))fail('Native outbox target identity is invalid.','RECONCILE_REQUIRED');targets.add(target);
      count+=queue.items.length;if(count>maxItems)fail('Native outbox item limit exceeded.','CENTER_READ_LIMIT');
      for(const item of queue.items){if(!item||!validId(item.id)||ids.has(item.id)||item.dispatchAttempt!==undefined&&(!Number.isSafeInteger(item.dispatchAttempt)||item.dispatchAttempt<0))fail('Native outbox message identity or attempt is ambiguous.','RECONCILE_REQUIRED');ids.add(item.id);}
    }
    const meta=outboxControlMetadata(value);return {queues:structuredClone(value.queues),revision:meta.revision,controlReceiptFloor:meta.controlReceiptFloor,...(includeControlState?{controlReceipts:structuredClone(meta.controlReceipts)}:{}),updatedAt:value.updatedAt??null,sourceRevision:stored.sha256,coverage:{complete:true,savedOnly:true,queues:value.queues.length,items:count,bytes:stored.bytes}};
  }
  async #serialize(projectPath,operation){
    const filePath=path.resolve(this.file(projectPath)),key=this.key(projectPath),previous=this.writes.get(key)||Promise.resolve(),current=previous.catch(()=>{}).then(()=>operation(filePath));this.writes.set(key,current);try{return await current;}finally{if(this.writes.get(key)===current)this.writes.delete(key);}
  }
  async #write(projectPath,filePath,document){
    if(path.resolve(this.file(projectPath))!==filePath)throw Object.assign(Error('Native outbox owner path changed before commit.'),{code:'TARGET_MISMATCH'});
    return new(require('../multi-project/atomic-json-store').AtomicJsonStore)({filePath}).write(document);
  }
  async save(projectPath,queues){
    const frozen=JSON.parse(JSON.stringify(queues));return this.#serialize(projectPath,async filePath=>{const current=await this.load(projectPath),meta=outboxControlMetadata(current);if(meta.revision>=Number.MAX_SAFE_INTEGER)throw Object.assign(Error('Native outbox revision exhausted.'),{code:'RECONCILE_REQUIRED'});return this.#write(projectPath,filePath,{schemaVersion:1,updatedAt:new Date().toISOString(),...meta,revision:meta.revision+1,queues:frozen});});
  }
  async projectOutboxesStopReceiptReadonly(projectPath,input,{signal}={}){
    const command=outboxProjectStopRequest(this.key(projectPath),input),saved=await this.readReadonly(projectPath,{signal,includeControlState:true}),known=saved.controlReceipts.find(item=>item.commandId===command.commandId);
    if(!known)return null;if(known.fingerprint!==command.fingerprint||known.action!=='cancel-outboxes')throw Object.assign(Error('Native project stop identity was reused.'),{code:'OUTBOX_CONTROL_CONFLICT'});return {...known,replayed:true};
  }
  async cancelProjectOutboxesExact(projectPath,input,{beforeCommit,assertAccepted}={}){
    if(typeof beforeCommit!=='function')throw Object.assign(Error('Native project stop needs its trusted host guard.'),{code:'INVALID_OUTBOX_CONTROL'});
    const command=outboxProjectStopRequest(this.key(projectPath),input);
    if(command.originalSubject&&typeof assertAccepted!=='function')throw Object.assign(Error('Original outbox subject requires retained parent authority.'),{code:'INVALID_OUTBOX_CONTROL'});
    return this.#serialize(projectPath,async filePath=>{
      const saved=await this.readReadonly(projectPath,{includeControlState:true}),known=saved.controlReceipts.find(item=>item.commandId===command.commandId),fail=(message,code)=>{throw Object.assign(Error(message),{code});};
      if(known){if(known.fingerprint!==command.fingerprint||known.action!=='cancel-outboxes')fail('Native project stop identity was reused.','OUTBOX_CONTROL_CONFLICT');return {...known,replayed:true};}
      if(command.replayOnly)fail('Original project outbox stop receipt is no longer retained.','OUTBOX_CONTROL_RECEIPT_UNAVAILABLE');
      if(command.basisRevision<saved.controlReceiptFloor||command.basisRevision>saved.revision||saved.revision>=Number.MAX_SAFE_INTEGER||!command.originalSubject&&(command.basisRevision!==saved.revision||outboxProjectRevision(saved.queues)!==command.expectedRevision))fail('Native project outbox composition changed.','STALE_REVISION');
      const selected=command.originalSubject?matchOutboxOriginalSubject(saved.queues,command.originalSubject):null,queues=selected?[...new Set(selected.map(row=>row.queue))]:saved.queues.filter(queue=>queue.items.length),cancelledQueues=[];
      if(!queues.length)fail('No accepted native outbox messages belong to this stop.','ACTION_NOT_ALLOWED');
      for(const queue of queues){
        const items=selected?selected.filter(row=>row.queue===queue).map(row=>row.item):queue.items;
        if(queue.pauseReason==='restored-uncertain'||items.some(item=>item.recoveryState==='inflight'||item.deliveryState==='dispatching'||item.editing||item.delivering||item.steeredWith||item.deliveryState==='saving'))fail('Native project outbox includes uncertain delivery or editing.','NATIVE_OUTBOX_DELIVERY_UNCONFIRMED');
        cancelledQueues.push({targetKey:queue.targetKey??queue.threadId,ownerMode:queue.ownerMode==='idea-architect'?'idea-architect':'ordinary',target:queue.target?structuredClone(queue.target):null,items:items.map(item=>({queueId:item.id,messageId:item.messageId??`outbox_${item.id}`,attempt:item.dispatchAttempt??null}))});
      }
      validateCancelledQueues(cancelledQueues,()=>fail('Native captured project outbox references are invalid.','RECONCILE_REQUIRED'));
      // One original document commit and one existing retained receipt, even
      // with hundreds of queues. Preserve local pause flags and attachments.
      for(const queue of queues){const ids=new Set(cancelledQueues.find(row=>row.targetKey===(queue.targetKey??queue.threadId)).items.map(item=>item.queueId));queue.items=queue.items.filter(item=>!ids.has(item.id));}
      const receipt={commandId:command.commandId,fingerprint:command.fingerprint,revision:saved.revision+1,action:'cancel-outboxes',projectId:command.projectId,targetKey:command.projectId,cancelledQueues,...(command.originalSubject?{originalSubject:command.originalSubject}:{})},all=[...saved.controlReceipts,receipt],removed=all.slice(0,Math.max(0,all.length-256)),controlReceiptFloor=Math.max(saved.controlReceiptFloor,...removed.map(item=>item.revision)),document={schemaVersion:1,updatedAt:new Date().toISOString(),revision:receipt.revision,controlReceiptFloor,controlReceipts:all.slice(-256),queues:saved.queues};
      if(Buffer.byteLength(JSON.stringify(document,null,2)+'\n')>4*1024*1024)fail('Native project outbox stop exceeds its byte budget.','CENTER_READ_LIMIT');
      await beforeCommit();if(command.originalSubject)await assertAccepted(structuredClone(command.originalSubject));await this.#write(projectPath,filePath,document);return {...receipt,replayed:false};
    });
  }
  async controlReceiptReadonly(projectPath,input,{signal}={}){
    const command=outboxControlRequest(this.key(projectPath),input),saved=await this.readReadonly(projectPath,{signal,includeControlState:true}),known=saved.controlReceipts.find(item=>item.commandId===command.commandId);if(!known)return null;
    if(known.fingerprint!==command.fingerprint)throw Object.assign(Error('Outbox command identity was reused with different contents.'),{code:'OUTBOX_CONTROL_CONFLICT'});return {...known,replayed:true};
  }
  async controlExact(projectPath,input,{beforeCommit}={}){
    if(typeof beforeCommit!=='function')throw Object.assign(Error('Native outbox control needs its trusted host guard.'),{code:'INVALID_OUTBOX_CONTROL'});const command=outboxControlRequest(this.key(projectPath),input);
    return this.#serialize(projectPath,async filePath=>{
      const saved=await this.readReadonly(projectPath,{includeControlState:true}),known=saved.controlReceipts.find(item=>item.commandId===command.commandId),fail=(message,code)=>{throw Object.assign(Error(message),{code});};
      if(known){if(known.fingerprint!==command.fingerprint)fail('Outbox command identity was reused with different contents.','OUTBOX_CONTROL_CONFLICT');return {...known,replayed:true};}
      if(command.replayOnly)fail('Original native outbox control receipt is no longer retained.','OUTBOX_CONTROL_RECEIPT_UNAVAILABLE');
      if(command.basisRevision<saved.controlReceiptFloor||command.basisRevision>saved.revision||saved.revision>=Number.MAX_SAFE_INTEGER)fail('Native outbox control basis is stale.','STALE_REVISION');
      const queue=saved.queues.find(row=>(row.targetKey??row.threadId)===command.targetKey);
      if(!queue||(queue.ownerMode==='idea-architect'?'idea-architect':'ordinary')!==command.ownerMode||JSON.stringify(outboxTargetScope(queue.target))!==JSON.stringify(outboxTargetScope(command.target)))fail('Native outbox target changed.','TARGET_MISMATCH');
      if(outboxQueueRevision(queue)!==command.expectedRevision)fail('Native outbox queue changed before control.','STALE_REVISION');
      const uncertain=queue.pauseReason==='restored-uncertain'||queue.items.some(item=>item.recoveryState==='inflight'||item.deliveryState==='dispatching'||command.action==='cancel-queue'&&(item.editing||item.delivering||item.steeredWith||item.deliveryState==='saving'));
      if(command.action!=='pause'&&uncertain)fail('Native queued delivery has no confirmed stop.','NATIVE_OUTBOX_DELIVERY_UNCONFIRMED');
      let cancelledItems;
      if(command.action==='cancel-queue'){
        // Whole-queue revision binds the original contents; one native commit
        // avoids stale per-message CAS after the first removal. Keep local pause
        // and attachment ownership, and retain only addressed IDs for proof.
        cancelledItems=queue.items.map(item=>({queueId:item.id,messageId:item.messageId??`outbox_${item.id}`,attempt:item.dispatchAttempt??null}));
        validateCancelledItems(cancelledItems,()=>fail('Native captured message references are invalid.','RECONCILE_REQUIRED'));
        queue.items=[];
      }else if(command.action==='cancel-message'){
        const item=queue.items.find(item=>item.id===command.queueId);if(!item||(item.dispatchAttempt??null)!==command.expectedAttempt)fail('Queued message attempt changed.','TARGET_MISMATCH');queue.items=queue.items.filter(candidate=>candidate!==item);
      }else{queue.paused=command.action==='pause';queue.pauseReason=queue.paused?'user':null;}
      const receipt={commandId:command.commandId,fingerprint:command.fingerprint,revision:saved.revision+1,action:command.action,targetKey:command.targetKey,...(cancelledItems?{cancelledItems}:{}),...(command.action==='cancel-message'?{queueId:command.queueId,attempt:command.expectedAttempt}:{})},all=[...saved.controlReceipts,receipt],removed=all.slice(0,Math.max(0,all.length-256)),controlReceiptFloor=Math.max(saved.controlReceiptFloor,...removed.map(item=>item.revision)),controlReceipts=all.slice(-256),document={schemaVersion:1,updatedAt:new Date().toISOString(),revision:receipt.revision,controlReceiptFloor,controlReceipts,queues:saved.queues};
      if(Buffer.byteLength(JSON.stringify(document,null,2)+'\n')>4*1024*1024)fail('Native outbox control exceeds its byte budget.','CENTER_READ_LIMIT');
      await beforeCommit();await this.#write(projectPath,filePath,document);return {...receipt,replayed:false};
    });
  }

}

module.exports = {OrdinaryQueueStore,outboxInvocationFingerprint,outboxQueueRevision,outboxProjectRevision,outboxProjectRevisionFromRefs,outboxItemHash,outboxOriginalSubject,captureOutboxOriginalSubject,matchOutboxOriginalSubject};
