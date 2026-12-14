"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const {AtomicJsonStore}=require("../multi-project/atomic-json-store");
const {savedBriefText}=require('../multi-project/control-center-read-utils');
const defaultSettings=()=>({schemaVersion:1,revision:0,quickSeconds:2,slowSeconds:30,excludeUi:false,excludeReal:true,excludeNetwork:true,historyLimit:50,historyDays:30,roleProfiles:{author:{model:"gpt-5.6-luna",reasoningEffort:"high",instructions:""},diagnostician:{model:"gpt-5.6-luna",reasoningEffort:"high",instructions:""},reviewer:{model:"gpt-6-astra",reasoningEffort:"high",instructions:""}}});
function autotestOverviewBrief(run){
  const selection=run.selection&&typeof run.selection==='object'&&!Array.isArray(run.selection)?run.selection:null,flags=['failed','quick','excludeSlow','excludeUi','excludeReal'];
  return {binding:{projectId:run.projectId,ownerType:'project-autotests',nativeKind:'autotest-run',ownerId:run.runId,runId:run.runId,revision:run.revision,...(run.queueAttemptId?{attemptId:run.queueAttemptId}:{})},operationKind:'autotest-run',
    selection:selection?{kind:typeof selection.kind==='string'?selection.kind:null,...Object.fromEntries(flags.map(key=>[key,typeof selection[key]==='boolean'?selection[key]:null])),paths:Array.isArray(selection.paths)?selection.paths.slice(0,2).map(value=>savedBriefText(value,120)):[]}:null,
    assignment:null,work:typeof run.currentPath==='string'?[{role:'autotests-runner',status:'saved',text:savedBriefText(run.currentPath,240),subjectCurrent:true}]:[],savedOnly:true,partial:selection===null||flags.some(key=>typeof selection[key]!=='boolean')};
}

class ProjectAutotestsStore{
  constructor({rootForProject}){if(typeof rootForProject!=="function")throw new Error("rootForProject required");this.rootForProject=rootForProject;this.settingsSerial=new Map();this.conversationSerial=new Map();this.runSerial=new Map();this.executionSerial=new Map();}
  paths(projectId){const root=path.resolve(this.rootForProject(String(projectId)));return {root,settings:path.join(root,"settings.json"),catalog:path.join(root,"catalog.json"),conversation:path.join(root,"conversation.json"),runs:path.join(root,"runs"),migration:path.join(root,"migration")};}
  async ensure(projectId){const paths=this.paths(projectId);await Promise.all([fs.mkdir(paths.runs,{recursive:true}),fs.mkdir(paths.migration,{recursive:true})]);return paths;}
  async settings(projectId){const p=await this.ensure(projectId);return new AtomicJsonStore({filePath:p.settings}).read(defaultSettings());}
  updateSettings(projectId,updater){const id=String(projectId),previous=this.settingsSerial.get(id)||Promise.resolve();const operation=previous.catch(()=>{}).then(async()=>{const current=await this.settings(id),value=await updater(current);if(JSON.stringify(value)===JSON.stringify(current))return current;const next={...value,schemaVersion:1,revision:Number(current.revision||0)+1},p=await this.ensure(id);await new AtomicJsonStore({filePath:p.settings}).write(next);return next;}).finally(()=>{if(this.settingsSerial.get(id)===operation)this.settingsSerial.delete(id);});this.settingsSerial.set(id,operation);return operation;}
  async writeSettings(projectId,value){return this.updateSettings(projectId,()=>value);}
  async catalog(projectId){const p=await this.ensure(projectId);return new AtomicJsonStore({filePath:p.catalog}).read(null);}
  async writeCatalog(projectId,value){const p=await this.ensure(projectId);await new AtomicJsonStore({filePath:p.catalog}).write(value);return value;}
  runPath(projectId,runId){const id=String(runId||"");if(!/^[a-zA-Z0-9_-]{1,128}$/u.test(id))throw Object.assign(new Error("Недопустимый идентификатор запуска."),{code:"AUTOTEST_RUN_ID_INVALID"});return path.join(this.paths(projectId).runs,id,"run.json");}
  async #readPassive(projectId,file,{signal,maxBytes=4*1024*1024}={}){
    const root=this.paths(projectId).root,relative=path.relative(root,file);
    if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Autotest passive source escaped its store.');
    const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink())throw new Error('Linked autotest source is unavailable.');}catch(error){if(error.code!=='ENOENT')throw error;}}};
    await check();const value=await new AtomicJsonStore({filePath:file}).readBounded(null,{signal,maxBytes});await check();return value;
  }
  async runReadonly(projectId,runId,options={}){
    const value=await this.#readPassive(projectId,this.runPath(projectId,runId),options);
    if(value&&(value.projectId!==String(projectId)||value.runId!==String(runId)||value.schemaVersion!==1))throw new Error('Autotest run identity or schema is invalid.');
    return value;
  }
  async settingsReadonly(projectId,options={}){const value=await this.#readPassive(projectId,this.paths(projectId).settings,options);if(value&&(value.schemaVersion!==1||!Number.isSafeInteger(value.revision)||value.revision<0))throw new Error('Native autotest settings schema is invalid.');return value;}
  async catalogReadonly(projectId,options={}){return this.#readPassive(projectId,this.paths(projectId).catalog,options);}
  async attemptReadonly(projectId,runId,attemptId,options={}){
    const value=await this.#readPassive(projectId,this.attemptPath(projectId,runId,attemptId),options);
    if(value&&(value.schemaVersion!==1||value.projectId!==String(projectId)||value.runId!==String(runId)||value.queueAttemptId!==String(attemptId)))throw new Error('Native autotest attempt identity is invalid.');return value;
  }
  // Overview needs presence/version only; message bodies are read on demand.
  async conversationSummaryReadonly(projectId,{signal}={}){
    signal?.throwIfAborted();const paths=this.paths(projectId);let root,before;
    try{root=await fs.lstat(paths.root);before=await fs.lstat(paths.conversation);}catch(error){if(error.code==='ENOENT')return null;throw error;}
    const {invariant}=require('../multi-project/errors'),{savedRevision}=require('../multi-project/control-center-read-utils');
    invariant(root.isDirectory()&&!root.isSymbolicLink()&&before.isFile()&&!before.isSymbolicLink(),'TARGET_MISMATCH','Linked native role history is unavailable.');
    const after=await fs.lstat(paths.conversation),rootAfter=await fs.lstat(paths.root);signal?.throwIfAborted();invariant(!rootAfter.isSymbolicLink()&&['dev','ino'].every(k=>root[k]===rootAfter[k])&&!after.isSymbolicLink()&&['dev','ino','size','mtimeMs','ctimeMs'].every(k=>before[k]===after[k])&&this.paths(projectId).root===paths.root,'CENTER_READ_CHANGED','Native role history changed during metadata read.');
    return {projectId:String(projectId),historyId:'role-history',revision:savedRevision([projectId,paths.root,before.dev,before.ino,before.size,before.mtimeMs,before.ctimeMs]),updatedAt:before.mtime.toISOString(),byteLength:before.size,contentValidated:false};
  }
  async conversationReadonly(projectId,options={}){
    const value=await this.#readPassive(projectId,this.paths(projectId).conversation,options);
    if(value&&(value.schemaVersion!==1||!Array.isArray(value.messages)||!Number.isSafeInteger(value.revision)||value.revision<0))throw new Error('Native autotest conversation schema is invalid.');return value;
  }
  async readRoleDeliveryReadonly(projectId,{operationId,threadId,turnId,expectedHash,codeRoot},{signal,maxBytes=1024*1024}={}){
    const {invariant}=require('../multi-project/errors'),{physicalPath}=require('../multi-project/model-source-permissions'),{readBoundedBuffer}=require('../multi-project/bounded-file-read'),{savedRevision}=require('../multi-project/control-center-read-utils');
    invariant(typeof operationId==='string'&&/^[A-Za-z0-9_-]{1,128}$/u.test(operationId)&&[threadId,turnId].every(value=>typeof value==='string'&&value&&value.length<=250&&!/[\r\n\0]/u.test(value))&&/^sha256:[a-f0-9]{64}$/u.test(expectedHash||'')&&typeof codeRoot==='string'&&path.isAbsolute(codeRoot),'TARGET_MISMATCH','Exact native Autotests delivery binding is required.');
    const root=this.paths(projectId).root,before=await this.conversationReadonly(projectId,{signal}),messages=(before?.messages||[]).filter(m=>m.operationId===operationId),users=messages.filter(m=>m.role==='user'),answers=messages.filter(m=>m.role==='assistant'&&m.receipt?.threadId===threadId&&m.receipt?.turnId===turnId);
    invariant(users.length===1&&answers.length===1&&['author','diagnostician','reviewer'].includes(users[0].agentRole)&&answers[0].agentRole===users[0].agentRole,'TARGET_MISMATCH','Autotests delivery does not belong to this exact role operation and turn.');
    const role=users[0].agentRole,receipt=answers[0].receipt,delivery=receipt.instructionDelivery,links=(delivery?.attachments||[]).filter(a=>a.name===operationId+'.json');
    invariant(delivery?.ownerKind==='project-autotests'&&delivery.role===role&&typeof delivery.workingRoot==='string'&&physicalPath(delivery.workingRoot)===physicalPath(codeRoot)&&links.length===1&&links[0].sha256===expectedHash,'TARGET_MISMATCH','Saved Autotests delivery root or recorded digest differs from the captured request.');
    const file=path.join(root,'deliveries',operationId+'.json'),relative=path.relative(root,file),key=value=>process.platform==='win32'?value.toLowerCase():value;
    const check=async()=>{const base=await fs.realpath(root);let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);invariant(!(await fs.lstat(current)).isSymbolicLink()&&key(await fs.realpath(current))===key(path.resolve(base,path.relative(root,current))),'TARGET_MISMATCH','Linked Autotests delivery is unavailable.');}};
    signal?.throwIfAborted();let handle;try{await check();handle=await fs.open(file,'r');}catch(error){if(error.code==='ENOENT')throw Object.assign(Error('Native Autotests delivery bytes are not recorded.'),{code:'CENTER_DETAIL_UNAVAILABLE'});throw error;}
    try{
      const initial=await handle.stat();invariant(initial.isFile(),'CENTER_DETAIL_UNAVAILABLE','Native Autotests delivery is not a file.');const bytes=await readBoundedBuffer(handle,{maxBytes,signal}),after=await handle.stat(),named=await fs.stat(file);await check();signal?.throwIfAborted();
      invariant(['dev','ino','size','mtimeMs','ctimeMs'].every(k=>initial[k]===after[k]&&after[k]===named[k])&&initial.size===bytes.length&&this.paths(projectId).root===root,'CENTER_READ_CHANGED','Native Autotests delivery changed while reading.');
      const hash='sha256:'+require('node:crypto').createHash('sha256').update(bytes).digest('hex');invariant(hash===expectedHash,'AUTOTEST_DELIVERY_HASH_MISMATCH','Saved Autotests delivery bytes differ from their recorded hash.');
      let input;try{input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw Object.assign(Error('Saved Autotests delivery JSON or UTF-8 is invalid.'),{code:'AUTOTEST_DELIVERY_INVALID'});}
      invariant(input?.schemaVersion===1&&input.operationId===operationId&&input.role===role&&typeof input.text==='string'&&input.text===users[0].text&&Array.isArray(input.history)&&input.catalog&&Array.isArray(input.catalog.files),'AUTOTEST_DELIVERY_INVALID','Saved Autotests delivery has another role, operation or user request.');
      invariant(input.history.every(m=>m&&typeof m==='object'&&typeof m.role==='string')&&input.catalog.files.every(f=>f&&typeof f==='object'&&typeof f.relativePath==='string'&&f.relativePath.length<=4096),'AUTOTEST_DELIVERY_INVALID','Saved Autotests context records are invalid.');
      invariant(savedRevision(before)===savedRevision(await this.conversationReadonly(projectId,{signal}))&&this.paths(projectId).root===root,'CENTER_READ_CHANGED','Native Autotests conversation or root changed during delivery read.');
      await check();const final=await handle.stat(),finalNamed=await fs.stat(file);invariant(['dev','ino','size','mtimeMs','ctimeMs'].every(k=>initial[k]===final[k]&&final[k]===finalNamed[k])&&this.paths(projectId).root===root,'CENTER_READ_CHANGED','Native Autotests delivery changed during owner readback.');signal?.throwIfAborted();
      return {operationId,role,threadId,turnId,sha256:hash,hashVerified:true,byteLength:bytes.length,input,sourceRevision:savedRevision([String(projectId),root,operationId,threadId,turnId,savedRevision(before),hash]),source:'saved-native-autotests-delivery',fullIssuedInstructionsCaptured:false,currentSourceVerified:false};
    }finally{await handle.close();}
  }
  async runsReadonly(projectId,{afterId=null,limit=30,maxEntries=5000,signal}={}){
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>10000)throw new TypeError('Invalid autotest page budget.');
    if(afterId!==null)this.runPath(projectId,afterId);
    const paths=this.paths(projectId),names=[],issues=[];let handle,limited=false;
    try{for(const target of [paths.root,paths.runs])if((await fs.lstat(target)).isSymbolicLink())throw new Error('Linked autotest store is unavailable.');handle=await fs.opendir(paths.runs);}catch(error){if(error.code==='ENOENT')return {records:[],nextCursor:null,coverage:{complete:true,storeAbsent:true}};throw error;}
    try{let entry,scanned=0;while((entry=await handle.read())){signal?.throwIfAborted();if(++scanned>maxEntries){limited=true;break;}if(entry.isSymbolicLink()){issues.push({code:'AUTOTEST_RUN_LINK'});continue;}if(entry.isDirectory()&&/^[a-zA-Z0-9_-]{1,128}$/.test(entry.name))names.push(entry.name);}}finally{await handle.close();}
    const available=names.sort().filter(name=>afterId===null||name>afterId),records=[];
    for(const runId of available.slice(0,limit)){signal?.throwIfAborted();try{const run=await this.runReadonly(projectId,runId,{signal});if(!run)throw new Error('Listed run is absent.');records.push({projectId:run.projectId,runId:run.runId,...(run.queueAttemptId?{attemptId:run.queueAttemptId}:{}),status:run.status,revision:run.revision,overviewBrief:autotestOverviewBrief(run),createdAt:run.createdAt,updatedAt:run.updatedAt,startedAt:run.startedAt,finishedAt:run.finishedAt,currentPath:run.currentPath,summary:run.summary,testSummary:run.testSummary,title:run.title||null});}catch(error){if(signal?.aborted)throw error;issues.push({runId,code:'AUTOTEST_RUN_UNAVAILABLE'});}}
    return {records,nextCursor:!limited&&available.length>limit?available[limit-1]:null,coverage:{complete:!limited&&!issues.length,directoryLimited:limited,issues}};
  }
  async run(projectId,runId){return new AtomicJsonStore({filePath:this.runPath(projectId,runId)}).read(null);}
  attemptPath(projectId,runId,attemptId){const id=String(attemptId||"");if(!/^[a-zA-Z0-9_-]{1,128}$/u.test(id))throw Object.assign(new Error("Недопустимый идентификатор попытки."),{code:"AUTOTEST_ATTEMPT_ID_INVALID"});return path.join(path.dirname(this.runPath(projectId,runId)),"attempts",id+".json");}
  async attempt(projectId,runId,attemptId){return new AtomicJsonStore({filePath:this.attemptPath(projectId,runId,attemptId)}).read(null);}
  async archiveAttempt(projectId,run){
    const store=new AtomicJsonStore({filePath:this.attemptPath(projectId,run.runId,run.queueAttemptId)}),saved=await store.read(null);
    if(saved){if(JSON.stringify(saved)!==JSON.stringify(run))throw Object.assign(new Error("Сохранённый итог попытки изменился."),{code:"AUTOTEST_ATTEMPT_CONFLICT"});return saved;}
    await store.write(run);return run;
  }
  serial(map,key,action){const operation=(map.get(key)||Promise.resolve()).catch(()=>{}).then(action).finally(()=>{if(map.get(key)===operation)map.delete(key);});map.set(key,operation);return operation;}
  commitRun(projectId,runId,update,{assertCurrent,bounded=true,skipUnchanged=false}={}){return this.serial(this.runSerial,JSON.stringify([projectId,runId]),async()=>{assertCurrent?.();const previous=await (bounded?this.runReadonly(projectId,runId):this.run(projectId,runId)),next=await update(previous);assertCurrent?.();if(!next||next.projectId!==String(projectId)||next.runId!==runId)throw Object.assign(Error('Native Autotests run identity changed.'),{code:'TARGET_MISMATCH'});if(skipUnchanged&&next===previous)return previous;await fs.mkdir(path.dirname(this.runPath(projectId,runId)),{recursive:true});next.revision=Number(previous?.revision||0)+1;next.updatedAt=new Date().toISOString();await new AtomicJsonStore({filePath:this.runPath(projectId,runId)}).write(next,{assertCurrent});return next;});}
  async writeRun(projectId,value,{assertCurrent}={}){
    let submitted;
    const written=await this.commitRun(projectId,value.runId,previous=>{
      submitted=structuredClone(value);const next=structuredClone(submitted);
      // A delayed test progress save cannot restore an older general intent.
      if(previous?.generalExecutionControl&&previous.queueAttemptId===next.queueAttemptId&&((previous.generalExecutionControl.revision||0)>(next.generalExecutionControl?.revision||0)||previous.generalExecutionControl.revision===next.generalExecutionControl?.revision&&previous.revision>next.revision)){
        for(const key of ['generalExecutionControl','generalExecutionReceipts','executionStopProofRequired','pauseRequested','userPaused'])next[key]=structuredClone(previous[key]);
        if(previous.executionStopProofRequired)next.pauseRequested=true;
      }
      return next;
    },{assertCurrent,bounded:false});
    // The live worker and a pause command share this object. An atomic disk
    // write may finish after either one has already advanced it. Copy back
    // only fields which still match the submitted value, preserving the newer
    // live progress/control for its following serialized commit.
    const {isDeepStrictEqual}=require('node:util');
    for(const key of Object.keys(written))if(isDeepStrictEqual(value[key],submitted[key]))value[key]=written[key];
    value.revision=Math.max(Number(value.revision)||0,Number(written.revision)||0);
    return value;
  }
  async executionContextReadonly(projectId,options={}){
    const saved=await this.#readPassive(projectId,path.join(this.paths(projectId).root,'execution-context.json'),{...options,maxBytes:16384});if(!saved)return null;
    if(saved.schemaVersion!==1||saved.projectId!==String(projectId)||!Number.isSafeInteger(saved.revision)||saved.revision<1||!saved.reference||!['runId','attemptId','commandId','codeRoot'].every(key=>typeof saved.reference[key]==='string'&&saved.reference[key]))throw Object.assign(Error('Native Autotests execution context is invalid.'),{code:'TARGET_MISMATCH'});this.runPath(projectId,saved.reference.runId);this.attemptPath(projectId,saved.reference.runId,saved.reference.attemptId);return saved;
  }
  recordExecutionContext(projectId,run){return this.serial(this.executionSerial,String(projectId),async()=>{
    const saved=await this.runReadonly(projectId,run.runId);if(!saved||saved.queueManaged!==true||saved.queueAttemptId!==run.queueAttemptId||saved.acceptedCodeRoot!==run.acceptedCodeRoot)throw Object.assign(Error('Native Autotests start binding changed.'),{code:'TARGET_MISMATCH'});
    const reference={runId:run.runId,attemptId:run.queueAttemptId,commandId:run.queueAttemptCommandId||run.queueCommandId,codeRoot:run.acceptedCodeRoot},previous=await this.executionContextReadonly(projectId);if(previous&&JSON.stringify(previous.reference)===JSON.stringify(reference))return previous;
    if(previous?.revision===Number.MAX_SAFE_INTEGER)throw Object.assign(Error('Execution revision exhausted.'),{code:'TARGET_MISMATCH'});const next={schemaVersion:1,projectId:String(projectId),revision:(previous?.revision||0)+1,reference};await new AtomicJsonStore({filePath:path.join(this.paths(projectId).root,'execution-context.json')}).write(next);return next;
  });}
  async runs(projectId,limit=50){
    const p=await this.ensure(projectId),entries=await fs.readdir(p.runs,{withFileTypes:true}),items=[],warnings=[];
    for(const entry of entries){if(!entry.isDirectory()||entry.isSymbolicLink())continue;
      try{const value=await this.run(projectId,entry.name);if(value&&String(value.projectId)===String(projectId))items.push(value);else warnings.push(`Не прочитан запуск ${entry.name}`);}
      catch(cause){warnings.push(`Запуск ${entry.name}: ${cause.message}`);}
    }
    const result=items.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))).slice(0,limit);result.warnings=warnings;return result;
  }
  async conversation(projectId){const p=await this.ensure(projectId);return new AtomicJsonStore({filePath:p.conversation}).read({schemaVersion:1,revision:0,messages:[],attachments:[]});}
  async writeConversation(projectId,value){const p=await this.ensure(projectId),next={...value,schemaVersion:1,revision:Number(value.revision||0)+1};await new AtomicJsonStore({filePath:p.conversation}).write(next);return next;}
  updateConversation(projectId,updater){const id=String(projectId),previous=this.conversationSerial.get(id)||Promise.resolve();const operation=previous.catch(()=>{}).then(async()=>{const current=await this.conversation(id);return this.writeConversation(id,await updater(current));}).finally(()=>{if(this.conversationSerial.get(id)===operation)this.conversationSerial.delete(id);});this.conversationSerial.set(id,operation);return operation;}
}

module.exports={ProjectAutotestsStore,defaultSettings};
