"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {isDeepStrictEqual:same}=require('node:util');
const {IDEA_STAGE} = require("./constants");
const {inside, safeId} = require("./paths");
const {now, readJson, withLock, writeJsonAtomic} = require("./atomic-store");

function launchId() { return `fl-${crypto.randomUUID()}`; }
const acceptanceHash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

function cancellationError() {
  const error = new Error("Запуск разработки идеи остановлен пользователем.");
  error.code = "FOUNDATION_LAUNCH_CANCELLED";
  return error;
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function safeError(error) {
  const code = String(error?.code || error?.name || "FOUNDATION_LAUNCH_FAILED").replace(/[^A-Z0-9_-]+/gi,"_").toUpperCase().slice(0,80);
  return {code,message:String(error?.userMessage || error?.message || error).slice(0,500)};
}

function meaningfulDocument(text) {
  const value = String(text || "").replace(/^#.+$/m, "").trim();
  return value.length >= 40 && !/^пока не заполнено\.?$/iu.test(value);
}

function titleFromIdea(ideas, intentText, subjectTitle, locale='ru') {
  const headings = String(ideas || "").split(/\r?\n/).map(line => line.match(/^#\s+(.+)$/)?.[1]?.trim()).filter(Boolean);
  const serviceHeading = /^(?:разработка идеи|идеи(?: и направления)?|новая идея|idea|ideas)(?:\s*[—–:-]\s*(?:фаза|phase)\s*1)?$/iu;
  const intentLine = String(intentText || "").split(/\r?\n/).map(line => line.trim()).find(line => line && !/^[-#*>]/.test(line));
  const fallback=require('./document-template-renderer').workspaceTitle(subjectTitle,locale);
  const candidate = headings.find(value => !serviceHeading.test(value)) || intentLine || fallback;
  return candidate.replace(/\s+/g," ").trim().slice(0,180) || fallback;
}

class FoundationLaunchService {
  constructor({storeProvider, materialService, chatService, promptLibrary, projectRootProvider, captureCapsule, implementationCapability}) {
    Object.assign(this, {storeProvider,materialService,chatService,promptLibrary,projectRootProvider,captureCapsule,implementationCapability});
    this.activeWorkspaces = new Set();
    this.activeLaunches = new Map();
  }
  store() { return this.storeProvider(); }
  activityChanged(control){try{this.chatService?.emit?.('idea-stage-activity-changed',{projectId:control.projectId,ownerType:'idea-architect',ownerId:control.workspaceId});}catch{}}
  executionActivityReadonly(){
    if(this.activeLaunches.size>1000)throw Object.assign(Error('Native foundation activity exceeds its bound.'),{code:'CENTER_READ_LIMIT'});
    const controls=[...this.activeLaunches.values()].filter(control=>control.callbackActive&&control.modelWaits===0);
    if(controls.some(control=>control.projectId!==control.activityStore.projectId||control.storeRoot!==control.activityStore.paths.root))throw Object.assign(Error('Native foundation binding changed.'),{code:'CENTER_LOCAL_ACTIVITY_UNAVAILABLE'});
    return controls.map(control=>({projectId:control.projectId,ownerType:'idea-architect',ownerId:control.workspaceId,status:control.controller.signal.aborted?'pausing':'running'}));
  }
  async observeModel(control,operation){control.modelWaits++;this.activityChanged(control);try{return await operation();}finally{control.modelWaits--;this.activityChanged(control);}}

  receiptPath(workspaceId, requestId) {
    const root = this.store().paths.workspace(workspaceId).foundationReceipts;
    return path.join(root, `${safeId(requestId,"foundation request id")}.json`);
  }
  async writeReceipt(workspaceId, requestId, patch) {
    const file = this.receiptPath(workspaceId, requestId);
    const current = await readJson(file, {});
    const next = {...current,...patch,schema_version:1,request_id:requestId,updated_at:now()};
    await writeJsonAtomic(file,next);
    return next;
  }
  async recordEvent(workspaceId,requestId,status,details = {}) {
    await this.store().recordOperation(workspaceId,{
      operation_id:`foundation-event-${crypto.randomUUID()}`,
      kind:"FOUNDATION_LAUNCH",
      request_id:requestId,
      status,
      launch_id:details.launch_id || null,
      implementation_mode:details.implementation_mode || null,
      material_counts:details.material_counts || null,
      cleanup_status:details.cleanup_status || null,
      error_code:details.error_code || null
    }).catch(()=>{});
  }
  async pendingCleanup(workspaceId) {
    const root = this.store().paths.workspace(workspaceId).foundationReceipts;
    let entries = [];
    try { entries = await fs.readdir(root,{withFileTypes:true}); } catch (error) { if (error?.code === "ENOENT") return null; throw error; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const receipt = await readJson(path.join(root,entry.name),null);
      if (receipt?.cleanup_status === "PENDING" && receipt.thread_id) return receipt;
    }
    return null;
  }
  async cleanupThread(workspaceId, requestId, threadId) {
    if (!threadId) return "DONE";
    try {
      await this.chatService.discardIdeaArchitectThread(threadId);
      await this.writeReceipt(workspaceId,requestId,{cleanup_status:"DONE"});
      return "DONE";
    } catch (_) {
      await this.writeReceipt(workspaceId,requestId,{cleanup_status:"PENDING"});
      return "PENDING";
    }
  }
  async recoverCleanup(workspaceId) {
    const receipt = await this.pendingCleanup(workspaceId);
    if (!receipt) return null;
    await this.cleanupThread(workspaceId,receipt.request_id,receipt.thread_id);
    return readJson(this.receiptPath(workspaceId,receipt.request_id),receipt);
  }

  async receipts(workspaceId) {
    const root = this.store().paths.workspace(workspaceId).foundationReceipts;
    let entries = [];
    try { entries = await fs.readdir(root,{withFileTypes:true}); }
    catch (error) { if (error?.code === "ENOENT") return []; throw error; }
    const values = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const receipt = await readJson(path.join(root,entry.name),null);
      if (receipt) values.push(receipt);
    }
    return values;
  }

  async completeCommitted({workspaceId,requestId,launchId:foundationLaunchId,receipt,state = null,journal = null}) {
    const store = this.store();
    const workspace = await store.getWorkspace(workspaceId);
    const paths = store.paths.workspace(workspaceId);
    const idea = await fs.readFile(path.join(paths.idea,"IDEA.md"),"utf8").catch(()=>"");
    const decisions = await fs.readFile(path.join(paths.idea,"DECISIONS.md"),"utf8").catch(()=>"");
    if (!meaningfulDocument(idea) || !meaningfulDocument(decisions)) throw new Error("Committed Foundation launch has incomplete IDEA documents.");
    await this.materialService.finalizeManifest(workspaceId,foundationLaunchId);
    const completedAt = receipt?.committed_at || now();
    const revision = Number(journal?.revision || workspace.metadata.idea_revision || 1);
    await store.updateMetadata(workspaceId,{
      current_stage:IDEA_STAGE.IDEA,
      title:titleFromIdea(idea,workspace.foundation?.intent_text,workspace.metadata.subject.title,
        require('./stage-instruction-parts').selection(workspace.metadata)?.locale??'ru'),
      idea_readiness:"IDEA_IN_PROGRESS",
      auxiliary_document_revisions:{...(workspace.metadata.auxiliary_document_revisions || {}),"NOTES.md":1},
      milestones:{...(workspace.metadata.milestones || {}),foundation_completed_at:completedAt,idea_developed_at:journal?.committed_at || receipt?.idea_committed_at || completedAt}
    });
    const turn = state?.ideaArchitectTurn || {};
    const threadId = turn.threadId || receipt?.thread_id || null;
    await store.updateStageSession(workspaceId,`${IDEA_STAGE.IDEA}:idea`,{
      thread_id:threadId,
      stage:IDEA_STAGE.IDEA,
      status:"ACTIVE",
      last_turn_id:turn.turnId || receipt?.turn_id || null,
      last_revision:revision,
      last_usage:turn.usage || null,
      model_id:turn.modelId || receipt?.model_id || null,
      instruction_hash:receipt?.instruction_hash || null
    });
    const current = await store.getWorkspace(workspaceId);
    const completedFoundation = current.foundation?.status === "COMPLETED"
      ? current.foundation
      : await store.setFoundationLaunchState(workspaceId,{status:"COMPLETED",launchId:foundationLaunchId,completedAt});
    const committedReceipt = await this.writeReceipt(workspaceId,requestId,{status:"COMMITTED",committed_at:completedAt,cleanup_status:"DONE",idea_revision:revision});
    await this.recordEvent(workspaceId,requestId,"COMMITTED",committedReceipt);
    if (threadId) {
      try { await this.chatService.commitDeferredIdeaArchitectTurn?.(threadId,foundationLaunchId,{workspaceId,stage:IDEA_STAGE.IDEA,accessMode:workspace.metadata.access_mode || "partial"}); }
      catch (_) {}
    }
    return {completedFoundation,committedReceipt,journal:{...(journal || {}),revision,committed_at:journal?.committed_at || receipt?.idea_committed_at || completedAt},threadId};
  }

  async recoverWorkspace(workspaceId,{ignoreActive = false} = {}) {
    if (!ignoreActive && this.activeWorkspaces.has(workspaceId)) return null;
    await this.recoverCleanup(workspaceId);
    const store = this.store();
    const workspace = await store.getWorkspace(workspaceId);
    if (!workspace.foundation) return null;
    if (workspace.foundation.status === "COMPLETED") {
      const receipt = (await this.receipts(workspaceId)).find(item => item.launch_id === workspace.foundation.completed_launch_id && item.status === "COMMITTING");
      return receipt && Number(workspace.metadata.idea_revision) >= 1
        ? this.completeCommitted({workspaceId,requestId:receipt.request_id,launchId:workspace.foundation.completed_launch_id,receipt})
        : null;
    }
    if (workspace.foundation.status !== "STARTING") return null;
    const receipt = (await this.receipts(workspaceId)).find(item => item.launch_id === workspace.foundation.active_launch_id && ["RUNNING","COMMITTING"].includes(item.status));
    const foundationLaunchId = workspace.foundation.active_launch_id;
    // A queued start is a durable native phase, even while no model owns a
    // slot. Opening this workspace must never roll its transaction back.
    if(receipt?.queued_operation_id){
      const operation=await store.readOperationReadonly(workspaceId,receipt.queued_operation_id,{maxBytes:4*1024*1024});
      require('./foundation-queued-work').assertReceipt(operation,receipt);
      return {recovered:false,queued:true,operationId:operation.operation_id};
    }
    if (receipt?.status === "COMMITTING" && Number(workspace.metadata.idea_revision) >= 1) {
      return this.completeCommitted({workspaceId,requestId:receipt.request_id,launchId:foundationLaunchId,receipt});
    }
    if (receipt?.transaction_id) await store.abortTransaction(workspaceId,receipt.transaction_id).catch(()=>{});
    await this.materialService.discardSnapshot(workspaceId,foundationLaunchId).catch(()=>{});
    await store.setFoundationLaunchState(workspaceId,{status:"EDITABLE",launchId:foundationLaunchId}).catch(()=>{});
    const cleanupStatus = await this.cleanupThread(workspaceId,receipt?.request_id || `recovery-${foundationLaunchId}`,receipt?.thread_id || null);
    if (receipt?.request_id) await this.writeReceipt(workspaceId,receipt.request_id,{status:"FAILED",failed_at:now(),error_code:"FOUNDATION_LAUNCH_RECOVERED",cleanup_status:cleanupStatus});
    if (receipt?.request_id) await this.recordEvent(workspaceId,receipt.request_id,"FAILED",{launch_id:foundationLaunchId,error_code:"FOUNDATION_LAUNCH_RECOVERED",cleanup_status:cleanupStatus});
    return {recovered:true,committed:false};
  }

  async stop({workspaceId, requestId}) {
    safeId(workspaceId,"workspace id");
    safeId(requestId,"foundation request id");
    const control = this.activeLaunches.get(workspaceId);
    if (!control || control.requestId !== requestId) {
      const workspace = await this.store().getWorkspace(workspaceId);
      return {stopped:false,status:workspace.foundation?.status || null,committed:workspace.foundation?.status === "COMPLETED"};
    }
    control.cancelRequested = true;
    control.controller.abort();
    await control.done;
    const workspace = await this.store().getWorkspace(workspaceId);
    const receipt = await readJson(this.receiptPath(workspaceId,requestId),null);
    return {
      stopped:receipt?.status === "CANCELLED" || workspace.foundation?.status === "EDITABLE",
      status:workspace.foundation?.status || null,
      committed:workspace.foundation?.status === "COMPLETED",
      receipt
    };
  }

  async launch({workspaceId, expectedFoundationRevision, requestId},trusted={}) {
    await require("./deletion-fence").assertAccepting(this.store().paths.workspace(workspaceId).root);
    if(['assertCurrent','onAccepted','onPrepared'].some(key=>trusted[key]!==undefined&&typeof trusted[key]!=='function'))throw new TypeError('Trusted Foundation callbacks must be functions.');
    trusted.assertCurrent?.();
    safeId(workspaceId,"workspace id");
    safeId(requestId,"foundation request id");
    if (this.activeLaunches.has(workspaceId)) throw new Error("Основание идеи уже запускается.");
    let resolveDone;
    const control = {requestId,launchId:null,threadId:null,cancelRequested:false,controller:new AbortController(),done:new Promise(resolve => { resolveDone=resolve; }),resolveDone};
    this.activeLaunches.set(workspaceId,control);
    this.activeWorkspaces.add(workspaceId);
    try {
      const activityStore=this.store();Object.assign(control,{activityStore,projectId:activityStore.projectId,storeRoot:activityStore.paths.root,workspaceId,callbackActive:true,modelWaits:0});this.activityChanged(control);
      await this.recoverWorkspace(workspaceId,{ignoreActive:true});
      const store = this.store();
      const paths = store.paths.workspace(workspaceId);
      return await withLock(path.join(paths.foundationReceipts,"launch"), async () => {
      const throwIfCancelled = () => { if (control.controller.signal.aborted) throw cancellationError(); };
      if (control.controller.signal.aborted) {
        const workspace = await store.getWorkspace(workspaceId);
        return {cancelled:true,ideaArchitect:{workspaceId,stage:IDEA_STAGE.FOUNDATION,committed:false,foundation:workspace.foundation,receipt:null}};
      }
      const existing = await readJson(this.receiptPath(workspaceId,requestId),null);
      if(existing&&trusted.assistantCreation&&(!same(existing.assistant_creation,trusted.assistantCreation)||existing.foundation_revision!==Number(expectedFoundationRevision)||!same(existing.assistant_profile||null,trusted.selectedProfile||null)||existing.assistant_request_hash!==acceptanceHash(trusted.requestText??null)||existing.assistant_basis_hash!==acceptanceHash(trusted.settingsSnapshot||null)))throw codedError('FOUNDATION_ACCEPTANCE_CONFLICT','Native Foundation receipt differs from the prepared creation.');
      if (existing?.status === "COMMITTED") return {committed:true,idempotent:true,receipt:existing};
      if (existing?.status === "CANCELLED") return {cancelled:true,idempotent:true,receipt:existing};
      if (existing?.status === "FAILED") throw new Error(`Предыдущий запуск с этим requestId завершился ошибкой: ${existing.error_code || "FOUNDATION_LAUNCH_FAILED"}.`);
      const pending = await this.pendingCleanup(workspaceId);
      if (pending && pending.request_id !== requestId) throw new Error("Предыдущий старт ещё очищает незавершённый AI-thread. Повторите после завершения восстановления.");
      const workspace = await store.getWorkspace(workspaceId);
      if (!workspace.foundation || workspace.metadata.flow_version !== 2) throw new Error("Этот workspace не имеет сохраняемого основания идеи.");
      if (workspace.metadata.status === "ARCHIVED") throw new Error("Архивную идею нельзя запускать.");
      if (workspace.foundation.status === "COMPLETED") throw new Error("Основание идеи уже завершено.");
      if (workspace.foundation.status !== "EDITABLE") throw new Error("Основание идеи уже запускается.");
      if (Number(expectedFoundationRevision) !== Number(workspace.foundation.revision)) throw new Error("Основание идеи изменилось; обновите рабочее пространство.");

      const id = launchId();
      control.launchId = id;
      let transaction = null;
      let snapshot = null;
      let threadId = null;
      let instructionHash = null;
      let state = null;
      let journal = null;
      const startedAt = now();
      await store.setFoundationLaunchState(workspaceId,{expectedFoundationRevision,status:"STARTING",launchId:id},{assertCurrent:trusted.assertCurrent,beforeCommit:trusted.assertBasis});
      const runningReceipt = await this.writeReceipt(workspaceId,requestId,{status:"RUNNING",launch_id:id,foundation_revision:Number(expectedFoundationRevision),started_at:startedAt,thread_id:null,cleanup_status:"NOT_REQUIRED",implementation_mode:"OFF",material_counts:{total:(workspace.foundation.material_ids || []).length,copied:0,unreadable:0},...(trusted.assistantCreation?{assistant_creation:trusted.assistantCreation,assistant_profile:trusted.selectedProfile||null,assistant_request_hash:acceptanceHash(trusted.requestText??null),assistant_basis_hash:acceptanceHash(trusted.settingsSnapshot||null)}:{})});
      try {
        await this.recordEvent(workspaceId,requestId,"RUNNING",runningReceipt);
        throwIfCancelled();
        let capsuleSnapshot = workspace.sourceManifest.snapshot || null;
        let subjectAvailability = "AVAILABLE";
        try { capsuleSnapshot = await this.captureCapsule(workspace); }
        catch (_) { subjectAvailability = "MISSING"; }
        const capability = await this.implementationCapability();
        if (capability.blocking) {
          throw codedError(capability.code || "FOUNDATION_RUNTIME_UNAVAILABLE", capability.reason || "Среда запуска разработки идеи недоступна. Устраните причину и повторите запуск.");
        }
        if (workspace.foundation.include_implementation && !capability.available) {
          throw codedError(capability.code || "FOUNDATION_IMPLEMENTATION_UNAVAILABLE", capability.reason || "Текущая реализация проекта недоступна для анализа. Отключите её учёт или устраните причину.");
        }
        const implementationMode = workspace.foundation.include_implementation ? (capability.available ? "ON" : "UNAVAILABLE") : "OFF";
        transaction = await store.prepareTransaction(workspaceId,IDEA_STAGE.IDEA,{kind:"FOUNDATION_START",expectedRevision:0,forceRevision:true,...(trusted.transactionId?{transactionId:trusted.transactionId,assertCurrent:trusted.assertCurrent}:{})});
        await this.writeReceipt(workspaceId,requestId,{transaction_id:transaction.transaction_id});
        const manifest = await this.promptLibrary.manifest();
        snapshot = await this.materialService.freeze(workspaceId,{launchId:id,capsuleSnapshot,subjectAvailability,intentText:workspace.foundation.intent_text,implementationMode,promptSetVersion:manifest.version});
        throwIfCancelled();
        const copied = snapshot.snapshot.materials.filter(item => item.status === "COPIED").length;
        const unreadable = snapshot.snapshot.materials.length - copied;
        await this.writeReceipt(workspaceId,requestId,{implementation_mode:implementationMode,project_rules_hash:null,material_counts:{total:snapshot.snapshot.materials.length,copied,unreadable}});
        const capsuleText = JSON.stringify(capsuleSnapshot || workspace.sourceManifest.snapshot || {},null,2);
        const stageInstructions=require('./stage-instruction-parts');
        const instructionSet=stageInstructions.selection(workspace.metadata),part=stageInstructions.renderParts(instructionSet);
        const implementationText=implementationMode==="ON"?part('foundationOn'):implementationMode==="OFF"?part('foundationOff'):part('foundationUnavailable',{reason:capability.reason||part('foundationUnknown')});
        const context = [
          part('foundationSources'),
          `<intent>\n${workspace.foundation.intent_text || part('foundationNoIntent')}\n</intent>`,
          `<capsule availability="${subjectAvailability}">\n${capsuleText}\n</capsule>`,
          `<materials>\n${snapshot.snapshot.materials.map(item => `${item.id}: ${item.status}${item.error ? ` (${item.error})` : ""}`).join("\n") || part('foundationNoMaterials')}\n</materials>`,
          `<implementation mode="${implementationMode}">\n${implementationText}\n</implementation>`
        ].join("\n\n");
        const autonomyMode=trusted.settingsSnapshot?.autonomyMode||workspace.metadata.autonomy_mode,accessMode=trusted.settingsSnapshot?.accessMode||workspace.metadata.access_mode||'partial';
        const developerInstructions = await this.promptLibrary.foundationStart({autonomyMode,context,instructionSet});
        if(trusted.onPrepared){
          const operation=await trusted.onPrepared({transaction,snapshot,developerInstructions,launchId:id,requestId,workspaceId,autonomyMode,accessMode});
          // The phase journal now owns this transaction. An acknowledgement
          // failure must not abort work already retained by that native owner.
          control.preparedOperation=operation;
          const receipt=await this.writeReceipt(workspaceId,requestId,{queued_operation_id:operation.operation_id});
          return {prepared:true,operation,receipt};
        }
        // Finish the native metadata/material preparation before releasing a
        // caller's preparation lease; model admission must remain asynchronous.
        const acceptanceReceipt=await readJson(this.receiptPath(workspaceId,requestId),runningReceipt);
        control.nativeAcceptance={accepted:true,workspaceId,requestId,launchId:id,receipt:structuredClone(acceptanceReceipt)};
        trusted.onAccepted?.(acceptanceReceipt);
        state = await this.chatService.sendIdeaArchitectMessage({
          userRulesLocale:instructionSet?.locale,
          ...(trusted.selectedProfile?{selectedProfile:trusted.selectedProfile}:{}),
          observeModelWait:operation=>this.observeModel(control,operation),
          text:part('foundationCommand')+(trusted.requestText?part('foundationTask',{text:trusted.requestText}):""),
          displayText:"Начать разработку идеи",
          hideUserMessage:true,
          deferVisibility:true,
          foundationLaunchId:id,
          preparedAttachments:snapshot.preparedAttachments,
          materialRecords:snapshot.snapshot.materials.map(item => ({id:item.id,name:item.name,kind:item.kind,size:item.size})),
          title:`${workspace.metadata.title} · ${IDEA_STAGE.IDEA}`,
          stage:IDEA_STAGE.IDEA,
          accessMode,
          transactionRoot:transaction.worktree,
          instructionRoot:this.promptLibrary.root,
          developerInstructions,
          turnContext:part('foundationContext'),
          signal:control.controller.signal,
          readMaterial:args => this.materialService.readFrozenMaterial(workspaceId,id,args),
          openArchive:args => this.materialService.openFrozenArchive(workspaceId,id,{...args,transactionRoot:transaction.worktree}),
          onThreadCreated:async value => { threadId=value; control.threadId=value; await this.writeReceipt(workspaceId,requestId,{thread_id:value}); },
          onInstructionApplied:async ({hash}) => { instructionHash=hash; }
        });
        throwIfCancelled();
        if (state.phase === "error") throw codedError(state.error?.code || "FOUNDATION_TURN_FAILED", state.error?.userMessage || state.error?.message || "Стартовый AI-ход завершился ошибкой.");
        const idea = await fs.readFile(path.join(transaction.worktree,"IDEA.md"),"utf8").catch(()=>"");
        const decisions = await fs.readFile(path.join(transaction.worktree,"DECISIONS.md"),"utf8").catch(()=>"");
        if (!meaningfulDocument(idea) || !meaningfulDocument(decisions)) throw codedError("FOUNDATION_DOCUMENTS_MISSING","Объединённая стадия IDEA не смогла сохранить содержательные IDEA.md и DECISIONS.md. Проверьте совместимость путей проекта с Windows и повторите запуск.");
        throwIfCancelled();
        const committingReceipt = await this.writeReceipt(workspaceId,requestId,{status:"COMMITTING",committing_at:now(),thread_id:state.ideaArchitectTurn?.threadId || threadId,turn_id:state.ideaArchitectTurn?.turnId || null,model_id:state.ideaArchitectTurn?.modelId || null,instruction_hash:instructionHash});
        await this.recordEvent(workspaceId,requestId,"COMMITTING",committingReceipt);
        throwIfCancelled();
        journal = await store.commitTransaction(workspaceId,transaction.transaction_id);
        transaction = null;
        await this.writeReceipt(workspaceId,requestId,{idea_committed_at:journal.committed_at,idea_revision:journal.revision});
        const completed = await this.completeCommitted({workspaceId,requestId,launchId:id,receipt:await readJson(this.receiptPath(workspaceId,requestId),{}),state,journal});
        return {...state,ideaArchitect:{workspaceId,stage:IDEA_STAGE.IDEA,committed:true,journal:completed.journal,foundation:completed.completedFoundation,receipt:completed.committedReceipt}};
      } catch (error) {
        if(control.preparedOperation)throw Object.assign(error,{nativeEffectUnknown:true});
        const after = await store.getWorkspace(workspaceId).catch(()=>null);
        const currentReceipt = await readJson(this.receiptPath(workspaceId,requestId),{});
        if (after?.foundation?.status === "STARTING" && after.foundation.active_launch_id === id && currentReceipt.status === "COMMITTING" && Number(after.metadata.idea_revision) >= 1) {
          try {
            const completed = await this.completeCommitted({workspaceId,requestId,launchId:id,receipt:currentReceipt,state,journal});
            return {...(state || {}),ideaArchitect:{workspaceId,stage:IDEA_STAGE.IDEA,committed:true,recovered:true,journal:completed.journal,foundation:completed.completedFoundation,receipt:completed.committedReceipt}};
          } catch (completionError) {
            await this.writeReceipt(workspaceId,requestId,{status:"COMMITTING",error_code:safeError(completionError).code});
            throw completionError;
          }
        }
        if (transaction) await store.abortTransaction(workspaceId,transaction.transaction_id).catch(()=>{});
        if (snapshot) await this.materialService.discardSnapshot(workspaceId,id).catch(()=>{});
        const current = await store.getWorkspace(workspaceId).catch(()=>null);
        if (current?.foundation?.status === "STARTING" && current.foundation.active_launch_id === id) await store.setFoundationLaunchState(workspaceId,{status:"EDITABLE",launchId:id}).catch(()=>{});
        const cleanupStatus = await this.cleanupThread(workspaceId,requestId,threadId);
        if (control.controller.signal.aborted) {
          const cancelledReceipt = await this.writeReceipt(workspaceId,requestId,{status:"CANCELLED",cancelled_at:now(),error_code:"FOUNDATION_LAUNCH_CANCELLED",cleanup_status:cleanupStatus});
          await this.recordEvent(workspaceId,requestId,"CANCELLED",{launch_id:id,error_code:"FOUNDATION_LAUNCH_CANCELLED",cleanup_status:cleanupStatus});
          return {cancelled:true,ideaArchitect:{workspaceId,stage:IDEA_STAGE.FOUNDATION,committed:false,foundation:(await store.getWorkspace(workspaceId)).foundation,receipt:cancelledReceipt}};
        }
        const normalized = safeError(error);
        await this.writeReceipt(workspaceId,requestId,{status:"FAILED",failed_at:now(),error_code:normalized.code,cleanup_status:cleanupStatus});
        await this.recordEvent(workspaceId,requestId,"FAILED",{launch_id:id,error_code:normalized.code,cleanup_status:cleanupStatus});
        throw error;
      }
      });
    } finally {
      control.callbackActive=false;this.activityChanged(control);
      this.activeWorkspaces.delete(workspaceId);
      if (this.activeLaunches.get(workspaceId) === control) this.activeLaunches.delete(workspaceId);
      control.resolveDone();
    }
  }
}

module.exports = {FoundationLaunchService, meaningfulDocument, safeError, titleFromIdea};
