"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");
const {AtomicJsonStore}=require("../multi-project/atomic-json-store");
const {parseLines,corruptError,repairTail}=require("./jsonl-stream");
const {readNativeBytes}=require('../multi-project/bounded-file-read');
const {ROLE_KEYS}=require('./constants');

const clone=value=>JSON.parse(JSON.stringify(value));
const now=()=>new Date().toISOString();

class ProjectCleanupStore{
  constructor({rootForProject}={}){if(typeof rootForProject!=="function")throw new Error("ProjectCleanupStore requires rootForProject().");this.rootForProject=rootForProject;this.serial=new Map();this.streamWarnings=new Map();}
  projectPaths(projectId){const root=path.resolve(this.rootForProject(String(projectId)));return {root,index:path.join(root,"index.json"),sessions:path.join(root,"sessions")};}
  async #readPassive(projectId,file,options={}){
    const root=this.projectPaths(projectId).root,relative=path.relative(root,file);if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Cleanup passive source escaped its native root.');
    const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink())throw new Error('Linked cleanup source is unavailable.');}catch(error){if(error.code!=='ENOENT')throw error;}}};
    await check();const value=await new AtomicJsonStore({filePath:file}).readBounded(null,options);await check();return value;
  }
  async preferencesReadonly(projectId,options={}){
    const {ToolPreferencesStore}=require('../multi-project/tool-preferences-store'),{normalizeSettings}=require('./constants');
    return new ToolPreferencesStore({rootForProject:id=>this.projectPaths(id).root,normalize:value=>normalizeSettings({autoContinue:false,...value}),allowedKeys:[]}).readReadonly(projectId,options);
  }
  async overviewReadonly(projectId,options={}){
    const value=await this.#readPassive(projectId,this.projectPaths(projectId).index,options);
    if(value&&(value.schemaVersion!==1||value.projectId!==String(projectId)||!Array.isArray(value.sessions)))throw new Error('Cleanup index identity or schema is invalid.');return value;
  }
  async readStateReadonly(projectId,sessionId,options={}){
    if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(String(sessionId||'')))throw new Error('Invalid cleanup session identity.');
    const value=await this.#readPassive(projectId,this.sessionPaths(projectId,sessionId).state,options);
    if(value&&(value.projectId!==String(projectId)||value.sessionId!==String(sessionId)||![1,2].includes(value.schemaVersion)))throw new Error('Cleanup session identity or schema is invalid.');return value;
  }
  async readDocumentReadonly(projectId,sessionId,name,options={}){
    if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(String(sessionId||''))||!['settings','buildContract','verificationPlan','finalReceipt'].includes(name))throw new Error('Invalid native cleanup document identity.');
    const value=await this.#readPassive(projectId,this.sessionPaths(projectId,sessionId)[name],options);
    if(value&&(typeof value!=='object'||Array.isArray(value)||value.projectId!==undefined&&value.projectId!==String(projectId)||value.sessionId!==undefined&&value.sessionId!==String(sessionId)))throw new Error('Native cleanup document belongs to another subject.');return value;
  }
  async fileVersionReadonly(projectId,sessionId,{reference,expectedDocumentHash,documentRef,signal}={}){
    const fail=(code,message)=>{throw Object.assign(Error(message),{code});},match=typeof reference==='string'&&reference.match(/^cleanup-file:([a-f0-9]{64}):(0|[1-9][0-9]{0,5}):(before|after)$/);
    if(!match)fail('TARGET_MISMATCH','Exact native cleanup file reference is required.');
    const {savedRevision}=require('../multi-project/control-center-read-utils'),receipt=await this.readDocumentReadonly(projectId,sessionId,'finalReceipt',{signal}),revision=savedRevision(receipt);
    if(revision!=='sha256:'+match[1])fail('CENTER_READ_CHANGED','Native cleanup file receipt changed.');
    const row=receipt?.changes?.[Number(match[2])],side=match[3],hash=row?.[side+'Hash'];
    if(!row||typeof row.path!=='string'||row.path!==documentRef||typeof hash!=='string'||!/^sha256:[a-f0-9]{64}$/.test(hash)||hash!==expectedDocumentHash)fail('TARGET_MISMATCH','Native cleanup file path/version/hash changed or was not retained.');
    const digest=hash.slice(7),root=this.projectPaths(projectId).root,file=path.join(this.sessionPaths(projectId,sessionId).blobs,digest.slice(0,2),digest),relative=path.relative(root,file);
    const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);const st=await fs.lstat(current);if(st.isSymbolicLink())fail('CLEANUP_FILE_LINKED','Linked native cleanup blob is unavailable.');}return fs.stat(file);};
    let handle;try{
      signal?.throwIfAborted();const named=await check();handle=await fs.open(file,'r');const before=await handle.stat(),same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
      if(!before.isFile()||!same(named,before))fail('CENTER_READ_CHANGED','Native cleanup blob identity changed.');
      if(before.size>1024*1024)fail('READ_LIMIT','Saved cleanup text exceeds1MiB.');
      const bytes=await require('../multi-project/bounded-file-read').readBoundedBuffer(handle,{maxBytes:1024*1024,signal});
      if(!same(before,await handle.stat())||!same(before,await check()))fail('CENTER_READ_CHANGED','Native cleanup blob changed during read.');
      if('sha256:'+crypto.createHash('sha256').update(bytes).digest('hex')!==hash)fail('CLEANUP_FILE_HASH_CHANGED','Saved cleanup bytes do not match their native receipt.');
      let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{fail('CLEANUP_FILE_NOT_TEXT','Saved cleanup bytes are not valid UTF8.');}if(text.includes('\0'))fail('CLEANUP_FILE_NOT_TEXT','Saved cleanup file is not text.');
      if(revision!==savedRevision(await this.readDocumentReadonly(projectId,sessionId,'finalReceipt',{signal})))fail('CENTER_READ_CHANGED','Native cleanup receipt changed during file read.');
      return {relativePath:row.path,side,text,byteLength:bytes.length,sha256:hash,matchesRecordedDigest:true,receiptRevision:revision,version:'saved-native-blob',currentFileVerified:false};
    }catch(error){if(error.code==='ENOENT')fail('CLEANUP_FILE_UNAVAILABLE','Native cleanup saved file bytes are not retained.');throw error;}finally{await handle?.close();}
  }
  async completedModelInputReadonly(projectId,sessionId,role,{signal}={}){
    if(!ROLE_KEYS.includes(role))throw Object.assign(Error('Invalid native cleanup role.'),{code:'TARGET_MISMATCH'});const state=await this.readStateReadonly(projectId,sessionId,{signal}),pointer=state?.modelTurns?.[role+':main'];if(!pointer?.completed||!pointer.threadId||!pointer.turnId||!/^[a-f0-9]{64}$/.test(pointer.inputHash||''))return null;
    const rootKey=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
    const digest=crypto.createHash('sha256').update(JSON.stringify([role,pointer.inputHash])).digest('hex'),checkpoint=await this.#readPassive(projectId,path.join(this.sessionPaths(projectId,sessionId).root,'model-dispatch',digest+'.json'),{signal,maxBytes:2*1024*1024});
    if(!checkpoint||checkpoint.state!=='completed'||checkpoint.projectId!==String(projectId)||checkpoint.sessionId!==String(sessionId)||checkpoint.role!==role||checkpoint.inputHash!==pointer.inputHash||typeof checkpoint.sourceRoot!=='string'||typeof checkpoint.targetRoot!=='string'||rootKey(checkpoint.sourceRoot)!==rootKey(state.projectRoot)||rootKey(checkpoint.targetRoot)!==rootKey(state.targetRoot)||checkpoint.threadId!==pointer.threadId||checkpoint.turnId!==pointer.turnId||checkpoint.turn?.threadId!==pointer.threadId||checkpoint.turn?.turnId!==pointer.turnId)throw Object.assign(Error('Native cleanup completed checkpoint subject changed.'),{code:'TARGET_MISMATCH'});
    const turn={...checkpoint.turn,role,inputHash:pointer.inputHash,completed:true,model:checkpoint.turn.modelId??null,reasoningEffort:checkpoint.turn.reasoningEffort??null};return {input:await this.readTurnInputReadonly(projectId,sessionId,turn,{signal}),acceptedOutput:clone(pointer.output??null)};
  }
  async readTurnInputReadonly(projectId,sessionId,turn,{signal}={}){
    const fail=(code,message)=>{throw Object.assign(Error(message),{code});},delivery=turn?.instructionDelivery;
    if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(String(sessionId||''))||!ROLE_KEYS.includes(turn?.role)||turn.completed!==true||typeof turn.threadId!=='string'||!turn.threadId||typeof turn.turnId!=='string'||!turn.turnId||delivery?.ownerKind!=='project-cleanup'||delivery.ownerId!==String(sessionId)||delivery.role!==turn.role)fail('TARGET_MISMATCH','Native cleanup delivery belongs to another role/session/turn.');
    const attachments=delivery.attachments;if(!Array.isArray(attachments)||attachments.length<1||attachments.length>13)fail('CLEANUP_TURN_INPUT_UNAVAILABLE','Exact native cleanup input attachment was not recorded.');
    const attachment=attachments[0],pattern=new RegExp('^'+turn.role+'-[0-9]{10,16}-[a-f0-9-]{36}\\.json$','i');
    if(typeof attachment.name!=='string'||!pattern.test(attachment.name)||typeof attachment.sha256!=='string'||!/^sha256:[a-f0-9]{64}$/.test(attachment.sha256))fail('TARGET_MISMATCH','Native cleanup input name/hash is invalid.');
    const file=path.join(this.sessionPaths(projectId,sessionId).deliveries,attachment.name),source=await this.#readPassive(projectId,file,{signal,maxBytes:2*1024*1024,withSource:true});
    if(!source)fail('CLEANUP_TURN_INPUT_UNAVAILABLE','Native cleanup input bytes are missing.');
    if(source.sha256!==attachment.sha256)fail('CLEANUP_TURN_INPUT_CHANGED','Native cleanup input does not match its recorded delivery hash.');
    const payload=source.value;if(!payload||payload.schemaVersion!==1||payload.role!==turn.role||payload.sessionId!==String(sessionId))fail('TARGET_MISMATCH','Native cleanup input payload belongs to another assignment.');
    const materials=payload.materials||[];
    if(!Array.isArray(materials)||materials.length>12||(materials.length||attachments.length>1)&&turn.role!=='cleanupAdvisor'||!require('../project-workflow/project-chat-materials').matchesChatMaterialReceipt(materials,[{materials:payload.materialHistory||[]},...(payload.history||[])],attachments.slice(1)))fail('TARGET_MISMATCH','Native cleanup material delivery differs from the saved assignment.');
    const issuedInput=require('../codex/issued-input-receipt').verifiedIssuedInput(turn.issuedInput,{ownerKind:'project-cleanup',ownerId:String(sessionId),role:turn.role,threadId:turn.threadId,turnId:turn.turnId,delivery});
    return {role:turn.role,threadId:turn.threadId,turnId:turn.turnId,inputHash:turn.inputHash??null,attachment:{name:attachment.name,sha256:source.sha256,byteLength:source.bytes,matchesRecordedHash:true},payload,requestedProfile:turn.requestedProfile??null,model:turn.model??null,reasoningEffort:turn.reasoningEffort??null,developerInstructionHash:delivery.developerInstructionHash??null,issuedInput,fullPromptCaptured:issuedInput.available===true,fullPromptScope:'native-issued-bootstrap-and-turn-start-input-only'};
  }
  async streamPageReadonly(projectId,sessionId,stream,{signal,maxBytes=2*1024*1024,role=null,threadId=null,turnId=null,cursor=null,limit=30}={}){
    if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(String(sessionId||''))||!['journal','candidates','decisions','impact','advisor','modelHistory'].includes(stream)||role!==null&&(stream!=='modelHistory'||!ROLE_KEYS.includes(role)))throw new Error('Invalid native cleanup stream.');
    for(const value of [threadId,turnId])if(value!==null&&(stream!=='modelHistory'||typeof value!=='string'||!value||value.length>250||/[\r\n\0]/u.test(value)))throw Object.assign(Error('Invalid native cleanup turn selection.'),{code:'TARGET_MISMATCH'});
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>2*1024*1024)throw Object.assign(Error('Invalid native cleanup page budget.'),{code:'READ_LIMIT'});
    const paths=this.sessionPaths(projectId,sessionId),file=['advisor','modelHistory'].includes(stream)?path.join(paths.root,stream==='advisor'?'advisor.jsonl':'model-history.jsonl'):paths[stream],root=this.projectPaths(projectId).root,relative=path.relative(root,file),key=value=>process.platform==='win32'?value.toLowerCase():value;
    let handle;const check=async()=>{const base=await fs.realpath(root);let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);if((await fs.lstat(current)).isSymbolicLink()||key(await fs.realpath(current))!==key(path.resolve(base,path.relative(root,current))))throw new Error('Native cleanup stream is linked.');}};
    try{signal?.throwIfAborted();await check();handle=await fs.open(file,'r');}catch(error){if(error.code==='ENOENT'&&!cursor)return {items:[],cursor:null,total:null,coverage:{complete:false,code:'CLEANUP_STREAM_NOT_RECORDED'}};throw error;}
    try{const before=await handle.stat(),scope=crypto.createHash('sha256').update(JSON.stringify([key(await fs.realpath(root)),String(projectId),String(sessionId),stream,role,threadId,turnId])).digest('hex'),sourceRevision='sha256:'+crypto.createHash('sha256').update(scope).update(JSON.stringify(['dev','ino','size','mtimeMs','ctimeMs'].map(field=>before[field]))).digest('hex');
      if(cursor!==null&&(!cursor||cursor.revision!==sourceRevision||cursor.scope!==scope||!Number.isSafeInteger(cursor.offset)||cursor.offset<1||cursor.offset>=before.size||!Number.isSafeInteger(cursor.lastSequence)||cursor.lastSequence<0))throw Object.assign(Error('Native cleanup page changed or belongs to another stream.'),{code:'CENTER_READ_CHANGED'});
      const start=cursor?.offset??0,items=[];let position=start,consumed=start,bytesRead=0,lastSequence=cursor?.lastSequence??0,pending=Buffer.alloc(0);
      while(position<before.size&&items.length<limit&&bytesRead<maxBytes){
        signal?.throwIfAborted();const buffer=Buffer.alloc(Math.min(65536,before.size-position,maxBytes-bytesRead)),read=await readNativeBytes(handle,buffer,0,buffer.length,position);if(!read.bytesRead)throw Object.assign(Error('Native cleanup stream changed during read.'),{code:'CENTER_READ_CHANGED'});position+=read.bytesRead;bytesRead+=read.bytesRead;pending=Buffer.concat([pending,buffer.subarray(0,read.bytesRead)]);
        let newline;
        while(items.length<limit&&(newline=pending.indexOf(10))>=0){
          const line=pending.subarray(0,newline+1);new TextDecoder('utf-8',{fatal:true}).decode(line);const parsed=parseLines(line,{offset:consumed});if(parsed.corruption)throw corruptError(parsed.corruption);consumed+=line.length;pending=pending.subarray(line.length);
          for(const item of parsed.records){if(item.sessionId!==String(sessionId)||item.projectId!==undefined&&item.projectId!==String(projectId)||item.schemaVersion!==1||!Number.isSafeInteger(item.sequence)||item.sequence<=lastSequence)throw new Error('Native cleanup stream identity/sequence is invalid.');if(stream==='modelHistory'&&(item.type!=='MODEL_TURN'||!ROLE_KEYS.includes(item.role)))throw new Error('Native cleanup model history has an invalid role record.');lastSequence=item.sequence;if((role===null||item.role===role)&&(threadId===null||item.threadId===threadId)&&(turnId===null||item.turnId===turnId))items.push(item);}
        }
      }
      if(items.length<limit&&position===before.size&&pending.length)throw Object.assign(Error('Native cleanup stream has an incomplete final line.'),{code:'CLEANUP_STREAM_CORRUPT'});
      if(consumed===start&&position<before.size)throw Object.assign(Error('Native cleanup record exceeds this page byte budget.'),{code:'READ_LIMIT'});
      const after=await handle.stat(),named=await fs.stat(file);await check();signal?.throwIfAborted();
      if(['dev','ino','size','mtimeMs','ctimeMs'].some(field=>before[field]!==after[field]||after[field]!==named[field]))throw Object.assign(new Error('Native cleanup stream changed.'),{code:'CENTER_READ_CHANGED'});
      // A cursor is a byte position in the unchanged native file. Unread rows
      // are not parsed/counted, and reads never update warnings or repair tails.
      const more=consumed<before.size,complete=start===0&&!more;return {items,cursor:more?{revision:sourceRevision,scope,offset:consumed,lastSequence}:null,total:complete?items.length:null,sourceRevision,readBytes:bytesRead,coverage:{complete,...(!complete?{code:'CLEANUP_STREAM_PAGE_ONLY'}:{})}};
    }finally{await handle.close();}
  }
  sessionPaths(projectId,sessionId){const project=this.projectPaths(projectId),root=path.join(project.sessions,String(sessionId));return {...project,root,state:path.join(root,"state.json"),settings:path.join(root,"settings.json"),brief:path.join(root,"CLEANUP_BRIEF.md"),buildContract:path.join(root,"build-contract.json"),candidates:path.join(root,"candidates.jsonl"),decisions:path.join(root,"decisions.jsonl"),impact:path.join(root,"impact-map.jsonl"),verificationPlan:path.join(root,"verification-plan.json"),finalReceipt:path.join(root,"final-receipt.json"),batches:path.join(root,"batches"),journal:path.join(root,"journal","events.jsonl"),logs:path.join(root,"logs"),blobs:path.join(root,"blobs"),deliveries:path.join(root,"deliveries"),workspace:path.join(root,"workspace"),baseline:path.join(root,"baseline")};}
  async overview(projectId){const paths=this.projectPaths(projectId),value=await new AtomicJsonStore({filePath:paths.index}).read({schemaVersion:1,projectId:String(projectId),revision:0,sessions:[]});return clone(value);}
  async writeOverview(projectId,updater,{assertCurrent}={}){return this.#serialize(`index:${projectId}`,async()=>{const paths=this.projectPaths(projectId),store=new AtomicJsonStore({filePath:paths.index}),current=await store.read({schemaVersion:1,projectId:String(projectId),revision:0,sessions:[]}),draft=clone(current);await updater(draft);draft.revision=Number(current.revision)+1;draft.updatedAt=now();await store.write(draft,{assertCurrent});return clone(draft);});}
  async readState(projectId,sessionId){return clone(await new AtomicJsonStore({filePath:this.sessionPaths(projectId,sessionId).state}).read(null));}
  async writeState(projectId,sessionId,updater,{expectedRevision=null,assertCurrent}={}){return this.#serialize(`session:${projectId}:${sessionId}`,async()=>{const paths=this.sessionPaths(projectId,sessionId),store=new AtomicJsonStore({filePath:paths.state}),current=await store.read(null);if(!current)throw Object.assign(new Error("Сессия очистки не найдена."),{code:"CLEANUP_SESSION_NOT_FOUND"});if(expectedRevision!==null&&Number(expectedRevision)!==Number(current.revision))throw Object.assign(new Error("Состояние очистки уже изменилось."),{code:"STALE_REVISION"});const draft=clone(current);await updater(draft,paths);draft.revision=Number(current.revision)+1;draft.updatedAt=now();await store.write(draft,{assertCurrent});return clone(draft);});}
  async settlePauseBoundary(projectId,sessionId){return this.#serialize(`session:${projectId}:${sessionId}`,async()=>{
    const store=new AtomicJsonStore({filePath:this.sessionPaths(projectId,sessionId).state}),current=await store.read(null);
    if(!current||current.projectId!==String(projectId)||current.sessionId!==String(sessionId))throw Object.assign(Error('Сессия границы очистки изменилась.'),{code:'TARGET_MISMATCH'});
    // Re-read desired flags inside the same native state commit. A boundary
    // observed before Continue cannot publish a delayed old PAUSED afterward.
    if(!current.pauseRequested&&!current.stopRequested)return {paused:false,state:clone(current)};
    const next={...current,status:current.stopRequested?'STOPPED':'PAUSED',activeOperation:null,revision:Number(current.revision)+1,updatedAt:now()};
    await store.write(next);return {paused:true,state:clone(next)};
  });}
  async commitExecutionControl(projectId,sessionId,request,{beforeCommit,sourceQueueRevision,centerBinding=null}={}){return this.#serialize(`session:${projectId}:${sessionId}`,async()=>{
    const policy=require('./execution-control');policy.validate(request);const file=this.sessionPaths(projectId,sessionId).state;
    const current=await this.#readPassive(projectId,file,{maxBytes:4*1024*1024});
    if(!current||current.projectId!==String(projectId)||current.sessionId!==String(sessionId))throw Object.assign(Error('Сессия управления очисткой изменилась.'),{code:'TARGET_MISMATCH'});
    const result=policy.apply(current,request);
    if(centerBinding){const revision=require('../multi-project/control-center-read-utils').savedRevision;if(result.replayed&&revision(result.receipt.centerBinding)!==revision(centerBinding))throw Object.assign(Error('Native Center binding differs from accepted intent.'),{code:'EXECUTION_CONTROL_CONFLICT'});if(!result.replayed){result.receipt.centerBinding=structuredClone(centerBinding);result.state.generalExecutionReceipts=require('../multi-project/bounded-control-receipts').retainNativeControlReceipts(result.state.generalExecutionReceipts);}}
    if(result.replayed)return {receipt:result.receipt,replayed:true};
    await beforeCommit?.();if(sourceQueueRevision){const revision=sourceQueueRevision();if(!Number.isSafeInteger(revision)||revision<0)throw Error('Invalid native queue control revision.');result.receipt.sourceQueueRevision=revision;result.state.generalExecutionControl.sourceQueueRevision=revision;}result.state.generalExecutionReceipts=require('../multi-project/bounded-control-receipts').retainNativeControlReceipts(result.state.generalExecutionReceipts);const next={...result.state,revision:current.revision+1,updatedAt:now()};await new AtomicJsonStore({filePath:file}).write(next);
    return {receipt:result.receipt,replayed:false};
  });}
  async confirmExecutionResume(projectId,sessionId,{revision,commandId,beforeCommit}={}){return this.#serialize(`session:${projectId}:${sessionId}`,async()=>{
    const file=this.sessionPaths(projectId,sessionId).state,current=await this.#readPassive(projectId,file,{maxBytes:4*1024*1024});
    if(typeof beforeCommit!=='function')throw Object.assign(Error('Продолжение требует доказанной остановки native владельцев.'),{code:'NATIVE_STOP_UNCONFIRMED'});
    if(current?.projectId!==String(projectId)||current.sessionId!==String(sessionId)||current.generalExecutionControl?.revision!==revision||current.generalExecutionControl.commandId!==commandId||current.generalExecutionControl.action!=='CONTINUE'||current.accountSwitchPending)throw Object.assign(Error('Продолжение очистки заменено новым намерением.'),{code:'EXECUTION_CONTROL_CONFLICT'});
    await beforeCommit?.();
    const next={...current,executionStopProofRequired:false,pauseRequested:false,stopRequested:false,revision:current.revision+1,updatedAt:now()};await new AtomicJsonStore({filePath:file}).write(next);return next;
  });}
  async create({projectId,sessionId,projectRoot=null,targetRoot=null,sourceRoot=null,settings,title},{assertCurrent,assistantCreation=null,brief="",captureInstructions}={}){
    return this.#serialize(`session:${projectId}:${sessionId}`,async()=>{
      const effectiveTarget=targetRoot||sourceRoot,effectiveProject=projectRoot||effectiveTarget;
      if(!effectiveTarget)throw Object.assign(new Error("Не задана область очистки."),{code:"CLEANUP_TARGET_REQUIRED"});
      const paths=this.sessionPaths(projectId,sessionId),existing=assistantCreation?await this.readStateReadonly(projectId,sessionId,{maxBytes:4*1024*1024}):null;
      if(existing){
        if(!require("node:util").isDeepStrictEqual(existing.assistantCreation,assistantCreation)||existing.assistantBrief!==String(brief)||path.resolve(existing.projectRoot)!==path.resolve(effectiveProject)||path.resolve(existing.targetRoot)!==path.resolve(effectiveTarget))throw Object.assign(Error("Сохранённая очистка относится к другой подготовке."),{code:"CLEANUP_CREATION_CONFLICT"});
        assertCurrent?.();const index=await this.overviewReadonly(projectId,{maxBytes:1024*1024});
        if(!index?.sessions.some(row=>row.sessionId===sessionId))await this.writeOverview(projectId,draft=>{if(!draft.sessions.some(s=>s.sessionId===sessionId))draft.sessions.unshift({sessionId,title:existing.title,status:existing.status,createdAt:existing.createdAt,updatedAt:existing.updatedAt,summary:existing.summary});},{assertCurrent});
        return existing;
      }
      const instructionSet=captureInstructions?.();
      const settingsDocument={schemaVersion:2,revision:1,settings};
      if(assistantCreation){
        const saved=await this.readDocumentReadonly(projectId,sessionId,"settings",{maxBytes:256*1024});
        if(saved&&JSON.stringify(saved)!==JSON.stringify(settingsDocument))throw Object.assign(Error("Начальные настройки очистки уже отличаются."),{code:"CLEANUP_CREATION_CONFLICT"});
      }
      await Promise.all([paths.root,paths.batches,paths.logs,paths.blobs,paths.deliveries,path.dirname(paths.journal)].map(value=>fs.mkdir(value,{recursive:true})));
      const createdAt=now(),state={schemaVersion:2,projectId:String(projectId),sessionId:String(sessionId),title:String(title||"Очистка проекта"),projectRoot:path.resolve(effectiveProject),targetRoot:path.resolve(effectiveTarget),status:"ANALYZING",phase:"analysis",revision:0,settingsRevision:1,activeOperation:null,pauseRequested:false,stopRequested:false,workspaceGeneration:0,sourceAnchor:null,summary:{found:0,admitted:0,removed:0,returned:0,deferred:0,errors:0},createdAt,updatedAt:createdAt,completedAt:null,lastError:null,...(assistantCreation?{assistantCreation:clone(assistantCreation),assistantBrief:String(brief)}:{})};
      if(instructionSet)Object.assign(state,{instructionSet,instructionSetHash:instructionSet.hash});
      await new AtomicJsonStore({filePath:paths.settings}).write(settingsDocument,{assertCurrent});
      await new AtomicJsonStore({filePath:paths.state}).write(state,{assertCurrent});
      assertCurrent?.();await fs.writeFile(paths.brief,"# Очистка проекта\n\n"+(assistantCreation?String(brief)+"\n":""),{encoding:"utf8",flag:"wx"}).catch(error=>{if(error.code!=="EEXIST")throw error;});
      await this.append(projectId,sessionId,"journal",{type:"SESSION_CREATED",status:"ANALYZING",projectRoot:state.projectRoot,targetRoot:state.targetRoot,createdAt});
      await this.writeOverview(projectId,draft=>{if(!draft.sessions.some(s=>s.sessionId===sessionId))draft.sessions.unshift({sessionId,title:state.title,status:state.status,createdAt,updatedAt:createdAt,summary:state.summary});},{assertCurrent});return clone(state);
    });
  }
  async settingsDocument(projectId,sessionId,{legacyRevision=null}={}){const value=await new AtomicJsonStore({filePath:this.sessionPaths(projectId,sessionId).settings}).read(null);if(!value)return null;if(value.schemaVersion===2&&value.settings)return clone(value);const stateRevision=legacyRevision??(await this.readState(projectId,sessionId))?.settingsRevision;return {schemaVersion:2,revision:Number(stateRevision)||1,settings:clone(value)};}
  async settings(projectId,sessionId){return (await this.settingsDocument(projectId,sessionId))?.settings||null;}
  async reconcileSettingsRevision(projectId,sessionId){return this.#serialize(`session:${projectId}:${sessionId}`,async()=>{const paths=this.sessionPaths(projectId,sessionId),stateStore=new AtomicJsonStore({filePath:paths.state}),state=await stateStore.read(null);if(!state)return null;const document=await this.settingsDocument(projectId,sessionId,{legacyRevision:state.settingsRevision});if(!document||state.settingsRevision===document.revision)return state;const next={...state,settingsRevision:document.revision,revision:Number(state.revision)+1,updatedAt:now()};await stateStore.write(next);return clone(next);});}
  async updateSessionSettings(projectId,sessionId,updater,{expectedStateRevision=null,canUpdate=()=>true}={}){
    return this.#serialize(`session:${projectId}:${sessionId}`,async()=>{
      const paths=this.sessionPaths(projectId,sessionId),stateStore=new AtomicJsonStore({filePath:paths.state}),settingsStore=new AtomicJsonStore({filePath:paths.settings});
      const state=await stateStore.read(null);if(!state)throw Object.assign(new Error("Сессия очистки не найдена."),{code:"CLEANUP_SESSION_NOT_FOUND"});
      if(expectedStateRevision!==null&&Number(expectedStateRevision)!==Number(state.revision))throw Object.assign(new Error("Состояние очистки уже изменилось."),{code:"STALE_REVISION"});
      if(!canUpdate(state))throw Object.assign(new Error("Настройки меняются после фактической остановки операции."),{code:"CLEANUP_SETTINGS_LOCKED"});
      const current=await this.settingsDocument(projectId,sessionId,{legacyRevision:state.settingsRevision}),settings=await updater(current?.settings||{});
      if(JSON.stringify(settings)===JSON.stringify(current?.settings))return {state,settings:current.settings,revision:current.revision};
      const revision=Number(current?.revision||0)+1;
      await settingsStore.write({schemaVersion:2,revision,settings});
      const next={...state,settingsRevision:revision,revision:Number(state.revision)+1,updatedAt:now()};
      let projectionError=null;try{await stateStore.write(next);}catch(error){projectionError=error;}
      return {state:projectionError?{...state,settingsRevision:revision}:next,settings,revision,projectionError};
    });
  }
  async writeJson(projectId,sessionId,name,value){const paths=this.sessionPaths(projectId,sessionId),target=paths[name]||path.join(paths.root,name);return new AtomicJsonStore({filePath:target}).write(value);}
  async readJson(projectId,sessionId,name,fallback=null){const paths=this.sessionPaths(projectId,sessionId),target=paths[name]||path.join(paths.root,name);return clone(await new AtomicJsonStore({filePath:target}).read(fallback));}
  async append(projectId,sessionId,stream,event){const paths=this.sessionPaths(projectId,sessionId),target=paths[stream]||path.join(paths.root,stream),key=`append:${target}`;return this.#serialize(key,async()=>{await fs.mkdir(path.dirname(target),{recursive:true});let sequence=0;try{const tail=await this.readTail(projectId,sessionId,stream,{limit:1,maxBytes:Infinity});if(tail.corruption){const repaired=await repairTail(target);if(repaired.records.length)sequence=Number(repaired.records.at(-1).sequence)||0;}else if(tail.records.length)sequence=Number(tail.records.at(-1).sequence)||0;}catch(error){if(error.code!=="ENOENT")throw error;}const record={schemaVersion:1,eventId:event.eventId||crypto.randomUUID(),sessionId:String(sessionId),sequence:sequence+1,timestamp:now(),...event};const handle=await fs.open(target,"a",0o600);try{const stat=await handle.stat();if(stat.size){const last=await fs.open(target,"r");try{const byte=Buffer.alloc(1);await last.read(byte,0,1,stat.size-1);if(byte[0]!==10)await handle.writeFile("\n","utf8");}finally{await last.close();}}await handle.writeFile(`${JSON.stringify(record)}\n`,`utf8`);await handle.sync();}finally{await handle.close();}return clone(record);});}
  warnings(projectId,sessionId){const prefix=this.sessionPaths(projectId,sessionId).root+path.sep;return [...this.streamWarnings].filter(([p])=>p.startsWith(prefix)).map(([p,warning])=>({...warning,stream:path.relative(this.sessionPaths(projectId,sessionId).root,p)}));}
  async readLines(projectId,sessionId,stream,{allowCorruption=false}={}){const paths=this.sessionPaths(projectId,sessionId),target=paths[stream]||path.join(paths.root,stream);try{const parsed=parseLines(await fs.readFile(target));if(parsed.corruption)this.streamWarnings.set(target,parsed.corruption);else this.streamWarnings.delete(target);if(parsed.corruption&&!allowCorruption)throw corruptError(parsed.corruption);return parsed.records;}catch(error){if(error.code==="ENOENT")return [];throw error;}}
  async readTail(projectId,sessionId,stream,{limit=100,maxBytes=4*1024*1024}={}){
    const paths=this.sessionPaths(projectId,sessionId),target=paths[stream]||path.join(paths.root,stream);
    let handle;
    try{
      handle=await fs.open(target,"r");const stat=await handle.stat(),chunks=[];let position=stat.size,bytes=0,newlines=0;
      while(position>0&&newlines<=limit&&bytes<maxBytes){
        const size=Math.min(65536,position,maxBytes-bytes),buffer=Buffer.alloc(size);position-=size;
        const read=await handle.read(buffer,0,size,position),chunk=buffer.subarray(0,read.bytesRead);chunks.unshift(chunk);bytes+=read.bytesRead;
        for(const byte of chunk)if(byte===10)newlines++;
      }
      let body=Buffer.concat(chunks),offset=position;
      if(position>0){const start=body.indexOf(10);offset+=start<0?body.length:start+1;body=start<0?Buffer.alloc(0):body.subarray(start+1);}
      const parsed=parseLines(body,{offset});
      if(parsed.corruption)this.streamWarnings.set(target,parsed.corruption);else this.streamWarnings.delete(target);
      return {records:parsed.records.slice(-limit),limited:position>0||parsed.records.length>limit,corruption:parsed.corruption};
    }catch(error){if(error.code==="ENOENT")return {records:[],limited:false};throw error;}
    finally{await handle?.close();}
  }
  async syncIndex(projectId,state){return this.writeOverview(projectId,async draft=>{const current=await this.readState(projectId,state.sessionId);if(!current||current.projectId!==String(projectId)||current.sessionId!==String(state.sessionId))throw Object.assign(Error('Сессия индекса очистки изменилась.'),{code:'TARGET_MISMATCH'});const item=draft.sessions.find(value=>value.sessionId===current.sessionId);if(item?.stateRevision>current.revision)return;const value={sessionId:current.sessionId,title:current.title,status:current.status,stateRevision:current.revision,createdAt:current.createdAt,updatedAt:current.updatedAt,completedAt:current.completedAt||null,summary:current.summary};if(item)Object.assign(item,value);else draft.sessions.unshift(value);});}
  #serialize(key,operation){const previous=this.serial.get(key)||Promise.resolve(),current=previous.catch(()=>{}).then(operation).finally(()=>{if(this.serial.get(key)===current)this.serial.delete(key);});this.serial.set(key,current);return current;}
}

module.exports={ProjectCleanupStore};
