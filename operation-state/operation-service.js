const {EventEmitter} = require("events");
const path=require('node:path'),crypto=require('node:crypto');
const {invariant}=require('../multi-project/errors'),{notifyObservers}=require('../multi-project/notify-observers');
function nativeStopCommand(projectRoot,input={}){
  const validId=(value,max=160)=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=max&&!/[\r\n\0]/u.test(value),ref=input.ownerRef;
  invariant(typeof projectRoot==='string'&&path.isAbsolute(projectRoot)&&validId(input.operationId)&&validId(input.attemptId)&&validId(input.commandId,200)&&ref&&Object.keys(ref).length===2&&validId(ref.jobId)&&['code-map-description','code-map-code-description'].includes(ref.jobType),'TARGET_MISMATCH','Exact native Code Map operation/attempt/owner is required.');
  invariant(Number.isSafeInteger(input.expectedRevision)&&input.expectedRevision>=0&&typeof input.binding==='string'&&/^[a-f0-9]{64}$/u.test(input.binding)&&(input.replayOnly===undefined||typeof input.replayOnly==='boolean'),'INVALID_OPERATION_CONTROL','Native control revision and captured host binding are required.');
  const sha=value=>crypto.createHash('sha256').update(value).digest('hex'),prefix='center-stop:'+sha(input.commandId)+':',fingerprint=sha(JSON.stringify([path.resolve(projectRoot).toLowerCase(),input.operationId,input.attemptId,ref.jobId,ref.jobType,input.expectedRevision,input.binding]));
  return {commandId:input.commandId,operationId:input.operationId,attemptId:input.attemptId,ownerRef:{jobId:ref.jobId,jobType:ref.jobType},expectedRevision:input.expectedRevision,replayOnly:input.replayOnly===true,prefix,event:{type:'stop-requested',sourceEventId:prefix+fingerprint,action:'Остановка карты кода из Центра управления'}};
}

const {isTerminal,reduceOperation} = require("./operation-domain");

class OperationStateService extends EventEmitter {
  constructor({store, projection, authorities = {}, clock = Date.now} = {}) {
    super(); this.store = store; this.projection = projection; this.authorities = authorities; this.clock = clock; this.observationFailures = new Map(); this.observationRuns = new Map();
  }
  changed(projectRoot, record) { this.emit("changed", {projectRoot, record}); return record; }
  async accepted(projectRoot, input) { return this.changed(projectRoot, await this.store.create(projectRoot, input)); }
  async event(projectRoot, operationId, event) {
    const result = this.store.applyWithResult
      ? await this.store.applyWithResult(projectRoot, operationId, event)
      : {record:await this.store.apply(projectRoot, operationId, event),changed:true};
    return result.changed ? this.changed(projectRoot,result.record) : result.record;
  }
  async activity(projectRoot, operationId, signal) {
    const result = this.store.touchWithResult
      ? await this.store.touchWithResult(projectRoot, operationId, signal)
      : {record:await this.store.touch(projectRoot, operationId, signal),changed:true};
    return result.changed ? this.changed(projectRoot,result.record) : result.record;
  }
  async confirmExecutor(projectRoot, operationId, correlation, details = {}) { return this.event(projectRoot, operationId, {type: "executor-confirmed", sourceEventId: details.sourceEventId || `executor:${correlation.turnId || correlation.jobId}`, correlation, stage: details.stage, action: details.action}); }
  async terminal(projectRoot, operationId, result, details = {}) { return this.event(projectRoot, operationId, {type: "terminal-confirmed", sourceEventId: details.sourceEventId || `terminal:${details.turnId || details.jobId || operationId}:${result}`, result, action: details.action, progress: details.progress}); }
  async indeterminate(projectRoot, operationId, action = null, sourceEventId = null) { return this.event(projectRoot, operationId, {type: "observability-lost", sourceEventId: sourceEventId || `indeterminate:${operationId}:${this.clock()}`, action}); }
  authority(record) { return this.authorities[record.owner] || null; }
  async check(projectRoot, operationId, options = {}) {
    let record = await this.store.get(projectRoot, operationId);
    if (!record || isTerminal(record)) return record;
    record = await this.event(projectRoot, operationId, {type: "check-scheduled", sourceEventId: options.sourceEventId || `check:${operationId}:${this.clock()}`});
    const authority = this.authority(record);
    const result = authority ? await authority.check(record.correlation, {...options,projectRoot,operationId:record.operationId,attemptId:record.attemptId,ownerRef:{...record.ownerRef}}) : {outcome: "indeterminate", action: "Источник проверки недоступен"};
    return this.event(projectRoot, operationId, {type: "check-result", sourceEventId: `${options.sourceEventId || `check:${operationId}:${this.clock()}`}:result`, ...result});
  }
  observationKey(projectRoot, operationId) { return this.store.key(projectRoot, operationId); }
  async observe(projectRoot, operationId, options = {}) {
    const key=this.observationKey(projectRoot,operationId),running=this.observationRuns.get(key);
    if(running)return running;
    const observation=this.observeOnce(projectRoot,operationId,options).finally(()=>{if(this.observationRuns.get(key)===observation)this.observationRuns.delete(key);});
    this.observationRuns.set(key,observation);
    return observation;
  }
  async observeOnce(projectRoot, operationId, options = {}) {
    let record=await this.store.get(projectRoot,operationId);
    if(!record||isTerminal(record))return record;
    const key=this.observationKey(projectRoot,operationId),authority=this.authority(record);
    let result;
    try{result=authority?await authority.check(record.correlation,{...options,projectRoot,operationId:record.operationId,attemptId:record.attemptId,ownerRef:{...record.ownerRef}}):{outcome:"indeterminate",action:"Источник проверки недоступен"};}
    catch(_){result={outcome:"indeterminate",action:"Проверка состояния не удалась"};}
    if(result?.outcome==="indeterminate"){
      const previous=this.observationFailures.get(key)||{count:0,at:0},now=this.clock(),failures=now-previous.at<10000?previous.count:previous.count+1;this.observationFailures.set(key,{count:failures,at:now});
      const threshold=record.observability==="not-confirmed"?1:Math.max(2,Number(options.failureThreshold)||2);
      if(failures<threshold||record.observability==="indeterminate")return record;
      return this.event(projectRoot,operationId,{type:"check-result",sourceEventId:`observe-failed:${record.attemptId}:${this.clock()}`,...result});
    }
    this.observationFailures.delete(key);
    if(["terminal","absent"].includes(result?.outcome))return this.event(projectRoot,operationId,{type:"check-result",sourceEventId:`observe-${result.outcome}:${record.attemptId}:${result.result||"none"}`,...result});
    if(result?.outcome!=="active")return record;
    const needsTransition=record.observability!=="active-confirmed"||record.stage==="accepted";
    if(needsTransition)return this.event(projectRoot,operationId,{type:"check-result",sourceEventId:`observe-active:${record.attemptId}:${this.clock()}`,...result,...(record.stage==="stopping"?{stage:"stopping"}:{})});
    return record;
  }
  async observeProject(projectRoot, options = {}) {
    const records=await this.store.list(projectRoot,{includeTerminal:false});
    const results=await Promise.allSettled(records.map(record=>this.observe(projectRoot,record.operationId,options)));
    return results.filter(result=>result.status==="fulfilled").map(result=>result.value).filter(Boolean);
  }
  async requestStop(projectRoot, operationId, {deleting = false} = {}) {
    let record = await this.store.get(projectRoot, operationId);
    if (!record || isTerminal(record)) return record;
    record = await this.event(projectRoot, operationId, {type: deleting ? "delete-requested" : "stop-requested", sourceEventId: `${deleting ? "delete" : "stop"}:${operationId}:${this.clock()}`});
    const authority = this.authority(record);
    if (authority) await authority.requestStop(record.correlation,{projectRoot,operationId:record.operationId,attemptId:record.attemptId,ownerRef:{...record.ownerRef}}).catch(() => null);
    return record;
  }
  async #stopObservation(projectRoot,command,{signal}={}){
    const document=await this.store.getReadonly(projectRoot,command.operationId,{signal,maxBytes:4*1024*1024}),record=document?.record;
    invariant(record&&record.owner==='auxiliary-llm'&&record.operationId===command.operationId&&record.attemptId===command.attemptId&&record.ownerRef?.jobId===command.ownerRef.jobId&&record.ownerRef?.jobType===command.ownerRef.jobType&&record.correlation?.jobId===command.ownerRef.jobId&&record.correlation?.jobType===command.ownerRef.jobType,'TARGET_MISMATCH','Native stop belongs to another operation attempt.');
    const events=document.events.filter(event=>typeof event?.sourceEventId==='string'&&event.sourceEventId.startsWith(command.prefix));
    invariant(events.length<=1,'RECONCILE_REQUIRED','Native stop receipt identity is ambiguous.');
    if(events.length)invariant(events[0].type==='stop-requested'&&events[0].sourceEventId===command.event.sourceEventId&&events[0].action===command.event.action,'OPERATION_EVENT_CONFLICT','Native stop command was reused with different contents or host binding.');
    return {record,known:events.length===1};
  }
  async stopReceiptReadonly(projectRoot,input,{signal}={}){
    const command=nativeStopCommand(projectRoot,input),{record,known}=await this.#stopObservation(projectRoot,command,{signal});
    return known?{record,controlReceipt:{commandId:command.commandId,eventId:command.event.sourceEventId,replayed:true}}:null;
  }
  async requestStopExact(projectRoot,input,{beforeCommit,beforeEffect,assertAccepted}={}){
    invariant(typeof beforeCommit==='function'&&(beforeEffect===undefined||typeof beforeEffect==='function')&&(assertAccepted===undefined||typeof assertAccepted==='function'),'INVALID_OPERATION_CONTROL','Native stop requires trusted host guards.');
    const command=nativeStopCommand(projectRoot,input),key=command.event.sourceEventId+(assertAccepted?':accepted':':strict');
    // Only coalesce concurrent calls to this exact native intent. The retained
    // operation event remains the authority; no execution/replay state is kept.
    this.stopRequests||=new Map();const running=this.stopRequests.get(key);if(running)return running;
    const request=this.#requestStopExact(projectRoot,structuredClone(input),{beforeCommit,beforeEffect,assertAccepted}).finally(()=>{if(this.stopRequests.get(key)===request)this.stopRequests.delete(key);});
    this.stopRequests.set(key,request);return request;
  }
  async #requestStopExact(projectRoot,input,{beforeCommit,beforeEffect,assertAccepted}={}){
    invariant(typeof beforeCommit==='function'&&(beforeEffect===undefined||typeof beforeEffect==='function')&&(assertAccepted===undefined||typeof assertAccepted==='function'),'INVALID_OPERATION_CONTROL','Native stop requires trusted host guards.');
    const command=nativeStopCommand(projectRoot,input),observation=await this.#stopObservation(projectRoot,command);let record=observation.record,replayed=observation.known;
    const context=()=>({projectRoot,operationId:command.operationId,attemptId:command.attemptId,ownerRef:{...command.ownerRef}});
    if(!observation.known){
      invariant(!command.replayOnly,'OPERATION_CONTROL_RECEIPT_UNAVAILABLE','Original native stop receipt is unavailable.');
      invariant(assertAccepted||!isTerminal(record),'ACTION_NOT_ALLOWED','Historical terminal operations cannot accept a new stop.');
      const authority=this.authority(record);
      invariant(typeof authority?.check==='function'&&typeof authority?.requestStop==='function','NATIVE_CONTROL_UNAVAILABLE','Native Code Map owner control is unavailable.');
      const validateOriginal=loaded=>invariant(loaded&&loaded.owner==='auxiliary-llm'&&loaded.operationId===command.operationId&&loaded.attemptId===command.attemptId&&loaded.ownerRef?.jobId===command.ownerRef.jobId&&loaded.ownerRef?.jobType===command.ownerRef.jobType&&loaded.correlation?.jobId===command.ownerRef.jobId&&loaded.correlation?.jobType===command.ownerRef.jobType,'TARGET_MISMATCH','Native stop belongs to another operation attempt.');
      const result=await this.store.applyWithResult(projectRoot,command.operationId,command.event,{
        expectedRevision:assertAccepted?undefined:command.expectedRevision,
        ...(assertAccepted?{assertAccepted:async loaded=>{
          validateOriginal(loaded);
          invariant(loaded.revision>=command.expectedRevision,'STALE_REVISION','Original operation revision moved backwards.');
          await assertAccepted(loaded);
        }}:{}),
        beforeCommit:async loaded=>{
          validateOriginal(loaded);await beforeCommit();
          if(isTerminal(loaded)){
            invariant(assertAccepted,'ACTION_NOT_ALLOWED','Historical terminal operations cannot accept a new stop.');
            // The reducer preserves terminal lifecycle for this no-effect intent.
            // This acknowledgement proves no physical effect on its own.
          }else invariant((await authority.check(loaded.correlation,context()))?.outcome==='active','NATIVE_CONTROL_UNAVAILABLE','Exact native Code Map owner is no longer active.');
        }
      });
      record=result.record;replayed=!result.changed;
      if(result.changed)notifyObservers(this,'changed',{projectRoot,record:structuredClone(record)});
    }
    const ack={nativeConfirmation:'intent-committed',controlReceipt:{commandId:command.commandId,eventId:command.event.sourceEventId,replayed},nativeObservedTerminal:isTerminal(record),nativeRequest:false};
    if(isTerminal(record))return ack;
    try{
      if(beforeEffect)await beforeEffect();
      const result=await this.authority(record)?.requestStop(record.correlation,context());
      return {...ack,nativeRequest:result?.requested===true};
    }catch(error){return {...ack,error:{code:error.code||'NATIVE_STOP_UNCONFIRMED'}};}
  }
  codeMapControlCenterAdapter({base,catalog,liveOwner,stopAdmissionOwner}={}){
    invariant(typeof base?.detail==='function'&&typeof catalog?.resolveReadonly==='function'&&typeof liveOwner==='function'&&typeof stopAdmissionOwner==='function','INVALID_OPERATION_CONTROL','Code Map Center requires existing native read/control owners.');
    const contextIdentity=value=>JSON.stringify([value.projectId,value.projectUuid,value.sourceRoot,value.workingRoot,value.canvasStoreRoot,value.namespace,value.contextEpoch,value.accessMode,value.accessRevision,value.policyRevision]);
    const validTarget=request=>{
      invariant(request.ownerType==='code-map'&&['code-map-description','code-map-operation'].includes(request.nativeKind)&&typeof request.jobId==='string'&&typeof request.operationId==='string'&&typeof request.attemptId==='string'&&request.ownerId===(request.nativeKind==='code-map-operation'?request.operationId:request.jobId),'TARGET_MISMATCH','Exact native Code Map task/operation/attempt is required.');
    };
    const readOperation=async(context,request)=>{
      const {record}=await this.store.getReadonly(context.sourceRoot,request.operationId,{signal:request.signal,maxBytes:4*1024*1024})||{};
      invariant(record&&record.owner==='auxiliary-llm'&&record.operationId===request.operationId&&record.attemptId===request.attemptId&&record.ownerRef?.jobId===request.jobId&&record.correlation?.jobId===request.jobId&&record.correlation?.jobType===record.ownerRef.jobType,'TARGET_MISMATCH','Code Map native operation differs from the captured target.');return record;
    };
    const ownerContext=(context,record)=>({projectRoot:context.sourceRoot,operationId:record.operationId,attemptId:record.attemptId,ownerRef:{...record.ownerRef}});
    const prepare=async request=>{
      validTarget(request);invariant(request.action==='stop','ACTION_NOT_ALLOWED','Code Map Center supports its exact native stop.');
      invariant(typeof request.assertCurrent==='function'&&typeof request.expectedNativeRevision==='string'&&/^sha256:[a-f0-9]{64}$/u.test(request.expectedNativeRevision),'INVALID_OPERATION_CONTROL','Code Map control requires captured host and native source revision.');
      const host=await request.assertCurrent(),context=await catalog.resolveReadonly(request.projectId);invariant(context.projectId===request.projectId,'TARGET_MISMATCH','Native Code Map project differs.');const record=await readOperation(context,request),captured=contextIdentity(context),binding=crypto.createHash('sha256').update(JSON.stringify([host,captured,request.nativeKind,request.ownerId,request.expectedNativeRevision])).digest('hex'),input={commandId:request.commandId,operationId:record.operationId,attemptId:record.attemptId,ownerRef:{...record.ownerRef},expectedRevision:request.expectedRevision,binding,replayOnly:request.replayOnly===true};nativeStopCommand(context.sourceRoot,input);
      const effectGuard=async()=>invariant(contextIdentity(await catalog.resolveReadonly(context.projectId))===captured,'TARGET_MISMATCH','Native Code Map project binding changed after accepted control.');
      return {context,record,input,captured,host,effectGuard};
    };
    return {...base,
      detail:async request=>{
        const value=await base.detail(request);if(!value.operationId||!value.attemptId)return {...value,allowedActions:[],controlUnavailable:'CODE_MAP_OPERATION_REF_UNAVAILABLE'};
        validTarget(value);const context=await catalog.resolveReadonly(value.projectId),record=await readOperation(context,value),owner=liveOwner(record.correlation,ownerContext(context,record));
        return {...value,controlRevision:record.revision,allowedActions:!isTerminal(record)&&record.safeActions.includes('stop')&&owner?['stop']:[]};
      },
      findCommand:async request=>{const {context,input}=await prepare(request),receipt=await this.stopReceiptReadonly(context.sourceRoot,input,{signal:request.signal});return receipt?{commandId:receipt.controlReceipt.commandId}:null;},
      command:async request=>{
        const {context,record,input,captured,host,effectGuard}=await prepare(request);
        const ack=await this.requestStopExact(context.sourceRoot,input,{beforeCommit:async()=>{
          invariant(await request.assertCurrent()===host&&contextIdentity(await catalog.resolveReadonly(context.projectId))===captured,'TARGET_MISMATCH','Code Map host control binding changed before commit.');
          const latest=await base.detail(request);validTarget(latest);
          invariant(latest.operationId===record.operationId&&latest.attemptId===record.attemptId&&latest.jobId===record.ownerRef.jobId,'TARGET_MISMATCH','Native Code Map source changed to another operation.');
          invariant(latest.revision===request.expectedNativeRevision,'STALE_REVISION','Native Code Map source revision changed before commit.');
        },beforeEffect:effectGuard});
        if(ack.error)return {...ack,nativeConfirmed:false};
        try{
          await effectGuard();const commandFingerprint=require('../code-map-description-queue').descriptionInvocationFingerprint(context.sourceRoot,{operationId:record.operationId,attemptId:record.attemptId,...record.ownerRef}),remaining=await stopAdmissionOwner({projectId:context.projectId,ownerType:'auxiliary',ownerId:record.ownerRef.jobId,commandFingerprint});
          const owner=liveOwner(record.correlation,ownerContext(context,record)),active=owner&&['running','pausing','stopping','paused'].includes(owner.status),latest=await readOperation(context,request);
          return {...ack,nativeConfirmed:remaining.length===0&&!active&&isTerminal(latest),pendingOwners:remaining.map(item=>item.requestId)};
        }catch(error){return {...ack,nativeConfirmed:false,error:{code:error.code||'NATIVE_STOP_UNCONFIRMED'}};}
      }
    };
  }
  async addVisibleTime(projectRoot, operationId, deltaMs) {
    return this.store.enqueue(projectRoot, operationId, async () => {
      const document = await this.store.readDocument(projectRoot, operationId);
      if (!document || document.record.warningMaterialized || isTerminal(document.record)) return document?.record || null;
      const visible=Math.max(0,Number(document.record.visibleWarningMs||0)+Math.max(0,Math.min(Number(deltaMs||0),2000)));
      let updated,events=document.events;
      if(visible>=10000){const event={type:"warning-materialized",sourceEventId:`visible-warning:${document.record.attemptId}`,visibleWarningMs:visible};updated=reduceOperation(document.record,event,{clock:this.clock});events=[...events,event];}
      else updated={...document.record,visibleWarningMs:visible,revision:document.record.revision+1,updatedAt:new Date(this.clock()).toISOString()};
      await this.store.writeDocument(projectRoot,{...document,record:updated,events});this.store.cache.set(this.store.key(projectRoot,operationId),updated);return this.changed(projectRoot,updated);
    });
  }
  async recoverProject(projectRoot) {
    return this.observeProject(projectRoot,{afterRestart:true});
  }
  async expireControlIntervals(projectRoot){
    const records=await this.store.list(projectRoot,{includeTerminal:false}),expired=[];
    for(const record of records){
      if(record.observability!=="active-confirmed"||record.stage==="known-wait"&&record.knownWait?.until&&Date.parse(record.knownWait.until)>this.clock())continue;
      const interval=Number(this.projection.policy.intervalsMs[record.owner]||300000),confirmed=Date.parse(record.lastConfirmedActivityAt||"");
      if(!Number.isFinite(confirmed)||this.clock()-confirmed<=interval)continue;
      expired.push(await this.event(projectRoot,record.operationId,{type:"control-interval-expired",sourceEventId:`control-expired:${record.attemptId}:${record.lastConfirmedActivityAt}`,action:"Контрольный интервал истёк без нового подтверждения"}));
    }
    return expired;
  }
  cachedConversation(projectRoot, conversationId, queueCount = 0) { return this.projection.forConversationFromRecords(this.store.cached(projectRoot), conversationId, {queueCount, now: this.clock()}); }
  cachedTask(projectRoot, taskId) { return this.projection.forTaskFromRecords(this.store.cached(projectRoot), taskId, {now: this.clock()}); }
  async latestConversationRecord(projectRoot,conversationId){const records=await this.store.list(projectRoot),id=String(conversationId||"");return this.projection.choose(records.filter(record=>record.ownerRef?.conversationId===id||record.ownerRef?.threadId===id||record.correlation?.threadId===id));}
  async deleteOwnerHistory(projectRoot,predicate){return this.store.deleteOwnerHistory(projectRoot,predicate);}
}

module.exports = {OperationStateService};
