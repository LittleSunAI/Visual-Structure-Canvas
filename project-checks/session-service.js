"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const {EventEmitter} = require("node:events");
const {protectedPathsFor,assertWritablePath}=require("./protected-paths");
const {normalizeCreateInput, canonicalHash, assertExpectedRevision, computeResult,stepExecutionAvailable} = require("./domain");
const {listBuiltInCheckers} = require("./checker-catalog");
const {withPlanHash, normalizeReviewedWritePath,serializeConflictingSteps} = require("./fix-services");
const {redactText}=require("./redaction");
const {HIGH_RISK}=require("./permission-grant-service");

const RESUMABLE_READ_RUNS=new Set(["check-preflight","scope-mapping","semantic-analysis","fix-analysis","global-fix-plan","fix-specifications","structured-audit","final-recheck","step-check-retry","quick-series"]);
const {executionInterrupted,ADMISSION_PAUSE_CODES}=require("./execution-interruption");
const {NATIVE_QUEUE_CONTROL}=require("./native-queue-control");
const {SOURCE_REVIEW_PERMIT,SOURCE_REVIEW_FINGERPRINT}=require("./source-review-guard");
function limitInterruptedRead(session){
  const pending=session?.suspendedPendingRun;
  return session?.phase==="attention"&&session.error?.code==="usage_limit_exceeded"&&RESUMABLE_READ_RUNS.has(pending?.kind)&&(!["structured-audit","final-recheck"].includes(pending.kind)||!(session.dynamicPlan?.methods||[]).length);
}

function automaticGrantReviewAllowed(session,grantType,grant={}){
  const mode=session?.setup?.permissionMode||(session?.setup?.participationMode==="automatic"?"automatic-safe":"review-required"),type=String(grantType||""),effects=grant.sideEffects||[];
  if(mode==="review-required")return false;
  if(type==="dynamic-execution")return mode==="project-full"&&!(grant.endpoints||[]).length&&(grant.capabilities||[]).every(capability=>new Set(["command","visual"]).has(capability))&&effects.every(effect=>effect==="deletion");
  if(!new Set(["quick-write","fix-campaign"]).has(type))return false;
  if(mode==="project-full")return effects.every(effect=>effect==="deletion");
  return effects.length===0;
}

function canReviewFixPlan(session){
  return session?.phase==="reviewing-fix-plan"||session?.phase==="attention"&&session.result?.reason==="fix-specification-blocked"&&session.fixSpecificationSet?.state==="attention"&&!session.pendingRun&&!session.campaign&&!session.baseline;
}

function dynamicSucceeded(method,outcome){
  if(!outcome||outcome.timedOut)return false;
  if(method==="command")return outcome.code===0;
  if(method==="http")return outcome.code===0&&Number(outcome.status)>=200&&Number(outcome.status)<400;
  if(method==="visual")return outcome.code===0&&outcome.assessmentComplete===true&&Array.isArray(outcome.observations)&&outcome.observations.length>0&&outcome.observations.every(item=>item.screenshot||item.screenshotHash);
  return false;
}
function dynamicPreview(method,outcome){
  if(method==="command")return redactText([outcome.stdout,outcome.stderr].filter(Boolean).join("\n").slice(0,12000));
  if(method==="http")return redactText(String(outcome.body||"").slice(0,12000));
  if(method==="visual")return (outcome.observations||[]).map(item=>({viewport:item.viewport,state:item.state,url:item.url||null,screenshotHash:item.screenshotHash||null,screenshotBlobHash:item.screenshotBlobHash||null,assessedCriteria:item.assessedCriteria||[],assessmentSummary:item.assessmentSummary||null,assessmentThreadId:item.assessmentThreadId||null,assessmentTurnId:item.assessmentTurnId||null,assessmentModelId:item.assessmentModelId||null,assessmentReasoningEffort:item.assessmentReasoningEffort||null,assessmentUsage:item.assessmentUsage||null,observation:item.observation||null}));
  return null;
}
function dynamicFindings(method,criterion,outcome,evidenceId){
  return (outcome?.findings||[]).map((item,index)=>({findingId:`finding-${crypto.createHash("sha256").update(`${criterion.checkerId}\0${criterion.criterionId}\0${evidenceId}\0${index}\0${item.claim||"dynamic finding"}`).digest("hex").slice(0,20)}`,checkerId:criterion.checkerId,criterionId:criterion.criterionId,severity:new Set(["critical","high","medium","low","info"]).has(item.severity)?item.severity:"medium",confidence:new Set(["high","medium","low"]).has(item.confidence)?item.confidence:"medium",confirmation:item.confirmation==="confirmed"?"confirmed":"hypothesis",state:"active",claim:String(item.claim||`${method} observation requires review.`),anchors:Array.isArray(item.anchors)?item.anchors:[],evidenceIds:[evidenceId],viewport:item.viewport||null,visualState:item.state||null}));
}
function dedupeFindings(values){
  const merged=new Map();
  for(const finding of values||[]){
    const anchors=(finding.anchors||[]).map(item=>({kind:item.kind||null,path:item.path||null,line:item.line||null,endLine:item.endLine||null,symbolId:item.symbolId||null,connectionId:item.connectionId||null}));
    const key=canonicalHash({checkerId:finding.checkerId,criterionId:finding.criterionId,claim:finding.claim,anchors,viewport:finding.viewport||null,visualState:finding.visualState||null});
    if(!merged.has(key)){merged.set(key,structuredClone(finding));continue;}
    const existing=merged.get(key);existing.evidenceIds=[...new Set([...(existing.evidenceIds||[]),...(finding.evidenceIds||[])])];existing.duplicateCount=Number(existing.duplicateCount||1)+1;
  }
  return [...merged.values()];
}
function evidenceTombstone(item,deletedAt,reason="retention"){
  const keep=["evidenceId","type","method","checkerId","criterionId","observedGeneration","projectFingerprint","path","fileHash","line","templateHash","state"];
  const result=Object.fromEntries(keep.filter(key=>item[key]!==undefined).map(key=>[key,item[key]]));
  return {...result,available:false,tombstone:{hash:item.blobHash||canonicalHash(item),reason,deletedAt}};
}
function inventoryForReviewedPaths(inventory, paths, {selection=false}={}){
  if(!inventory||!Array.isArray(paths))return inventory;
  const allowed=new Set(paths.map(String)),hasDescendant=value=>paths.some(item=>item.startsWith(`${value}/`));
  const entries=(inventory.entries||[]).map(item=>{
    const inScope=item.kind==="directory"?hasDescendant(item.path):allowed.has(item.path);
    if(inScope)return item;
    if(!selection&&!new Set(["included"]).has(item.coverage))return item;
    return {...item,coverage:"excluded",reason:item.reason||"outside-reviewed-scope"};
  });
  const coverage={included:0,excluded:0,unsupported:0,unreadable:0,truncated:inventory.truncated?1:0};
  for(const entry of entries)coverage[entry.coverage]=(coverage[entry.coverage]||0)+1;
  return {...inventory,entries,coverage,reviewedPaths:[...allowed].sort(),scopeFingerprint:canonicalHash(entries.map(item=>({path:item.path,kind:item.kind,coverage:item.coverage,hash:item.hash||null,size:item.size||null})))};
}
function structuredSessionIdFor(sessionId){
  const hex=crypto.createHash("sha256").update(`project-check-structured\0${sessionId}`).digest("hex").slice(0,32);
  return `check-${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
function semanticParts(session){return session?.scopeStrategy==="semantic-parts"||session?.mode==="semantic";}

class ProjectCheckSessionService extends EventEmitter {
  constructor(services = {}) {
    super();
    Object.assign(this, services);
    this.getInstructionLocale ||= ()=>"ru";
    this.instructionCatalog=new (require("../localization/instruction-catalog").InstructionCatalog)();
    this.fixSpecificationService ||= this.store ? new (require("./fix-specification-service").FixSpecificationService)({store:this.store}) : null;
    this.projectIdForRoot ||= root => canonicalHash(root).slice(0, 16);
    this.clock ||= () => new Date().toISOString();
    this.backgroundJobs = new Map();
  }
  setChatAdapter(adapter) {
    this.chatConversationService?.setAdapter(adapter);
    this.fixAnalysisService?.setAdapter(adapter);
    this.auditRunner?.setCheckerAdapter?.(adapter);
    this.checkAdvisorService?.setAdapter(adapter);
    this.fixSpecificationService?.setAdapter(adapter);
  }
  setLifecycleAdapter(adapter) { this.lifecycleAdapter = adapter || null; }
  setQueueAdapter(adapter) { this.queueAdapter = adapter || null; }
  setTurnControlAdapter(adapter) { this.turnControlAdapter = adapter || null; }
  catalog(projectRoot) { return this.checkerCatalogService ? this.checkerCatalogService.list(projectRoot) : listBuiltInCheckers(); }
  list(projectRoot) { return this.store.list(projectRoot); }
  get(projectRoot, sessionId) { return this.store.get(projectRoot, sessionId); }
  events(projectRoot, sessionId) { return this.store.eventsFor(projectRoot, sessionId); }
  changed(session, reason) { this.emit("changed", {projectId:session.projectId, sessionId:session.sessionId, revision:session.revision, reason}); return session; }
  async recordProgress(root,sessionId,work){
    const value=await this.store.update(root,sessionId,{commandId:`progress-${crypto.randomUUID()}`,type:"criterion-progress",data:work},next=>{
      if(work.state==="running"&&["paused","stopped"].includes(next.phase))throw Object.assign(new Error("Проверка приостановлена."),{code:"OPERATION_STOPPED"});
      next.currentWork={...work,updatedAt:this.clock()};return next;
    });return this.changed(value,"criterion-progress");
  }
  validateCommand(current, command) {
    if ((current.commandIds || []).includes(command.commandId)) return false;
    if (!String(command.commandId || "").trim()) throw Object.assign(new Error("commandId is required."), {code:"INVALID_PROJECT_CHECK_COMMAND"});
    assertExpectedRevision(current, command.expectedRevision);
    return true;
  }
  async update(root, session, command, type, updater, data = null) {
    const value = await this.store.update(root, session.sessionId, {expectedRevision:command.expectedRevision ?? session.revision, commandId:command.commandId, type, data, assertCurrent:command.assertEffectCurrent}, updater);
    return this.changed(value, type);
  }
  async commitRunBoundary(root,sessionId,{commandId,type,pendingKind,phases},updater){
    for(let attempt=0;attempt<12;attempt+=1){
      const latest=await this.get(root,sessionId),pending=latest.pendingRun||latest.suspendedPendingRun;
      if(!phases.includes(latest.phase)||pending?.kind!==pendingKind)return latest;
      try{return await this.store.update(root,sessionId,{expectedRevision:latest.revision,commandId,type},async next=>{
        const suspended=new Set(["paused","stopped"]).has(latest.phase),resumeAtBoundary=latest.phase==="paused"&&latest.pauseRequestedAt&&latest.resumeRequestedAt,value=await updater(next);
        if(suspended&&!resumeAtBoundary&&value.phase!==latest.phase){value.suspendedPhase=value.phase;value.suspendedPendingRun=value.pendingRun;value.phase=latest.phase;value.pendingRun=null;}
        return value;
      });}
      catch(error){if(error?.code!=="STALE_PROJECT_CHECK_REVISION")throw error;}
    }
    throw Object.assign(new Error("Project check run could not commit at a stable revision."),{code:"PROJECT_CHECK_BOUNDARY_BUSY"});
  }
  applyBoundaryControl(next){
    if(next.stopRequestedAt){next.suspendedPhase=next.phase;next.suspendedPendingRun=next.pendingRun;next.phase="stopped";next.pendingRun=null;next.stopRequestedAt=null;if(next.quickSeries){next.quickSeries.state="stopped";next.quickSeries.stopReason="user-stopped";}return next;}
    if(next.pauseRequestedAt&&next.resumeRequestedAt){next.pauseRequestedAt=null;next.resumeRequestedAt=null;next.suspendedPhase=null;next.suspendedPendingRun=null;return next;}
    if(next.pauseRequestedAt){next.suspendedPhase=next.phase;next.suspendedPendingRun=next.pendingRun;next.phase="paused";next.pendingRun=null;next.pauseRequestedAt=null;next.resumeRequestedAt=null;}
    return next;
  }
  async beginExternalRun(root,sessionId,kind,baseCommandId,phases){
    for(let attempt=0;attempt<12;attempt+=1){
      const latest=await this.get(root,sessionId),pending=latest.pendingRun||latest.suspendedPendingRun;
      if(!phases.includes(latest.phase)||pending?.kind!==kind||pending.stage!=="queued")return latest;
      if(["paused","stopped"].includes(latest.phase))return latest;
      try{return await this.store.update(root,sessionId,{expectedRevision:latest.revision,commandId:`${baseCommandId}:${kind}:executing`,type:`${kind}-executing`},next=>{next.pendingRun={...next.pendingRun,stage:"executing",startedAt:this.clock()};return next;});}
      catch(error){if(error?.code!=="STALE_PROJECT_CHECK_REVISION")throw error;}
    }
    throw Object.assign(new Error("External project-check run could not start at a stable revision."),{code:"PROJECT_CHECK_BOUNDARY_BUSY"});
  }

  backgroundKey(root, sessionId) { return `${root}\0${sessionId}`; }
  runBackgroundLifecycle(root,session,baseCommandId,runner){
    const kind=String(session.pendingRun?.kind||session.suspendedPendingRun?.kind||"project-check");
    if(!this.lifecycleAdapter?.run)return runner();
    return this.lifecycleAdapter.run({projectId:session.projectId,ownerId:session.sessionId,sessionId:session.sessionId,kind,baseCommandId,projectRoot:root,cyclePermit:this.queueAdapter?.cycleContext.getStore()?.permit||null},runner);
  }
  scheduleBackground(root, session, baseCommandId, runner, internal = {}) {
    if(this.queueAdapter)return this.queueAdapter.schedule(root,session,baseCommandId,runner,internal);
    const key = this.backgroundKey(root, session.sessionId), previous = this.backgroundJobs.get(key) || Promise.resolve();
    let job;
    job = previous.catch(() => {}).then(() => new Promise(resolve => setImmediate(resolve))).then(()=>this.runBackgroundLifecycle(root,session,baseCommandId,runner)).catch(error => this.failRun(root, session, baseCommandId, error)).finally(() => { if (this.backgroundJobs.get(key) === job) this.backgroundJobs.delete(key); });
    this.backgroundJobs.set(key, job);
    return session;
  }
  async waitForIdle(root, sessionId) {
    const key = this.backgroundKey(root, sessionId);
    while (this.backgroundJobs.get(key)) await this.backgroundJobs.get(key);
    return this.get(root, sessionId);
  }
  async checkpointForAccountSwitch(root,sessionId,{transactionId="account-switch"}={}){
    const key=this.backgroundKey(root,sessionId);
    if(!this.backgroundJobs.get(key)){const durable=await this.get(root,sessionId);return {resumable:durable.phase==="paused"&&durable.accountSwitchPending===true,root,sessionId:String(sessionId)};}
    let paused=null;
    for(let attempt=0;attempt<12;attempt+=1){
      const current=await this.get(root,sessionId);
      if(current.phase==="paused"){paused=current;break;}
      try{paused=await this.pause(root,sessionId,{commandId:`${transactionId}:pause:${sessionId}:${current.revision}`,expectedRevision:current.revision,accountSwitch:true});break;}
      catch(error){if(error?.code!=="STALE_PROJECT_CHECK_REVISION")throw error;}
    }
    if(!paused)throw Object.assign(new Error("Project check could not reach an account-switch pause boundary."),{code:"PROJECT_CHECK_ACCOUNT_SWITCH_BUSY"});
    await this.turnControlAdapter?.stop?.(sessionId,{projectId:paused.projectId,projectRoot:root});
    await this.waitForIdle(root,sessionId);
    paused=await this.get(root,sessionId);
    return {resumable:paused.phase==="paused"&&paused.accountSwitchPending===true,root,sessionId:String(sessionId)};
  }
  async resumeAfterAccountSwitch(root,sessionId,{transactionId="account-switch"}={}){
    const current=await this.get(root,sessionId);
    if(current.phase!=="paused"||current.accountSwitchPending!==true)return current;
    return this.resume(root,sessionId,{commandId:`${transactionId}:resume:${sessionId}:${current.revision}`,expectedRevision:current.revision});
  }

  async quickScopeFor(root, session, inventory) {
    const available = (inventory?.entries || []).filter(item => item.kind === "file" && item.coverage === "included").map(item => item.path);
    let implementationMap = session.implementationMap;
    let paths = available;
    if (session.scope.kind === "selection") {
      implementationMap = implementationMap || (this.implementationMapService ? await this.implementationMapService.map(root, inventory, session.scope.canvasSnapshot,{sessionId:session.sessionId}) : null);
      paths = [...new Set([...(implementationMap?.proposedPaths || []), ...(session.quickScope?.approvedDeltaPaths || [])])].filter(value => available.includes(value));
    }
    if(semanticParts(session)&&session.semanticBranches?.branches?.length){
      const passesPerBranch=Math.max(1,Number(session.semanticBranches.passesPerBranch)||1),branchIndex=Math.min(session.semanticBranches.branches.length-1,Math.floor(Number(session.quickSeries?.completedPasses||0)/passesPerBranch)),branch=session.semanticBranches.branches[branchIndex];
      paths=[...new Set([...(branch?.paths||[]),...(session.quickScope?.approvedDeltaPaths||[])])].filter(value=>available.includes(value));
    }
    if (!this.scopedContextService) throw Object.assign(new Error("Scoped quick context is unavailable."), {code:"QUICK_SCOPE_CONTEXT_UNAVAILABLE"});
    const bytes=(inventory.entries||[]).filter(item=>paths.includes(item.path)).reduce((sum,item)=>sum+Number(item.size||0),0);
    await this.checkpointService?.assertStorageBudget?.(root,session,{additionalBytes:bytes+1024*1024});
    const prepared=await this.scopedContextService.prepare(root,session,inventory,paths);
    return {implementationMap,quickScope:{...prepared,approvedDeltaPaths:[...(session.quickScope?.approvedDeltaPaths||[])]}};
  }

  async mutationProjection(root, current, changedPaths, {preserveGrantId = null} = {}) {
    const rawInventory = await this.inventoryService.scan(root,{exclusions:current.setup?.exclusions||[]}),inventory=inventoryForReviewedPaths(rawInventory,current.reviewedScope?.paths,{selection:current.scope.kind==="selection"}), generation = Number(current.generation || 0) + 1, touched = new Set((changedPaths || []).map(String));
    const currentHash = new Map((rawInventory.entries || []).filter(item=>item.kind === "file").map(item=>[item.path,item.hash || null]));
    const findings = (current.findings || []).map(finding => {
      let stale = false;
      const anchors = (finding.anchors || []).map(anchor => {
        if (!anchor.path) return anchor;
        const changed = touched.has(anchor.path) || (anchor.fileHash && currentHash.get(anchor.path) !== anchor.fileHash);
        if (changed) stale = true;
        return changed ? {...anchor,state:"stale"} : anchor;
      });
      return stale ? {...finding,state:"fixed-needs-recheck",anchors,staleAtGeneration:generation} : {...finding,anchors};
    });
    const evidence = (current.evidence || []).map(item => Number(item.observedGeneration || 0) <= Number(current.generation || 0) ? {...item,state:"stale",staleAtGeneration:generation} : item);
    const criteria = (current.criteria || []).map(item => ["passed-no-findings","produced-finding"].includes(item.state) ? {...item,state:"unverified",reason:"project-mutated",staleAtGeneration:generation} : item);
    const grants = (current.grants || []).map(grant => !grant.revokedAt && grant.grantId !== preserveGrantId ? this.grantService.revoke(grant, this.clock()) : grant);
    const implementationMap = current.scope.kind === "selection" && this.implementationMapService && current.mode === "structured" ? await this.implementationMapService.map(root,rawInventory,current.scope.canvasSnapshot,{sessionId:current.sessionId}) : current.implementationMap;
    const auditMap = this.auditMapLayer?.project({inventory,implementationMap,findings}) || null;
    return {generation,inventory,implementationMap,findings,evidence,criteria,grants,auditMap};
  }

  async create(projectRoot, input = {}, internal = {}) {
    internal.assertCurrent?.();
    const value = normalizeCreateInput(input);
    if (value.scopeKind === "selection" && !value.capsuleIds.length && !value.groupIds.length) throw Object.assign(new Error("Selection scope is empty."), {code:"EMPTY_PROJECT_CHECK_SCOPE"});
    const catalog=await this.catalog(projectRoot),requested=new Set(value.checkerIds),checkerSnapshots=catalog.filter(item=>requested.has(item.checkerId)).map(item=>structuredClone(item));
    if(checkerSnapshots.length!==requested.size)throw Object.assign(new Error("Unknown checker selected."),{code:"UNKNOWN_PROJECT_CHECKER"});
    if(internal.checkerSnapshotHash&&canonicalHash(checkerSnapshots)!==internal.checkerSnapshotHash)throw Object.assign(new Error("Selected checkers changed after preparation."),{code:"ADVISOR_CHECK_SETTINGS_CHANGED"});
    const requestedSessionId=internal.sessionId==null?null:String(internal.sessionId);
    if(requestedSessionId&&!/^check-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(requestedSessionId))throw Object.assign(new Error("Internal project-check session ID is invalid."),{code:"INVALID_PROJECT_CHECK_SESSION_ID"});
    const now = this.clock(), sessionId = requestedSessionId||`check-${crypto.randomUUID()}`;
    const canvasSnapshot = this.canvasScopeService ? await this.canvasScopeService.snapshot(projectRoot, {kind:value.scopeKind, capsuleIds:value.capsuleIds, groupIds:value.groupIds}) : null;
    const setup = {goal:value.goal, comments:value.comments, exclusions:value.exclusions,protectedPaths:value.protectedPaths, attachments:value.attachments,participationMode:value.participationMode,permissionMode:value.permissionMode,retryBudget:value.retryBudget, allowedMethods:value.allowedMethods, visual:value.visual, network:value.network, checkerPolicies:value.checkerPolicies, endpoints:value.endpoints, dataClasses:value.dataClasses,dynamic:value.dynamic,finalChecksEnabled:value.finalChecksEnabled,roleProfiles:value.roleProfiles,specConsistencyEnabled:value.specConsistencyEnabled};
    const scope = {kind:value.scopeKind, capsuleIds:value.capsuleIds, groupIds:value.groupIds, revision:1, hash:canonicalHash({kind:value.scopeKind, capsuleIds:value.capsuleIds, groupIds:value.groupIds, canvasHash:canvasSnapshot?.hash || null}), canvasSnapshot};
    const quickPlan = value.mode !== "structured" ? {revision:1, criteria:[], dynamicMethods:[], hash:canonicalHash({mode:value.mode,scopeStrategy:value.scopeStrategy,instructionHash:canonicalHash(value.instruction), scopeHash:scope.hash})} : null;
    const storageBudget = this.checkpointService?.assignBudget ? await this.checkpointService.assignBudget(projectRoot, sessionId) : null;
    const modernContract=Boolean(this.checkBriefService&&this.findingReviewService&&this.checkAdvisorService);
    const session = {
      schemaVersion:modernContract?2:1, fixSpecificationVersion:modernContract&&value.mode==="structured"?1:null,fixSpecificationSet:null,fixSpecificationHistory:[],sessionId, projectId:this.projectIdForRoot(projectRoot), revision:1, eventSequence:1,
      title:value.title, mode:value.mode, scopeStrategy:value.scopeStrategy, phase:"draft", createdAt:now, updatedAt:now,
      instruction:value.instruction, instructionHash:canonicalHash(value.instruction), setup, scope, canvasScopeDelta:null, reviewedScope:null,
      checkerSnapshots, checkerSnapshotHash:canonicalHash(checkerSnapshots), criteriaPlan:quickPlan, dynamicPlan:null, grants:[], generation:0, storageBudget, quickScope:null, quickScopeDelta:null,attachmentScope:null,
      reviewPolicyDefault:value.reviewPolicyDefault,auditPass:{pass:1,reviewPolicy:value.reviewPolicyDefault,reviewPolicyFrozenAt:null},
      checkBrief:null,checkSetup:null,advisorConversation:{conversationId:null,messages:[],phase:"preparation"},findingReview:null,findingReviewSnapshot:null,contextReceipts:[],
      quickSeries:value.mode !== "structured" ? {conversationId:`pending-${crypto.randomUUID()}`, totalPasses:semanticParts(value)?0:value.totalPasses, completedPasses:0, passes:[], messages:[], state:"draft", stopReason:null} : null,
      semanticBranches:semanticParts(value) ? {state:"draft",passesPerBranch:value.totalPasses,summary:null,branches:[],analysis:null} : null,
      inventory:null, implementationMap:null, auditMap:null, criteria:[], findings:[], evidence:[], runtimeGaps:[],
      quickPassJournals:[],fixAnalysis:null, fixProposals:[], decisions:[], fixPlan:null, implementationPlan:null, campaign:null, baselinePreflight:null, baseline:null, recheck:null, commitResult:null, report:null, result:null, pendingRun:null, commandIds:[]
    };
    session.checkBrief=this.checkBriefService?.create(session)||null;session.checkSetup=this.checkBriefService?.setup(session)||null;
    const instructionSet=require("./instruction-parts").capture(this.getInstructionLocale(),this.instructionCatalog);
    if(instructionSet)Object.assign(session,{instructionSet,instructionSetHash:instructionSet.hash});
    if(internal.assistantCreation)session.assistantCreation=structuredClone(internal.assistantCreation);
    await this.store.create(projectRoot, session,{assertCurrent:internal.assertCurrent});
    return this.changed(session, "created");
  }

  async launch(projectRoot, sessionId, command = {}) {
    const current = await this.get(projectRoot, sessionId); if (!this.validateCommand(current, command)) return current;
    if(Number(current.schemaVersion||1)>=2)return this.startProjectCheck(projectRoot,sessionId,command,current);
    if (current.phase !== "draft") throw Object.assign(new Error("Project check can launch only from draft."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const started = await this.update(projectRoot, current, command, "launch", next => {
      const semantic=semanticParts(next);
      next.phase = semantic ? "analyzing-parts" : next.mode === "quick" ? "auditing" : "mapping-scope";
      const kind=semantic?"semantic-analysis":next.mode==="quick"?"quick-series":"scope-mapping",queued=kind!=="scope-mapping";
      next.pendingRun = {kind, commandId:command.commandId, stage:queued?"queued":undefined, queuedAt:queued?this.clock():undefined, startedAt:queued?undefined:this.clock()};
      if (next.quickSeries) next.quickSeries.state = semantic?"analyzing":"running";
      return next;
    }, {scopeHash:current.scope.hash, checkerSnapshotHash:current.checkerSnapshotHash});
    return this.scheduleBackground(projectRoot, started, command.commandId, () => semanticParts(started)?this.runSemanticAnalysis(projectRoot,started,command.commandId):started.mode === "quick" ? this.runQuickSeries(projectRoot, started, command.commandId):this.prepareScope(projectRoot, started, command.commandId));
  }

  async sendCheckAdvisorMessage(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    const message=String(command.message||"").trim();if(!message)throw Object.assign(new Error("Advisor message is required."),{code:"INVALID_PROJECT_CHECK_INPUT"});
    if(["draft","reviewing-check-brief"].includes(current.phase)){
      const result=await this.checkAdvisorService.runPreparation({session:current,projectRoot:root,message,operationId:command.commandId}),updated=result.response.output.briefMarkdown;
      const brief=typeof updated==="string"&&updated.trim()?this.checkBriefService.revise(current.checkBrief,updated,{author:"advisor",at:this.clock()}):current.checkBrief;
      return this.update(root,current,command,"check-advisor-message",next=>{next.checkBrief=brief;next.advisorConversation=result.conversation;next.phase=result.response.output.outcome==="needs-user"?"reviewing-check-brief":"draft";next.pendingAdvisorQuestion=result.response.output.outcome==="needs-user"?String(result.response.output.question||result.response.output.message||""):null;return next;},{phase:"preparation",outcome:result.response.output.outcome});
    }
    if(current.phase==="reviewing-findings"){
      const result=await this.checkAdvisorService.runReview({session:current,projectRoot:root,message,operationId:command.commandId});let review=current.findingReview;
      const byKey=new Map((review?.groups||[]).map(group=>[group.key,group.groupId]));
      for(const proposal of result.response.output.proposals){const groupId=byKey.get(String(proposal.groupKey||""));if(groupId)review=this.findingReviewService.setDisposition(review,{groupId,disposition:proposal.disposition,reason:proposal.reason},{at:this.clock()});}
      return this.update(root,current,command,"finding-review-advisor-message",next=>{next.findingReview=review;next.advisorConversation=result.conversation;return next;},{phase:"findings-review",proposalCount:result.response.output.proposals.length});
    }
    throw Object.assign(new Error("The check advisor is unavailable in the current phase."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
  }

  async startProjectCheck(root,sessionId,command={},knownCurrent=null){
    const current=knownCurrent||await this.get(root,sessionId);if(!knownCurrent&&!this.validateCommand(current,command))return current;
    if(!["draft","reviewing-check-brief"].includes(current.phase))throw Object.assign(new Error("Project check can start only from its prepared draft."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const brief=this.checkBriefService.freeze(current.checkBrief,{at:this.clock()}),setup=this.checkBriefService.setup(current);
    const started=await this.update(root,current,command,"project-check-started",next=>{next.checkBrief=brief;next.checkSetup=setup;next.pendingAdvisorQuestion=null;next.phase="preparing-check";next.pendingRun={kind:"check-preflight",commandId:command.commandId,stage:"queued",queuedAt:this.clock()};return next;},{briefHash:brief.hash,setupHash:setup.hash});
    return this.scheduleBackground(root,started,command.commandId,()=>this.runCheckPreflight(root,started,command.commandId),{assertCurrent:command.assertEffectCurrent});
  }

  async runCheckPreflight(root,current,baseCommandId){
    try{
      if((current.pendingRun||current.suspendedPendingRun)?.stage==="queued"){
        current=await this.beginExternalRun(root,current.sessionId,"check-preflight",baseCommandId,["preparing-check","paused","stopped"]);
        const pending=current.pendingRun||current.suspendedPendingRun;if(current.phase!=="preparing-check"||pending?.kind!=="check-preflight"||pending.stage!=="executing")return current;
      }
      await this.assertCanvasFresh(root,current);
      if(current.mode!=="structured"){
        const semantic=semanticParts(current),value=await this.commitRunBoundary(root,current.sessionId,{commandId:`${baseCommandId}:preflight`,type:"check-preflight-complete",pendingKind:"check-preflight",phases:["preparing-check","paused","stopped"]},next=>{next.phase=semantic?"analyzing-parts":"auditing";next.pendingRun={kind:semantic?"semantic-analysis":"quick-series",commandId:baseCommandId,stage:"queued",queuedAt:this.clock()};if(next.quickSeries)next.quickSeries.state=semantic?"analyzing":"running";return this.applyBoundaryControl(next);});
        const changed=this.changed(value,"check-preflight-complete");return semantic?this.runSemanticAnalysis(root,changed,baseCommandId):this.runQuickSeries(root,changed,baseCommandId);
      }
      const inventory=await this.inventoryService.scan(root,{exclusions:current.setup?.exclusions||[]}),implementationMap=current.scope.kind==="selection"&&this.implementationMapService?await this.implementationMapService.map(root,inventory,current.scope.canvasSnapshot,{sessionId:current.sessionId}):null,attachments=await this.explicitAttachments(root,current,inventory,{establish:true}),exclusions=current.setup.exclusions||[],excluded=value=>exclusions.some(item=>value===item||value.startsWith(`${item.replace(/\/$/u,"")}/`)),available=(inventory.entries||[]).filter(item=>item.kind==="file"&&item.coverage==="included"&&!excluded(item.path)).map(item=>item.path),paths=current.scope.kind==="selection"?[...new Set(implementationMap?.proposedPaths||[])].filter(item=>available.includes(item)):available;
      if(!paths.length)throw Object.assign(new Error("Prepared check has no readable files in scope."),{code:"EMPTY_PROJECT_CHECK_SCOPE"});
      const reviewedScope={schemaVersion:"ReviewedScopeSnapshot.v1",revision:Number(current.scope.revision||0)+1,paths,exclusions,attachments:structuredClone(attachments.snapshot.entries||[]),requestedScopeHash:current.scope.hash,frozenAt:this.clock()};reviewedScope.hash=canonicalHash(reviewedScope);
      const criteriaPlan=this.criteriaPlanService.build({checkerSnapshots:current.checkerSnapshots,scopeHash:reviewedScope.hash,setup:current.setup}),needsGrant=criteriaPlan.dynamicMethods.length>0;
      const branchPlan=semanticParts(current)?await this.semanticBranchService.analyze({session:current,projectRoot:root,inventory:inventoryForReviewedPaths(inventory,paths,{selection:true}),implementationMap}):null;
      if(branchPlan){const covered=new Set(branchPlan.branches.flatMap(item=>item.paths||[])),remaining=paths.filter(item=>!covered.has(item));if(remaining.length)branchPlan.branches.push({branchId:`semantic-remainder-${crypto.randomUUID()}`,title:"Остальная область",instruction:"Проверь оставшиеся файлы в рамках общего задания.",paths:remaining,rejectedPaths:[],state:"pending",completedPasses:0});}
      const value=await this.commitRunBoundary(root,current.sessionId,{commandId:`${baseCommandId}:preflight`,type:"check-preflight-complete",pendingKind:"check-preflight",phases:["preparing-check","paused","stopped"]},next=>{next.inventory=inventoryForReviewedPaths(inventory,paths,{selection:next.scope.kind==="selection"});next.implementationMap=implementationMap?{...implementationMap,reviewedPaths:paths}:null;next.attachmentScope=attachments.snapshot;next.reviewedScope=reviewedScope;if(branchPlan)next.semanticBranches={...next.semanticBranches,...branchPlan,state:"ready"};next.criteriaPlan=criteriaPlan;next.dynamicPlan={revision:criteriaPlan.revision,hash:criteriaPlan.hash,methods:criteriaPlan.dynamicMethods};next.criteria=criteriaPlan.criteria;next.auditPass={...(next.auditPass||{pass:1}),reviewPolicy:next.reviewPolicyDefault||"automatic",reviewPolicyFrozenAt:this.clock()};next.phase=needsGrant?"waiting-permission":"auditing";next.pendingRun=needsGrant?null:{kind:"structured-audit",commandId:baseCommandId,stage:"queued",queuedAt:this.clock()};return this.applyBoundaryControl(next);});
      const changed=this.changed(value,"check-preflight-complete");return needsGrant?this.continueAutomaticProjectWrite(root,changed,baseCommandId):this.runStructuredAudit(root,changed,baseCommandId,false);
    }catch(error){return await this.recordCanvasScopeDelta(root,current,baseCommandId,error)||this.failRun(root,current,baseCommandId,error);}
  }
  importChecker(root,command={}){return this.checkerCatalogService.import(root,command);}
  copyChecker(root,command={}){return this.checkerCatalogService.copyToCustom(root,command);}

  async addChatProposal(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    const text=String(command.text||"").trim();if(!text||text.length>20000)throw Object.assign(new Error("Chat addition must contain 1-20000 characters."),{code:"INVALID_PROJECT_CHECK_CHAT_ADDITION"});
    const proposal={proposalId:`proposal-${crypto.randomUUID()}`,text,state:"pending",createdAt:this.clock(),createdForGeneration:current.generation};
    return this.update(root,current,command,"chat-proposal-added",next=>{next.chatProposals=[...(next.chatProposals||[]),proposal];const message={role:"user",kind:"proposal",proposalId:proposal.proposalId,text,at:proposal.createdAt};if(next.quickSeries)next.quickSeries.messages=[...(next.quickSeries.messages||[]),message];else{next.chatConversation||={conversationId:null,messages:[]};next.chatConversation.messages=[...(next.chatConversation.messages||[]),message];}return next;},{proposalId:proposal.proposalId});
  }

  async reviewChatProposal(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    const proposalId=String(command.proposalId||""),accepted=command.accepted===true,proposal=(current.chatProposals||[]).find(item=>item.proposalId===proposalId);
    if(!proposal||proposal.state!=="pending")throw Object.assign(new Error("Chat proposal is not awaiting review."),{code:"PROJECT_CHECK_CHAT_PROPOSAL_UNAVAILABLE"});
    return this.update(root,current,command,"chat-proposal-reviewed",next=>{const at=this.clock();next.chatProposals=(next.chatProposals||[]).map(item=>item.proposalId===proposalId?{...item,state:accepted?"accepted":"rejected",reviewedAt:at}:item);if(accepted)next.instructionAdditions=[...(next.instructionAdditions||[]),{proposalId,text:proposal.text,acceptedAt:at,appliesAfterGeneration:next.generation}];const message={role:"assistant",kind:"proposal-review",proposalId,text:accepted?"Добавление принято и войдёт в следующий запуск проверки.":"Добавление отклонено; план и охват не изменены.",at};if(next.quickSeries)next.quickSeries.messages=[...(next.quickSeries.messages||[]),message];else{next.chatConversation||={conversationId:null,messages:[]};next.chatConversation.messages=[...(next.chatConversation.messages||[]),message];}return next;},{proposalId,accepted});
  }

  async proposeFindingFix(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    if(!["reviewing-audit","attention"].includes(current.phase))throw Object.assign(new Error("A finding fix can be proposed only after an audit."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const findingId=String(command.findingId||""),finding=(current.findings||[]).find(item=>item.findingId===findingId);
    if(!finding||["false-positive","deferred","excluded","verified"].includes(finding.state))throw Object.assign(new Error("The finding is not active."),{code:"FINDING_NOT_ACTIVE"});
    const proposal={proposalId:`fix-proposal-${crypto.randomUUID()}`,findingId,state:"pending",kind:"finding-fix",createdAt:this.clock(),claim:finding.claim,writeHints:[...new Set((finding.anchors||[]).map(item=>item.path).filter(Boolean))]};
    return this.update(root,current,command,"finding-fix-proposed",next=>{next.fixProposals=[...(next.fixProposals||[]),proposal];next.chatConversation||={conversationId:null,messages:[]};next.chatConversation.messages=[...(next.chatConversation.messages||[]),{role:"assistant",kind:"finding-fix-proposal",proposalId:proposal.proposalId,findingId,text:`Предложение исправления подготовлено без записи в проект: ${finding.claim}`,at:proposal.createdAt}];return next;},{proposalId:proposal.proposalId,findingId});
  }

  async assertCanvasFresh(root, current) {
    if (current.scope.kind !== "selection" || !this.canvasScopeService) return;
    const latest = await this.canvasScopeService.snapshot(root, current.scope);
    if (latest.hash !== current.scope.canvasSnapshot?.hash) throw Object.assign(new Error("Canvas selection changed after setup review."), {code:"CANVAS_SCOPE_CHANGED", latestSnapshot:latest});
  }
  canvasScopeDelta(current,latest){
    const previous=current.scope.canvasSnapshot||{},changed=(before=[],after=[])=>{const old=new Map(before.map(item=>[item.id,item.objectVersion])),fresh=new Map(after.map(item=>[item.id,item.objectVersion]));return [...fresh].filter(([id,version])=>old.has(id)&&old.get(id)!==version).map(([id])=>id).sort();},added=(before=[],after=[])=>{const old=new Set(before);return after.filter(id=>!old.has(id)).sort();};
    return {state:"review-required",previousHash:previous.hash||null,latestHash:latest.hash,addedCapsuleIds:added(previous.capsuleIds||[],latest.capsuleIds||[]),removedCapsuleIds:added(latest.capsuleIds||[],previous.capsuleIds||[]),changedCapsuleIds:changed(previous.capsules,latest.capsules),addedGroupIds:added(previous.groupIds||[],latest.groupIds||[]),removedGroupIds:added(latest.groupIds||[],previous.groupIds||[]),changedGroupIds:changed(previous.groups,latest.groups),latestSnapshot:structuredClone(latest),detectedAt:this.clock()};
  }
  async recordCanvasScopeDelta(root,current,baseCommandId,error){
    if(error?.code!=="CANVAS_SCOPE_CHANGED"||!error.latestSnapshot)return null;
    const latest=await this.get(root,current.sessionId),delta=this.canvasScopeDelta(latest,error.latestSnapshot);
    const value=await this.store.update(root,latest.sessionId,{expectedRevision:latest.revision,commandId:`${baseCommandId}:canvas-scope-delta:${latest.revision}`,type:"canvas-scope-changed"},next=>{next.canvasScopeDelta=delta;next.pendingRun=null;next.phase="attention";next.result={status:"attention",reason:"canvas-scope-changed"};next.error=null;if(next.quickSeries){next.quickSeries.state="attention";next.quickSeries.stopReason="canvas-scope-changed";}return next;});
    return this.changed(value,"canvas-scope-changed");
  }
  async acceptCanvasScopeDelta(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    if(current.phase!=="attention"||current.result?.reason!=="canvas-scope-changed"||current.canvasScopeDelta?.state!=="review-required")throw Object.assign(new Error("Canvas scope delta is not awaiting review."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const latest=await this.canvasScopeService.snapshot(root,current.scope);
    if(latest.hash!==current.canvasScopeDelta.latestHash){const delta=this.canvasScopeDelta(current,latest);return this.update(root,current,command,"canvas-scope-changed-again",next=>{next.canvasScopeDelta=delta;next.result={status:"attention",reason:"canvas-scope-changed"};return next;},{latestHash:latest.hash});}
    const resumed=await this.update(root,current,command,"canvas-scope-delta-accepted",next=>{const revision=Number(next.scope.revision||0)+1,semantic=semanticParts(next);next.scope={...next.scope,revision,canvasSnapshot:structuredClone(latest),hash:canonicalHash({kind:next.scope.kind,capsuleIds:next.scope.capsuleIds,groupIds:next.scope.groupIds,canvasHash:latest.hash})};next.canvasScopeDelta={...next.canvasScopeDelta,state:"accepted",acceptedAt:this.clock()};next.inventory=null;next.implementationMap=null;next.auditMap=null;next.reviewedScope=null;next.criteria=[];next.findings=[];next.evidence=[];next.runtimeGaps=[];next.result=null;next.error=null;next.grants=(next.grants||[]).map(grant=>!grant.revokedAt?this.grantService.revoke(grant,this.clock()):grant);if(next.quickSeries){next.quickSeries={...next.quickSeries,totalPasses:semantic?0:next.quickSeries.totalPasses,completedPasses:0,passes:[],messages:[...(next.quickSeries.messages||[]),{role:"assistant",kind:"scope-refresh",text:"Выбранная область обновлена. Серия проверки начата заново на актуальном составе.",at:this.clock()}],state:semantic?"analyzing":"running",stopReason:null};next.quickScope=null;next.quickScopeDelta=null;next.pendingQuickMutations=null;next.criteriaPlan={revision:Number(next.criteriaPlan?.revision||0)+1,criteria:[],dynamicMethods:[],hash:canonicalHash({mode:next.mode,instructionHash:next.instructionHash,scopeHash:next.scope.hash})};if(semantic){next.semanticBranches={...next.semanticBranches,state:"draft",summary:null,branches:[],analysis:null};next.phase="analyzing-parts";next.pendingRun={kind:"semantic-analysis",commandId:command.commandId,stage:"queued",queuedAt:this.clock()};}else{next.phase="auditing";next.pendingRun={kind:"quick-series",commandId:command.commandId,stage:"queued",queuedAt:this.clock()};}}else{next.criteriaPlan=null;next.dynamicPlan=null;next.phase="mapping-scope";next.pendingRun={kind:"scope-mapping",commandId:command.commandId,startedAt:this.clock()};}return next;},{latestHash:latest.hash});
    if(Number(resumed.schemaVersion||1)>=2){
      const modern=await this.store.update(root,resumed.sessionId,{expectedRevision:resumed.revision,commandId:`${command.commandId}:modern-resume`,type:"canvas-scope-modern-resume"},next=>{next.phase="preparing-check";next.pendingRun={kind:"check-preflight",commandId:command.commandId,startedAt:this.clock()};return next;});
      return this.scheduleBackground(root,modern,command.commandId,()=>this.runCheckPreflight(root,modern,command.commandId));
    }
    return this.scheduleBackground(root,resumed,command.commandId,()=>semanticParts(resumed)?this.runSemanticAnalysis(root,resumed,command.commandId):resumed.mode==="quick"?this.runQuickSeries(root,resumed,command.commandId):this.prepareScope(root,resumed,command.commandId));
  }
  async explicitAttachments(root,current,inventory,{establish=false}={}){
    const requested=current.setup?.attachments||[],entries=[],managed=[];
    const byPath=new Map((inventory?.entries||[]).map(item=>[item.path,item]));
    for(const relative of requested){
      const inventoryEntry=byPath.get(relative);
      if(!inventoryEntry||inventoryEntry.kind!=="file"||inventoryEntry.coverage==="unreadable"||inventoryEntry.coverage==="excluded"){entries.push({relativePath:relative,name:path.basename(relative),status:"unavailable",reason:inventoryEntry?.coverage||"missing"});continue;}
      const absolute=path.resolve(root,...relative.split("/")),rootRelative=path.relative(path.resolve(root),absolute);
      if(rootRelative.startsWith("..")||path.isAbsolute(rootRelative)){entries.push({relativePath:relative,name:path.basename(relative),status:"unavailable",reason:"outside-policy"});continue;}
      let info;try{info=await fs.lstat(absolute);}catch(error){entries.push({relativePath:relative,name:path.basename(relative),status:"unavailable",reason:String(error.code||"unreadable")});continue;}
      if(info.isSymbolicLink()||!info.isFile()){entries.push({relativePath:relative,name:path.basename(relative),status:"unavailable",reason:"outside-policy"});continue;}
      if(info.size>25*1024*1024){entries.push({relativePath:relative,name:path.basename(relative),status:"unavailable",reason:"too-large"});continue;}
      let bytes;try{bytes=await fs.readFile(absolute);}catch(error){entries.push({relativePath:relative,name:path.basename(relative),status:"unavailable",reason:String(error.code||"unreadable")});continue;}
      const hash=crypto.createHash("sha256").update(bytes).digest("hex"),entry={relativePath:relative,name:path.basename(relative),size:bytes.length,hash,status:"included"};
      entries.push(entry);managed.push({name:entry.name,sourcePath:absolute,size:entry.size});
    }
    const snapshot={revision:Number(current.attachmentScope?.revision||0)+(establish?1:0),entries,hash:canonicalHash(entries)};
    // References are read-only context for this assignment. Refresh available
    // bytes and mark missing materials locally; write conflicts remain guarded
    // by the actual project mutation path, not by a reference snapshot.
    return {snapshot,managed};
  }
  async prepareScope(root, current, baseCommandId) {
    try {
      await this.assertCanvasFresh(root, current);
      const inventory = await this.inventoryService.scan(root,{exclusions:current.setup?.exclusions||[]});
      const implementationMap = current.scope.kind === "selection" && this.implementationMapService ? await this.implementationMapService.map(root, inventory, current.scope.canvasSnapshot,{sessionId:current.sessionId}) : null,attachments=await this.explicitAttachments(root,current,inventory,{establish:true});
      const value = await this.commitRunBoundary(root,current.sessionId,{commandId:`${baseCommandId}:scope`,type:"scope-mapped",pendingKind:"scope-mapping",phases:["mapping-scope","paused","stopped"]}, next => {
        next.inventory = inventory; next.implementationMap = implementationMap;next.attachmentScope=attachments.snapshot; next.findings = implementationMap?.findings || []; next.evidence = implementationMap?.evidence || [];
        next.phase = "reviewing-scope"; next.pendingRun = null; next.auditMap = this.auditMapLayer?.project({inventory, implementationMap, findings:next.findings}) || null; return this.applyBoundaryControl(next);
      });
      return this.changed(value, "reviewing-scope");
    } catch (error) { return await this.recordCanvasScopeDelta(root,current,baseCommandId,error)||this.failRun(root, current, baseCommandId, error); }
  }
  async reviewScope(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if (current.phase !== "reviewing-scope") throw Object.assign(new Error("Scope is not awaiting review."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const exclusions=[...new Set([...(current.setup.exclusions || []), ...(command.exclusions || []).map(String)])],excluded=path=>exclusions.some(item=>path===item||path.startsWith(`${item.replace(/\/$/u,"")}/`));
    const available = new Set((current.inventory?.entries || []).filter(item => item.kind === "file" && item.coverage === "included"&&!excluded(item.path)).map(item => item.path));
    const defaults = current.scope.kind === "selection" ? current.implementationMap?.proposedPaths || [] : [...available];
    const paths = [...new Set((command.paths || defaults).map(String))];
    if (paths.some(item => !available.has(item))) throw Object.assign(new Error("Reviewed scope contains unavailable paths."), {code:"INVALID_REVIEWED_SCOPE"});
    const reviewedScope = {revision:Number(current.scope.revision || 0) + 1, paths, exclusions,attachments:structuredClone(current.attachmentScope?.entries||[])};
    reviewedScope.hash = canonicalHash(reviewedScope);
    const criteriaPlan = this.criteriaPlanService.build({checkerSnapshots:current.checkerSnapshots, scopeHash:reviewedScope.hash, setup:current.setup});
    return this.update(root, current, command, "scope-reviewed", next => {
      next.reviewedScope = reviewedScope; if (next.implementationMap) next.implementationMap.reviewedPaths = paths;
      next.inventory=inventoryForReviewedPaths(next.inventory,paths,{selection:next.scope.kind==="selection"});
      next.criteriaPlan = criteriaPlan; next.dynamicPlan = {revision:criteriaPlan.revision, hash:criteriaPlan.hash, methods:criteriaPlan.dynamicMethods};
      next.criteria = criteriaPlan.criteria; next.phase = "reviewing-plan"; return next;
    }, {scopeHash:reviewedScope.hash});
  }
  async reviewPlan(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if (current.phase !== "reviewing-plan") throw Object.assign(new Error("Plan is not awaiting review."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const plan = command.plan ? this.criteriaPlanService.revise(current.criteriaPlan, command.plan) : current.criteriaPlan;
    const needsGrant = plan.dynamicMethods.length > 0;
    const reviewed = await this.update(root, current, command, "plan-reviewed", next => {
      next.criteriaPlan = plan; next.dynamicPlan = {revision:plan.revision, hash:plan.hash, methods:plan.dynamicMethods}; next.criteria = plan.criteria;
      next.phase = needsGrant ? "waiting-permission" : "auditing"; next.pendingRun = needsGrant ? null : {kind:"structured-audit", commandId:command.commandId, stage:"queued",queuedAt:this.clock()}; return next;
    }, {planHash:plan.hash});
    return needsGrant ? this.continueAutomaticProjectWrite(root,reviewed,command.commandId) : this.scheduleBackground(root, reviewed, command.commandId, () => this.runStructuredAudit(root, reviewed, command.commandId, false));
  }
  grantSpecification(current, grantType = "dynamic-execution") {
    const type=String(grantType||"dynamic-execution"),methods=current.dynamicPlan?.methods||[];
    if(type==="dynamic-execution")return {
      capabilities:[...new Set(methods.map(item=>item.method))],
      endpoints:[...new Set(methods.flatMap(item=>item.endpoints||[]))],
      dataClasses:[...new Set(methods.map(item=>item.dataClass).filter(Boolean))],
      sideEffects:[...new Set(methods.flatMap(item=>item.sideEffects||[]))]
    };
    if(type==="quick-write")return {
      capabilities:["quick-write"],endpoints:[],dataClasses:[...new Set(current.setup?.dataClasses||[])],
      sideEffects:[...new Set((current.pendingQuickMutations?.mutations||[]).flatMap(item=>item.sideEffects||[]))]
    };
    if(type==="fix-campaign")return {capabilities:["fix-campaign"],endpoints:[],dataClasses:[...new Set(current.setup?.dataClasses||[])],sideEffects:[]};
    throw Object.assign(new Error("Unknown capability grant type."),{code:"INVALID_CAPABILITY_GRANT"});
  }
  async continueAutomaticProjectWrite(root,current,baseCommandId){
    let type=null;
    if(current.phase==="waiting-permission")type=current.pendingQuickMutations?"quick-write":"dynamic-execution";
    else if(current.phase==="integration-verify"&&current.recheckNeedsDynamicGrant)type="dynamic-execution";
    else if(current.phase==="preparing-campaign"&&current.baselinePreflight?.state==="ready")type="fix-campaign";
    if(!type||!automaticGrantReviewAllowed(current,type,this.grantSpecification(current,type)))return current;
    const granted=await this.grant(root,current.sessionId,{expectedRevision:current.revision,commandId:`${baseCommandId}:automatic-${type}-grant`,grantType:type,planHash:type==="fix-campaign"?current.fixPlan?.hash:undefined,mainProcessReviewed:true});
    const grant=this.latestGrant(granted,type);
    if(!grant)return granted;
    if(type==="dynamic-execution")return current.phase==="integration-verify"
      ?this.finalRecheck(root,granted.sessionId,{expectedRevision:granted.revision,commandId:`${baseCommandId}:automatic-final-recheck`})
      :granted;
    if(type==="quick-write")return this.applyQuickMutations(root,granted.sessionId,{expectedRevision:granted.revision,commandId:`${baseCommandId}:automatic-quick-write-apply`,grantId:grant.grantId});
    return this.startCampaign(root,granted.sessionId,{expectedRevision:granted.revision,commandId:`${baseCommandId}:automatic-campaign-start`,grantId:grant.grantId});
  }
  async grant(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    const grantType = command.grantType || "dynamic-execution";
    if(grantType==="fix-campaign")this.fixSpecificationService.assertReady(current);
    const exactGrant=this.grantSpecification(current,grantType);
    const expectedPlanHash = grantType === "fix-campaign" ? current.fixPlan?.hash : current.criteriaPlan?.hash;
    if (!expectedPlanHash || (command.planHash && command.planHash !== expectedPlanHash)) throw Object.assign(new Error("Capability grant plan is not the currently reviewed plan."), {code:"CAPABILITY_GRANT_MISMATCH", field:"planHash"});
    const allowedPhases = grantType === "fix-campaign" ? ["preparing-campaign"] : grantType === "quick-write" ? ["waiting-permission"] : ["waiting-permission", "integration-verify", "reauditing"];
    if (!allowedPhases.includes(current.phase)) throw Object.assign(new Error("Capability grant is not available in the current phase."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const grantScopeHash = grantType === "quick-write" ? current.quickScope?.hash || current.scope.hash : current.reviewedScope?.hash || current.scope.hash;
    const grant = this.grantService.issue({sessionId:current.sessionId, generation:current.generation, type:grantType, scopeHash:grantScopeHash, planHash:expectedPlanHash, ...exactGrant, projectFull:current.setup?.permissionMode==="project-full", reviewed:command.mainProcessReviewed === true});
    const value = await this.update(root, current, command, "grant-issued", next => { next.grants = [...(next.grants || []), grant]; if (next.phase === "waiting-permission" && grant.type === "dynamic-execution") { next.phase = "auditing"; next.pendingRun = {kind:"structured-audit", commandId:command.commandId,stage:"queued",queuedAt:this.clock()}; }if(next.phase==="integration-verify"&&grant.type==="dynamic-execution")next.recheckNeedsDynamicGrant=false; return next; }, {grantId:grant.grantId});
    return current.phase === "waiting-permission" && grant.type === "dynamic-execution" ? this.scheduleBackground(root, value, command.commandId, () => this.runStructuredAudit(root, value, command.commandId, false)) : value;
  }
  latestGrant(session, type) { return [...(session.grants || [])].reverse().find(item => item.type === type && !item.revokedAt) || null; }

  consumeGrant(next, grantId) {
    if (!grantId) return;
    next.grants = (next.grants || []).map(grant => grant.grantId === grantId ? this.grantService.consume(grant, this.clock()) : grant);
  }

  async runStructuredAudit(root, current, baseCommandId, reauditing = false) {
    try {
      const pendingKind=reauditing?"final-recheck":"structured-audit";
      if((current.pendingRun||current.suspendedPendingRun)?.stage==="queued"){
        current=await this.beginExternalRun(root,current.sessionId,pendingKind,baseCommandId,[reauditing?"reauditing":"auditing","paused","stopped"]);
        const pending=current.pendingRun||current.suspendedPendingRun;if(current.phase!==(reauditing?"reauditing":"auditing")||pending?.kind!==pendingKind||pending.stage!=="executing")return current;
      }
      await this.assertCanvasFresh(root,current);
      await this.checkpointService?.assertStorageBudget?.(root,current,{additionalBytes:Math.max(1,(current.checkerSnapshots?.length||0)+(current.dynamicPlan?.methods?.length||0))*1024*1024});
      const rawInventory = await this.inventoryService.scan(root,{exclusions:current.setup?.exclusions||[]}),inventory=inventoryForReviewedPaths(rawInventory,current.reviewedScope?.paths,{selection:current.scope.kind==="selection"});
      const attachments=await this.explicitAttachments(root,current,rawInventory,{establish:!current.attachmentScope});
      const freshMap=current.scope.kind==="selection"&&this.implementationMapService?await this.implementationMapService.map(root,rawInventory,current.scope.canvasSnapshot,{sessionId:current.sessionId}):current.implementationMap;
      const includedCriteria=new Set((current.criteriaPlan?.criteria||[]).filter(item=>item.state==="included").map(item=>`${item.checkerId}\0${item.criterionId}`));
      const staticSnapshots = current.checkerSnapshots.map(checker => ({...checker, criteria:checker.criteria.filter(item => {const definition=typeof item==="string"?{criterionId:item,method:"static-read"}:item;return (definition.method||"static-read")==="static-read"&&includedCriteria.has(`${checker.checkerId}\0${definition.criterionId}`);})})).filter(checker => checker.criteria.length);
      const reviewContext={instruction:current.instruction,goal:current.setup?.goal||"",comments:current.setup?.comments||"",acceptedAdditions:(current.instructionAdditions||[]).map(item=>item.text)};
      const branches=semanticParts(current)?current.semanticBranches?.branches||[]:[];
      if(semanticParts(current)&&!branches.length)throw Object.assign(new Error("Смысловые части не были подготовлены перед проверкой."),{code:"PROJECT_CHECK_SEMANTIC_BRANCHES_MISSING"});
      let audit;
      if(!branches.length)audit=await this.auditRunner.run({projectRoot:root, sessionId:current.sessionId, inventory, checkerSnapshots:staticSnapshots, generation:current.generation + 1, allowedPaths:current.reviewedScope?.paths || null,reviewContext,attachments:attachments.managed,onProgress:work=>this.recordProgress(root,current.sessionId,work)});
      else{
        audit={criteria:[],findings:[],evidence:[],runtimeGaps:[],effectiveCoverage:{...inventory.coverage}};
        for(const branch of branches){
          const scoped=inventoryForReviewedPaths(inventory,branch.paths,{selection:true}),branchInventory={...scoped,fingerprint:scoped.scopeFingerprint};
          const part=await this.auditRunner.run({projectRoot:root,sessionId:current.sessionId,inventory:branchInventory,checkerSnapshots:staticSnapshots,generation:current.generation+1,allowedPaths:branch.paths,onProgress:work=>this.recordProgress(root,current.sessionId,{...work,branchTitle:branch.title}),reviewContext:{...reviewContext,instruction:`${reviewContext.instruction}\n\nСмысловая часть «${branch.title}»: ${branch.instruction}`},attachments:attachments.managed});
          audit.criteria.push(...part.criteria.map(item=>({...item,semanticBranchId:branch.branchId})));
          audit.findings.push(...part.findings.map(item=>({...item,semanticBranchId:branch.branchId})));
          audit.evidence.push(...part.evidence.map(item=>({...item,semanticBranchId:branch.branchId})));
          audit.runtimeGaps.push(...part.runtimeGaps.map(item=>({...item,semanticBranchId:branch.branchId})));
        }
        audit.effectiveCoverage.unreadable=Number(audit.effectiveCoverage.unreadable||0)+audit.runtimeGaps.filter(item=>item.reason==="unreadable-during-audit"||item.reason==="changed-after-inventory").length;
        audit.effectiveCoverage.truncated=Number(audit.effectiveCoverage.truncated||0)+audit.runtimeGaps.filter(item=>item.reason==="model-context-file-truncated"||item.reason==="model-context-budget-exceeded").length;
      }
      if(freshMap?.findings?.length){audit.findings=[...freshMap.findings,...audit.findings];audit.evidence=[...freshMap.evidence,...audit.evidence];}
      for (const method of current.dynamicPlan?.methods || []) {
        const criterion = {checkerId:method.checkerId, criterionId:method.criterionId, method:method.method, evidenceIds:[]};
        await this.recordProgress(root,current.sessionId,{...criterion,state:"running"});
        try {
          const outcome = await this.methodRunner.run({projectRoot:root, session:current, plan:current.criteriaPlan, grant:this.latestGrant(current, "dynamic-execution"), specification:method});
          const durableOutcome=structuredClone(outcome);
          if(method.method==="visual")for(const observation of durableOutcome.observations||[]){if(observation.screenshot){const screenshot=Buffer.from(observation.screenshot,"base64"),screenshotBlob=await this.store.putBlob(root,current.sessionId,screenshot);observation.screenshotBlobHash=screenshotBlob.hash;delete observation.screenshot;}}
          const blob = await this.store.putBlob(root, current.sessionId, JSON.stringify(durableOutcome));
           const proof = {evidenceId:`ev-method-${crypto.randomUUID()}`, type:`${method.method}-observation`, method:method.method, checkerId:method.checkerId,criterionId:method.criterionId,observedGeneration:current.generation + 1, projectFingerprint:inventory.fingerprint, blobHash:blob.hash,available:true,modelId:outcome.modelId||null,reasoningEffort:outcome.reasoningEffort||null,usage:outcome.usage||null,preview:dynamicPreview(method.method,durableOutcome),outcome:{code:outcome.code??null,status:outcome.status??null,timedOut:Boolean(outcome.timedOut),outputLimited:Boolean(outcome.outputLimited),observationCount:Array.isArray(outcome.observations)?outcome.observations.length:null,assessmentComplete:outcome.assessmentComplete??null}};
           const methodFindings=dynamicFindings(method.method,criterion,outcome,proof.evidenceId);
           audit.evidence.push(proof);audit.findings.push(...methodFindings); criterion.evidenceIds = [proof.evidenceId]; criterion.state = methodFindings.length?"produced-finding":dynamicSucceeded(method.method,outcome)?"passed-no-findings":"unverified";if(criterion.state==="unverified")criterion.reason=`${method.method}-outcome-unverified`;
        } catch (error) { if(executionInterrupted(error))throw error;criterion.state = "blocked"; criterion.reason = String(error.code || "METHOD_BLOCKED"); }
        await this.recordProgress(root,current.sessionId,{...criterion,state:criterion.state});audit.criteria.push(criterion);
      }
      for(const planned of current.criteriaPlan?.criteria||[])if(!audit.criteria.some(item=>item.checkerId===planned.checkerId&&item.criterionId===planned.criterionId))audit.criteria.push(structuredClone(planned));
      const plannedByKey=new Map((current.criteriaPlan?.criteria||[]).map(item=>[`${item.checkerId}\0${item.criterionId}`,item]));
      audit.criteria=audit.criteria.map(item=>({...structuredClone(plannedByKey.get(`${item.checkerId}\0${item.criterionId}`)||{}),...item}));
      audit.findings=dedupeFindings(audit.findings);
      audit.result = computeResult({criteria:audit.criteria, findings:audit.findings, coverage:audit.effectiveCoverage || inventory.coverage,implementationSteps:reauditing?current.implementationPlan?.steps||[]:[]});
      let groupedForReview=null,groupingWarning=null;
      if(Number(current.schemaVersion||1)>=2&&audit.result.status!=="complete"){
        const groupingSession={...current,findings:audit.findings,evidence:audit.evidence,inventory,implementationMap:freshMap};
        try{groupedForReview=this.fixAnalysisService.group?await this.fixAnalysisService.group(groupingSession,root):this.fixAnalysisService.create(groupingSession);}
        catch(error){if(executionInterrupted(error))throw error;groupingWarning={code:error?.code||"FINDING_GROUPING_FALLBACK",message:String(error?.message||error)};groupedForReview=this.fixAnalysisService.create(groupingSession);}
      }
      const value = await this.commitRunBoundary(root,current.sessionId,{commandId:`${baseCommandId}:${reauditing ? "recheck" : "audit"}`,type:reauditing ? "recheck-result" : "audit-result",pendingKind:reauditing?"final-recheck":"structured-audit",phases:["auditing","reauditing","paused","stopped"]}, next => {
        this.consumeGrant(next, this.latestGrant(current, "dynamic-execution")?.grantId);
        next.generation += 1; next.inventory = {...inventory, coverage:audit.effectiveCoverage || inventory.coverage};next.attachmentScope=attachments.snapshot;next.implementationMap=freshMap?{...freshMap,reviewedPaths:next.reviewedScope?.paths||null}:freshMap; next.criteria = audit.criteria; next.findings = audit.findings; next.evidence = audit.evidence; next.runtimeGaps = audit.runtimeGaps || []; next.result = audit.result; next.pendingRun = null;
        next.auditMap = this.auditMapLayer?.project({inventory:next.inventory, implementationMap:next.implementationMap, findings:next.findings}) || null;
        if (reauditing) next.recheck = {...(current.recheck||{}), state:"complete", generation:next.generation, fingerprint:inventory.fingerprint, result:audit.result, comparison:{beforeFindings:current.recheck?.beforeFindings?.length||0,afterFindings:audit.findings.length}, at:this.clock()};
        if(audit.result.status==="complete")next.phase="complete";
        else if(Number(next.schemaVersion||1)>=2){
          if(reauditing)next.auditPass={pass:Number(next.auditPass?.pass||1)+1,reviewPolicy:next.reviewPolicyDefault||"automatic",reviewPolicyFrozenAt:this.clock()};
          const grouped=groupedForReview||this.fixAnalysisService.create(next);if(groupingWarning)next.groupingWarning=groupingWarning;
          if(!grouped.groups.length)next.phase="attention";
          else{
            next.fixAnalysis=grouped;next.findingReview=this.findingReviewService.create(next,grouped,{policy:next.auditPass?.reviewPolicy||next.reviewPolicyDefault});
            if(next.findingReview.policy==="required")next.phase="reviewing-findings";
            else{next.findingReviewSnapshot=this.findingReviewService.freeze(next.findingReview,next,{at:this.clock()});next.findings=this.findingReviewService.applyToFindings(next.findings,next.findingReviewSnapshot,{author:"canvas",at:this.clock()});next.phase="grouping-fixes";next.pendingRun={kind:"fix-analysis",commandId:baseCommandId,stage:"queued",queuedAt:this.clock()};}
          }
        }else next.phase="reviewing-audit";
        if (["complete", "attention"].includes(audit.result.status)) next.report = this.reportService?.create(next) || null;
        return this.applyBoundaryControl(next);
      });
      const changed = this.changed(value, reauditing ? "reaudit-complete" : "audit-complete");
      if (reauditing && changed.phase === "complete" && this.campaignCommitService) return await this.finalizeCampaign(root, changed, baseCommandId);
      if(changed.phase==="grouping-fixes"&&changed.pendingRun?.kind==="fix-analysis")return this.runFixAnalysis(root,changed,baseCommandId);
      return changed;
    } catch (error) { return this.failRun(root, current, baseCommandId, error); }
  }

  async finalizeCampaign(root, current, baseCommandId) {
    const commitResult = await this.campaignCommitService.finalize({projectRoot:root, session:current});
    const value = await this.store.update(root, current.sessionId, {expectedRevision:current.revision, commandId:`${baseCommandId}:commit`, type:"campaign-commit"}, next => {
      next.commitResult = commitResult;
      next.report = this.reportService?.create(next) || null;
      return next;
    });
    return this.changed(value, "campaign-commit-complete");
  }

  async runSemanticAnalysis(root,current,baseCommandId){
    let working=current;
    try{
      if((working.pendingRun||working.suspendedPendingRun)?.stage==="queued"){
        working=await this.beginExternalRun(root,working.sessionId,"semantic-analysis",baseCommandId,["analyzing-parts","paused","stopped"]);
        const pending=working.pendingRun||working.suspendedPendingRun;if(working.phase!=="analyzing-parts"||pending?.kind!=="semantic-analysis"||pending.stage!=="executing")return working;
      }
      await this.assertCanvasFresh(root,working);
      const inventory=await this.inventoryService.scan(root,{exclusions:working.setup?.exclusions||[]}),attachments=await this.explicitAttachments(root,working,inventory,{establish:!working.attachmentScope}),implementationMap=working.scope.kind==="selection"&&this.implementationMapService?await this.implementationMapService.map(root,inventory,working.scope.canvasSnapshot,{sessionId:working.sessionId}):null;
      const analyzed=await this.semanticBranchService.analyze({session:working,projectRoot:root,inventory,implementationMap}),passesPerBranch=Math.max(1,Number(working.semanticBranches?.passesPerBranch)||1),totalPasses=analyzed.branches.length*passesPerBranch;
      const value=await this.commitRunBoundary(root,working.sessionId,{commandId:`${baseCommandId}:semantic-analysis`,type:"semantic-branches-ready",pendingKind:"semantic-analysis",phases:["analyzing-parts","paused","stopped"]},next=>{
        next.inventory=inventory;next.attachmentScope=attachments.snapshot;next.implementationMap=implementationMap;next.semanticBranches={...next.semanticBranches,...analyzed,state:"running",passesPerBranch};next.quickSeries.totalPasses=totalPasses;next.quickSeries.state="running";next.phase="auditing";next.pendingRun={kind:"quick-series",commandId:baseCommandId,stage:"queued",pass:1,queuedAt:this.clock()};return this.applyBoundaryControl(next);
      });
      const changed=this.changed(value,"semantic-branches-ready");
      return changed.phase==="auditing"?this.scheduleBackground(root,changed,baseCommandId,()=>this.runQuickSeries(root,changed,baseCommandId)):changed;
    }catch(error){return await this.recordCanvasScopeDelta(root,working,baseCommandId,error)||this.failRun(root,working,baseCommandId,error);}
  }

  async runQuickSeries(root, current, baseCommandId) {
    let working = current;
    try {
      for (let index = current.quickSeries.completedPasses; index < current.quickSeries.totalPasses; index += 1) {
        if((working.pendingRun||working.suspendedPendingRun)?.stage==="queued"){
          working=await this.beginExternalRun(root,working.sessionId,"quick-series",`${baseCommandId}:pass-${index+1}`,["auditing","paused","stopped"]);
          const pending=working.pendingRun||working.suspendedPendingRun;if(working.phase!=="auditing"||pending?.kind!=="quick-series"||pending.stage!=="executing")return working;
        }
        await this.assertCanvasFresh(root,working);
        const rawInventory = await this.inventoryService.scan(root,{exclusions:working.setup?.exclusions||[]});
        const attachments=await this.explicitAttachments(root,working,rawInventory,{establish:!working.attachmentScope});
        await this.checkpointService?.assertStorageBudget?.(root,working,{additionalBytes:1024 * 1024});
        const scoped = await this.quickScopeFor(root,working,rawInventory), quickScope = scoped.quickScope,inventory=inventoryForReviewedPaths(rawInventory,quickScope.paths,{selection:working.scope.kind==="selection"});
        const allowedFileHashes=Object.fromEntries((rawInventory.entries||[]).filter(item=>item.kind==="file"&&quickScope.paths.includes(item.path)).map(item=>[item.path,item.hash||null]));
        const passesPerBranch=Math.max(1,Number(working.semanticBranches?.passesPerBranch)||1),branchIndex=semanticParts(working)?Math.min(working.semanticBranches.branches.length-1,Math.floor(index/passesPerBranch)):-1,branch=branchIndex>=0?working.semanticBranches.branches[branchIndex]:null;
        const effectiveInstruction=branch?`${working.instruction}\n\nТекущая смысловая часть: «${branch.title}». ${branch.instruction}\nПроверяй и исправляй только эту часть.`:working.instruction,effectiveInstructionHash=canonicalHash(effectiveInstruction),passSession=branch?{...working,effectiveInstruction}:working;
        const turn = await this.chatConversationService.runPass({session:passSession, pass:index + 1, projectRoot:root, contextRoot:quickScope.contextRoot, controlPlaneRoot:quickScope.controlPlaneRoot, allowedPaths:quickScope.paths,allowedFileHashes,attachments:attachments.managed,selectionContext:working.scope.kind==="selection"?{canvasSnapshot:working.scope.canvasSnapshot,implementationMap:scoped.implementationMap}:null});
        const output = turn.output,coverageGaps=Number(inventory.coverage.unsupported||0)+Number(inventory.coverage.unreadable||0)+Number(inventory.coverage.truncated||0),effectiveOutcome=output.outcome;
        const proposedPaths=[...new Set(output.proposedMutations.map(item=>String(item.path||"").replace(/\\/gu,"/").replace(/^\.\//u,"")))],allowed=new Set(quickScope.paths),scopeDeltaPaths=proposedPaths.filter(item=>!allowed.has(item)),highRiskEffects=[...new Set(output.proposedMutations.flatMap(item=>item.sideEffects||[]).filter(item=>HIGH_RISK.has(item)))];
        const transcriptBlob=await this.store.putBlob(root,working.sessionId,JSON.stringify({instruction:effectiveInstruction,instructionHash:effectiveInstructionHash,branchId:branch?.branchId||null,turn})),passEvidence={evidenceId:`ev-chat-${crypto.randomUUID()}`,type:"chat-check-turn",method:"model-review",observedGeneration:working.generation+1,projectFingerprint:inventory.fingerprint,instructionHash:effectiveInstructionHash,branchId:branch?.branchId||null,threadId:turn.threadId,turnId:turn.turnId,modelId:turn.modelId||null,reasoningEffort:turn.reasoningEffort||null,usage:turn.usage||null,summary:output.summary,limitations:[...output.limitations],blobHash:transcriptBlob.hash};
        const outputFindings=output.findings.map(item=>({...item,evidenceIds:[passEvidence.evidenceId]}));
        const pass = {pass:index + 1, state:effectiveOutcome, instructionHash:effectiveInstructionHash,branchId:branch?.branchId||null, turnId:turn.turnId,modelId:turn.modelId||null,reasoningEffort:turn.reasoningEffort||null,usage:turn.usage||null, summary:output.summary, findingCount:outputFindings.length, limitations:[...output.limitations,...(coverageGaps?[`Непроверенных областей: ${coverageGaps}`]:[])], projectFingerprint:inventory.fingerprint, completedAt:turn.at};
        working = await this.commitRunBoundary(root,working.sessionId,{commandId:`${baseCommandId}:pass-${index + 1}`,type:"quick-pass-result",pendingKind:"quick-series",phases:["auditing","paused","stopped"]}, next => {
          next.generation += 1; next.inventory = inventory;next.attachmentScope=attachments.snapshot; next.implementationMap=scoped.implementationMap;next.quickScope=quickScope;next.quickSeries.conversationId = turn.threadId; next.quickSeries.completedPasses = index + 1; next.quickSeries.passes.push(pass);next.pendingRun=null;
          next.quickSeries.messages.push({role:"user", text:effectiveInstruction, instructionHash:effectiveInstructionHash,branchId:branch?.branchId||null, pass:index + 1}, {role:"assistant", text:output.summary, outcome:effectiveOutcome,branchId:branch?.branchId||null, pass:index + 1});
          if(branch&&next.semanticBranches){const currentBranch=next.semanticBranches.branches[branchIndex],completedPasses=Number(currentBranch.completedPasses||0)+1,branchFinished=completedPasses>=passesPerBranch;next.semanticBranches.branches[branchIndex]={...currentBranch,completedPasses,state:effectiveOutcome!=="pass-complete"?"attention":output.proposedMutations.length?"waiting-permission":branchFinished?"complete":"running"};}
          next.findings = [...(next.findings || []), ...outputFindings];next.evidence=[...(next.evidence||[]),passEvidence]; next.result = {status:effectiveOutcome === "pass-complete" ? "series-running" : "attention", activeFindings:next.findings.filter(item => item.state !== "verified").length,gaps:coverageGaps,evidenceAudit:false};
          if(effectiveOutcome === "needs-decision"){next.pendingQuickMutations=null;next.quickScopeDelta=null;next.phase="attention";next.quickSeries.state="attention";next.quickSeries.stopReason="needs-decision";if(next.semanticBranches)next.semanticBranches.state="attention";next.result={status:"attention",reason:"needs-decision"};}
          else if(effectiveOutcome === "blocked" || effectiveOutcome === "findings"){next.pendingQuickMutations=null;next.quickScopeDelta=null;next.phase="attention";next.quickSeries.state="attention";next.quickSeries.stopReason=effectiveOutcome;if(next.semanticBranches)next.semanticBranches.state="attention";next.result={status:"attention",reason:effectiveOutcome,gaps:coverageGaps};}
          else if(highRiskEffects.length&&next.setup?.permissionMode!=="project-full"){next.pendingQuickMutations=null;next.quickScopeDelta=null;next.phase="attention";next.quickSeries.state="attention";next.quickSeries.stopReason="high-risk-requires-structured";if(next.semanticBranches)next.semanticBranches.state="attention";next.result={status:"attention",reason:"high-risk-requires-structured",effects:highRiskEffects};}
          else if (scopeDeltaPaths.length) {const availableByPath=new Map((rawInventory.entries||[]).filter(item=>item.kind==="file"&&item.coverage==="included").map(item=>[item.path,item])),mutationByPath=new Map(output.proposedMutations.map(item=>[item.path,item])),candidates=scopeDeltaPaths.map(path=>{const item=availableByPath.get(path),mutation=mutationByPath.get(path);return item&&mutation&&item.hash===mutation.expectedHash?{path:item.path,hash:item.hash,size:item.size}:null;}).filter(Boolean),candidatePaths=new Set(candidates.map(item=>item.path));next.quickScopeDelta={pass:index+1,requestedPaths:scopeDeltaPaths,mutations:output.proposedMutations,candidates,state:"review-required"};next.pendingQuickMutations=null;next.phase="attention";next.quickSeries.state="attention";next.quickSeries.stopReason="scope-delta-required";next.result={status:"attention",reason:"scope-delta-required",unavailablePaths:scopeDeltaPaths.filter(path=>!availableByPath.has(path)),hashMismatchPaths:scopeDeltaPaths.filter(path=>availableByPath.has(path)&&!candidatePaths.has(path))}; }
          else if (output.proposedMutations.length) { next.pendingQuickMutations = {pass:index + 1, mutations:output.proposedMutations}; next.phase = "waiting-permission"; next.quickSeries.state = "waiting-permission"; next.quickSeries.stopReason = "mutation-review"; }
          else if (index + 1 === next.quickSeries.totalPasses) { next.phase = "complete";next.pendingRun=null; next.quickSeries.state = "series-complete"; next.quickSeries.stopReason = null;if(next.semanticBranches)next.semanticBranches.state="complete";next.result={...next.result,status:coverageGaps?"attention":"series-complete",...(coverageGaps?{reason:"coverage-gaps"}:{}),completedPasses:next.quickSeries.completedPasses,totalPasses:next.quickSeries.totalPasses,evidenceAudit:false}; next.report = this.reportService?.create(next) || null; }
          else {next.phase="auditing";next.pendingRun={kind:"quick-series",commandId:baseCommandId,stage:"queued",pass:index+2,queuedAt:this.clock()};}
          if(next.phase!=="auditing")next.pendingRun=null;
          return this.applyBoundaryControl(next);
        });
        this.changed(working, "quick-pass");
        if(working.phase==="waiting-permission")return this.continueAutomaticProjectWrite(root,working,`${baseCommandId}:pass-${index+1}`);
        if (working.phase !== "auditing") return working;
        const latest=await this.get(root,working.sessionId);if(latest.phase==="paused"||latest.phase==="stopped")return latest;working=latest;
      }
      return working;
    } catch (error) { return await this.recordCanvasScopeDelta(root,working,baseCommandId,error)||this.failRun(root, working, baseCommandId, error); }
  }
  async approveQuickScopeDelta(root, sessionId, command = {}) {
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    if(current.phase!=="attention"||current.quickSeries?.stopReason!=="scope-delta-required"||!current.quickScopeDelta)throw Object.assign(new Error("Quick scope delta is not awaiting review."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const available=new Set((current.quickScopeDelta.candidates||[]).map(item=>item.path)),approved=[...new Set((command.paths||current.quickScopeDelta.requestedPaths).map(String))];
    if(approved.some(item=>!current.quickScopeDelta.requestedPaths.includes(item)||!available.has(item)))throw Object.assign(new Error("Quick scope delta contains unavailable paths."),{code:"INVALID_QUICK_SCOPE_DELTA"});
    return this.update(root,current,command,"quick-scope-delta-reviewed",next=>{const previousPaths=next.quickScope?.paths||[],paths=[...new Set([...previousPaths,...approved])].sort(),revision=Number(next.quickScope?.revision||0)+1,permitted=new Set(paths),mutations=(next.quickScopeDelta.mutations||[]).filter(item=>permitted.has(item.path));if(!mutations.length)throw Object.assign(new Error("Quick scope delta approval selected no applicable mutations."),{code:"INVALID_QUICK_SCOPE_DELTA"});next.quickScope={...next.quickScope,revision,paths,approvedDeltaPaths:[...new Set([...(next.quickScope?.approvedDeltaPaths||[]),...approved])],hash:canonicalHash({scopeHash:next.scope.hash,revision,paths})};next.grants=(next.grants||[]).map(grant=>grant.type==="quick-write"&&!grant.revokedAt?this.grantService.revoke(grant,this.clock()):grant);next.pendingQuickMutations={pass:next.quickScopeDelta.pass,mutations};next.quickScopeDelta={...next.quickScopeDelta,state:"approved",approvedPaths:approved,rejectedPaths:next.quickScopeDelta.requestedPaths.filter(path=>!approved.includes(path))};next.phase="waiting-permission";next.quickSeries.state="waiting-permission";next.quickSeries.stopReason="mutation-review";return next;});
  }
  async applyQuickMutations(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if (current.phase !== "waiting-permission" || !current.pendingQuickMutations) throw Object.assign(new Error("No quick mutations await review."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const grant = (current.grants || []).find(item => item.grantId === command.grantId);
    const started=await this.update(root,current,command,"quick-mutation-intent",next=>{next.pendingRun={kind:"quick-mutation",commandId:command.commandId,grantId:command.grantId,pass:next.pendingQuickMutations.pass,startedAt:this.clock()};return next;},{grantId:command.grantId,pass:current.pendingQuickMutations.pass});
    try{
      const journal = await this.quickPassJournal.apply(root, started, started.pendingQuickMutations.pass, started.pendingQuickMutations.mutations, grant, this.grantService);
      const projection=await this.mutationProjection(root,started,journal.records.map(item=>item.path)),lastPass=started.quickSeries.completedPasses>=started.quickSeries.totalPasses,semanticBoundary=semanticParts(started)&&started.quickSeries.completedPasses%Math.max(1,Number(started.semanticBranches?.passesPerBranch)||1)===0,needsRecheck=lastPass||semanticBoundary;
      const value = await this.store.update(root,started.sessionId,{expectedRevision:started.revision,commandId:`${command.commandId}:commit`,type:"quick-mutations-applied"},next=>{Object.assign(next,projection);this.consumeGrant(next,grant?.grantId);next.quickPassJournal=journal;next.quickPassJournals=[...(next.quickPassJournals||[]),journal];next.pendingQuickMutations=null;next.quickScopeDelta=null;if(needsRecheck){next.phase="attention";next.pendingRun=null;next.quickSeries.state="attention";next.quickSeries.stopReason="mutated-needs-recheck";if(next.semanticBranches){next.semanticBranches.state="attention";const branchIndex=Math.max(0,Math.ceil(next.quickSeries.completedPasses/next.semanticBranches.passesPerBranch)-1);next.semanticBranches.branches[branchIndex]={...next.semanticBranches.branches[branchIndex],state:"attention"};}next.result={status:"attention",reason:"mutated-needs-recheck",activeFindings:next.findings.filter(item=>item.state!=="verified").length};next.report=this.reportService?.create(next)||null;}else{next.phase="auditing";next.pendingRun={kind:"quick-series",commandId:command.commandId,stage:"queued",pass:next.quickSeries.completedPasses+1,queuedAt:this.clock()};next.quickSeries.state="running";}return next;});
      this.changed(value,"quick-mutations-applied");return needsRecheck?value:this.scheduleBackground(root,value,command.commandId,()=>this.runQuickSeries(root,value,command.commandId));
    }catch(error){const latest=await this.get(root,started.sessionId);if(latest.pendingRun?.kind==="quick-mutation")return this.reconcileQuickSeries(root,latest);throw error;}
  }
  async rollbackQuickPass(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    const outcome = await this.quickPassJournal.rollback(root, current, current.quickPassJournal || {});
    const changed=(current.quickPassJournal?.records||[]).filter(item=>!outcome.conflicts.includes(item.path)).map(item=>item.path),projection=changed.length?await this.mutationProjection(root,current,changed):null;
    return this.update(root, current, command, "quick-pass-rollback", next => { if(projection)Object.assign(next,projection);next.quickPassJournal = {...(next.quickPassJournal || {}), rollback:outcome};if(next.quickPassJournals?.length)next.quickPassJournals=next.quickPassJournals.map((item,index,array)=>index===array.length-1?{...item,rollback:outcome}:item);next.phase="attention";next.result = {status:"attention", reason:outcome.state === "attention"?"rollback-conflict":"rollback-needs-recheck"};return next; });
  }
  async transitionToStructured(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId);
    if((current.commandIds||[]).includes(command.commandId)){if(current.structuredSessionId)return this.get(root,current.structuredSessionId);return current;}
    if (!this.validateCommand(current, command)) return current;
    if (current.mode === "structured" || current.quickSeries?.stopReason !== "needs-decision") throw Object.assign(new Error("Quick series has no decision transition."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const targetSessionId=structuredSessionIdFor(current.sessionId),createInput={mode:"structured",title:current.title,instruction:current.instruction,goal:current.setup.goal,comments:current.setup.comments,exclusions:current.setup.exclusions,protectedPaths:current.setup.protectedPaths,attachments:current.setup.attachments,participationMode:current.setup.participationMode,permissionMode:current.setup.permissionMode,retryBudget:current.setup.retryBudget,allowedMethods:current.setup.allowedMethods,visual:current.setup.visual,network:current.setup.network,checkerPolicies:current.setup.checkerPolicies,endpoints:current.setup.endpoints,dataClasses:current.setup.dataClasses,dynamic:current.setup.dynamic,finalChecksEnabled:current.setup.finalChecksEnabled,roleProfiles:current.setup.roleProfiles,specConsistencyEnabled:current.setup.specConsistencyEnabled,scopeKind:current.scope.kind,capsuleIds:current.scope.capsuleIds,groupIds:current.scope.groupIds,checkerIds:current.checkerSnapshots.map(item=>item.checkerId)};
    let draft;try{draft=await this.get(root,targetSessionId);}catch(error){if(error?.code!=="PROJECT_CHECK_NOT_FOUND")throw error;try{draft=await this.create(root,createInput,{sessionId:targetSessionId});}catch(createError){if(createError?.code!=="PROJECT_CHECK_EXISTS")throw createError;draft=await this.get(root,targetSessionId);}}
    if(draft.phase==="draft"){
      const paths=[...new Set(current.quickScope?.paths||(current.inventory?.entries||[]).filter(item=>item.kind==="file"&&item.coverage==="included").map(item=>item.path))].sort(),reviewedScope={revision:Number(current.scope.revision||0)+1,paths,exclusions:current.setup.exclusions||[],attachments:structuredClone(current.attachmentScope?.entries||[])};reviewedScope.hash=canonicalHash(reviewedScope);
      const criteriaPlan=this.criteriaPlanService.build({checkerSnapshots:current.checkerSnapshots,scopeHash:reviewedScope.hash,setup:current.setup}),grouped=this.fixAnalysisService.create(current);
      draft=await this.store.update(root,draft.sessionId,{expectedRevision:draft.revision,commandId:`quick-transition-seed-${current.sessionId}`,type:"quick-transition"},next=>{
        next.phase="grouping-fixes";next.quickOrigin={sessionId:current.sessionId,passes:structuredClone(current.quickSeries.passes),instructionHash:current.instructionHash};
        next.inventory=inventoryForReviewedPaths(structuredClone(current.inventory),paths,{selection:current.scope.kind==="selection"});next.attachmentScope=structuredClone(current.attachmentScope);next.reviewedScope=reviewedScope;
        next.checkerSnapshots=structuredClone(current.checkerSnapshots);next.checkerSnapshotHash=current.checkerSnapshotHash;next.criteriaPlan=criteriaPlan;next.dynamicPlan={revision:criteriaPlan.revision,hash:criteriaPlan.hash,methods:criteriaPlan.dynamicMethods};next.criteria=structuredClone(criteriaPlan.criteria);
        next.instructionAdditions=structuredClone(current.instructionAdditions||[]);next.chatProposals=structuredClone(current.chatProposals||[]);next.chatConversation={conversationId:current.quickSeries.conversationId,messages:structuredClone(current.quickSeries.messages||[])};
        next.findings=structuredClone(current.findings);next.evidence=structuredClone(current.evidence);next.fixAnalysis=grouped;next.auditMap=this.auditMapLayer?.project({inventory:next.inventory,implementationMap:next.implementationMap,findings:next.findings})||null;next.pendingRun={kind:"fix-analysis",commandId:command.commandId,stage:"queued",queuedAt:this.clock()};return next;
      });
    }
    if(current.structuredSessionId!==draft.sessionId)await this.update(root,current,command,"quick-transition-linked",next=>{next.structuredSessionId=draft.sessionId;return next;},{structuredSessionId:draft.sessionId});
    if(draft.pendingRun?.kind==="fix-analysis"&&draft.pendingRun.stage==="queued")await this.scheduleBackground(root,draft,command.commandId,()=>this.runFixAnalysis(root,draft,command.commandId));
    return this.changed(draft,"quick-transition");
  }

  async setFindingDisposition(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if (!["reviewing-audit", "attention"].includes(current.phase)) throw Object.assign(new Error("Finding disposition is unavailable in the current phase."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const findingId=String(command.findingId||""),disposition=String(command.disposition||""),reason=String(command.reason||"").trim(),author="user";
    if(!new Set(["active","false-positive","deferred","excluded"]).has(disposition))throw Object.assign(new Error("Finding disposition requires a valid decision."),{code:"INVALID_FINDING_DISPOSITION"});
    if(!(current.findings||[]).some(item=>item.findingId===findingId))throw Object.assign(new Error("Finding does not exist."),{code:"FINDING_NOT_FOUND"});
    const liveInventory=await this.inventoryService.scan(root,{exclusions:current.setup?.exclusions||[]});let freshnessProjection=null;
    if(current.inventory?.fingerprint&&liveInventory.fingerprint!==current.inventory.fingerprint){
      const before=new Map((current.inventory.entries||[]).filter(item=>item.kind==="file").map(item=>[item.path,item.hash||null])),after=new Map((liveInventory.entries||[]).filter(item=>item.kind==="file").map(item=>[item.path,item.hash||null])),changed=[...new Set([...before.keys(),...after.keys()].filter(path=>before.get(path)!==after.get(path)))];
      freshnessProjection=await this.mutationProjection(root,current,changed);
    }
    const at=this.clock();
    return this.update(root,current,command,"finding-disposition",next=>{
      if(freshnessProjection)Object.assign(next,freshnessProjection);
      next.findings=(next.findings||[]).map(item=>item.findingId===findingId?{...item,state:disposition,disposition:{decision:disposition,reason,author,at},dispositionHistory:[...(item.dispositionHistory||[]),{decision:disposition,reason,author,at}]}:item);
      next.result=computeResult({criteria:next.criteria,findings:next.findings,coverage:next.inventory?.coverage||{},implementationSteps:next.implementationPlan?.steps||[]});
      if(next.result.status==="complete")next.phase="complete";
      next.auditMap=this.auditMapLayer?.project({inventory:next.inventory,implementationMap:next.implementationMap,findings:next.findings})||null;
      next.report=this.reportService?.create(next)||null;
      return next;
    },{findingId,disposition,reason,author,at});
  }

  async updateCheckPreferences(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    if(!["draft","reviewing-check-brief","reviewing-findings"].includes(current.phase))throw Object.assign(new Error("Check preferences are frozen in the current phase."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const reviewPolicyDefault=command.reviewPolicyDefault==="required"?"required":"automatic";
    return this.update(root,current,command,"check-preferences-updated",next=>{next.reviewPolicyDefault=reviewPolicyDefault;if(["draft","reviewing-check-brief"].includes(next.phase)){next.auditPass={...(next.auditPass||{pass:1}),reviewPolicy:reviewPolicyDefault,reviewPolicyFrozenAt:null};next.checkSetup=this.checkBriefService.setup(next);}return next;},{reviewPolicyDefault});
  }

  async updateCheckDraft(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    if(!["draft","reviewing-check-brief"].includes(current.phase))throw Object.assign(new Error("Настройки уже начатой проверки зафиксированы."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const patch=command.patch&&typeof command.patch==="object"&&!Array.isArray(command.patch)?command.patch:{},setup=current.setup||{},dynamicPatch=patch.dynamic&&typeof patch.dynamic==="object"?patch.dynamic:{},baseDynamic=setup.dynamic||{};
    if(current.pendingRun)throw Object.assign(new Error("Дождитесь завершения текущей операции."),{code:"PROJECT_CHECK_DRAFT_BUSY"});
    const base={mode:current.mode,scopeStrategy:current.scopeStrategy,title:current.title,instruction:current.instruction,scopeKind:current.scope.kind,capsuleIds:current.scope.capsuleIds,groupIds:current.scope.groupIds,checkerIds:(current.checkerSnapshots||[]).map(item=>item.checkerId),totalPasses:current.semanticBranches?.passesPerBranch||current.quickSeries?.totalPasses||2,reviewPolicyDefault:current.reviewPolicyDefault,finalChecksEnabled:setup.finalChecksEnabled!==false,goal:setup.goal,comments:setup.comments,exclusions:setup.exclusions,protectedPaths:setup.protectedPaths,attachments:setup.attachments,participationMode:setup.participationMode,permissionMode:setup.permissionMode,retryBudget:setup.retryBudget,allowedMethods:setup.allowedMethods,visual:setup.visual,network:setup.network,checkerPolicies:setup.checkerPolicies,endpoints:setup.endpoints,dataClasses:setup.dataClasses,dynamic:baseDynamic,roleProfiles:setup.roleProfiles,specConsistencyEnabled:setup.specConsistencyEnabled};
    const mergeFields=(previous,changes)=>Object.fromEntries([...new Set([...Object.keys(previous||{}),...Object.keys(changes||{})])].map(id=>[id,{...(previous?.[id]||{}),...(changes?.[id]||{})}]));
    const input={...base,...patch,roleProfiles:mergeFields(base.roleProfiles,patch.roleProfiles),checkerPolicies:mergeFields(base.checkerPolicies,patch.checkerPolicies),dynamic:{...baseDynamic,...dynamicPatch,command:{...(baseDynamic.command||{}),...(dynamicPatch.command||{})},http:{...(baseDynamic.http||{}),...(dynamicPatch.http||{})},visual:{...(baseDynamic.visual||{}),...(dynamicPatch.visual||{})}}},value=normalizeCreateInput(input),catalog=await this.catalog(root),requested=new Set(value.checkerIds),checkerSnapshots=catalog.filter(item=>requested.has(item.checkerId)).map(item=>structuredClone(item));
    if(checkerSnapshots.length!==requested.size)throw Object.assign(new Error("Выбран неизвестный шаблон проверяющего."),{code:"UNKNOWN_PROJECT_CHECKER"});
    const modeChanged=value.mode!==current.mode,scopeChanged=value.scopeKind!==current.scope.kind||JSON.stringify(value.capsuleIds)!==JSON.stringify(current.scope.capsuleIds)||JSON.stringify(value.groupIds)!==JSON.stringify(current.scope.groupIds);
    if(value.scopeKind==="selection"&&!value.capsuleIds.length&&!value.groupIds.length)throw Object.assign(new Error("Сначала выберите капсулы или группы на карте."),{code:"EMPTY_PROJECT_CHECK_SCOPE"});
    const canvasSnapshot=scopeChanged&&this.canvasScopeService?await this.canvasScopeService.snapshot(root,{kind:value.scopeKind,capsuleIds:value.capsuleIds,groupIds:value.groupIds}):current.scope.canvasSnapshot;
    const semanticChanged=value.instruction!==current.instruction||value.goal!==setup.goal||value.comments!==setup.comments||JSON.stringify(value.exclusions)!==JSON.stringify(setup.exclusions)||JSON.stringify(value.attachments)!==JSON.stringify(setup.attachments);
    if(semanticChanged&&(current.advisorConversation?.messages||[]).length)throw Object.assign(new Error("Задание уже уточнено с Советчиком проверки. Измените смысловые условия в этом чате; остальные настройки можно менять здесь."),{code:"CHECK_BRIEF_ADVISOR_OWNED"});
    return this.update(root,current,command,"check-draft-updated",next=>{
      if(scopeChanged){next.scope={kind:value.scopeKind,capsuleIds:value.capsuleIds,groupIds:value.groupIds,revision:Number(next.scope.revision||0)+1,canvasSnapshot,hash:canonicalHash({kind:value.scopeKind,capsuleIds:value.capsuleIds,groupIds:value.groupIds,canvasHash:canvasSnapshot?.hash||null})};next.reviewedScope=null;next.implementationMap=null;}
      if(modeChanged){
        next.mode=value.mode;
        next.quickSeries=value.mode==="quick"?{conversationId:"pending-"+crypto.randomUUID(),totalPasses:value.scopeStrategy==="semantic-parts"?0:value.totalPasses,completedPasses:0,passes:[],messages:[],state:"draft",stopReason:null}:null;
        next.criteriaPlan=value.mode==="quick"?{revision:1,criteria:[],dynamicMethods:[],hash:canonicalHash({mode:value.mode,scopeHash:next.scope.hash,instructionHash:next.instructionHash})}:null;
      }
      next.scopeStrategy=value.scopeStrategy;next.title=value.title;next.instruction=value.instruction;next.instructionHash=canonicalHash(value.instruction);next.reviewPolicyDefault=value.reviewPolicyDefault;
      next.setup={goal:value.goal,comments:value.comments,exclusions:value.exclusions,protectedPaths:value.protectedPaths,attachments:value.attachments,participationMode:value.participationMode,permissionMode:value.permissionMode,retryBudget:value.retryBudget,allowedMethods:value.allowedMethods,visual:value.visual,network:value.network,checkerPolicies:value.checkerPolicies,endpoints:value.endpoints,dataClasses:value.dataClasses,dynamic:value.dynamic,finalChecksEnabled:value.finalChecksEnabled,roleProfiles:value.roleProfiles,specConsistencyEnabled:value.specConsistencyEnabled};
      next.checkerSnapshots=checkerSnapshots;next.checkerSnapshotHash=canonicalHash(checkerSnapshots);next.auditPass={...(next.auditPass||{pass:1}),reviewPolicy:value.reviewPolicyDefault,reviewPolicyFrozenAt:null};
      if(next.quickSeries)next.quickSeries={...next.quickSeries,totalPasses:value.scopeStrategy==="semantic-parts"?0:value.totalPasses};
      if(value.scopeStrategy==="semantic-parts")next.semanticBranches={...(next.semanticBranches||{}),state:"draft",passesPerBranch:value.totalPasses,summary:null,branches:[],analysis:null};else next.semanticBranches=null;
      if(semanticChanged)next.checkBrief=this.checkBriefService.create(next);
      next.checkSetup=this.checkBriefService.setup(next);return next;
    },{scopeStrategy:value.scopeStrategy,checkerIds:value.checkerIds,totalPasses:value.totalPasses,reviewPolicyDefault:value.reviewPolicyDefault});
  }

  async updateCheckSettings(root,sessionId,command={}){
    if(command.expectedSettingsRevision!==undefined&&(!Number.isSafeInteger(command.expectedSettingsRevision)||command.expectedSettingsRevision<0))throw Object.assign(new Error("Версия настроек проверки некорректна."),{code:"INVALID_PROJECT_CHECK_SETTINGS_REVISION"});
    const patch=command.patch;
    const allowed=new Set(["retryBudget","endpoints","dataClasses","checkerPolicies","roleProfiles","dynamic","allowedMethods"]);
    if(!patch||typeof patch!=="object"||Array.isArray(patch)||!Object.keys(patch).length||Object.keys(patch).some(key=>!allowed.has(key)))throw Object.assign(new Error("Изменение содержит не только настройки проверки."),{code:"INVALID_PROJECT_CHECK_SETTINGS_PATCH"});
    const value=await this.store.update(root,sessionId,{expectedRevision:command.expectedSettingsRevision??null,commandId:command.commandId,type:"check-settings-updated",assertCurrent:command.assertEffectCurrent},next=>{
      if(next.readOnly||!["draft","reviewing-check-brief"].includes(next.phase)||next.pendingRun)throw Object.assign(new Error("Настройки уже начатой проверки зафиксированы."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
      const setup=next.setup||{},roleProfiles={...setup.roleProfiles},checkerPolicies={...setup.checkerPolicies},dynamic={...setup.dynamic};
      for(const [role,fields] of Object.entries(patch.roleProfiles||{}))roleProfiles[role]={...(roleProfiles[role]||{}),...fields};
      for(const [checker,fields] of Object.entries(patch.checkerPolicies||{}))checkerPolicies[checker]={...(checkerPolicies[checker]||{}),...fields};
      for(const [kind,fields] of Object.entries(patch.dynamic||{}))dynamic[kind]={...(dynamic[kind]||{}),...fields};
      const input=normalizeCreateInput({mode:next.mode,scopeStrategy:next.scopeStrategy,title:next.title,instruction:next.instruction,scopeKind:next.scope.kind,capsuleIds:next.scope.capsuleIds,groupIds:next.scope.groupIds,checkerIds:(next.checkerSnapshots||[]).map(item=>item.checkerId),...setup,...patch,roleProfiles,checkerPolicies,dynamic});
      next.setup={...setup,retryBudget:input.retryBudget,endpoints:input.endpoints,dataClasses:input.dataClasses,checkerPolicies:input.checkerPolicies,roleProfiles:input.roleProfiles,dynamic:input.dynamic,allowedMethods:input.allowedMethods};
      if(this.checkBriefService)next.checkSetup=this.checkBriefService.setup(next);return next;
    });
    return this.changed(value,"check-settings-updated");
  }

  async setPassReviewPolicy(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    if(current.mode!=="structured"||!["draft","reviewing-check-brief","reviewing-findings"].includes(current.phase))throw Object.assign(new Error("Pass review policy is unavailable in the current phase."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const reviewPolicy=command.reviewPolicy==="required"?"required":"automatic";
    return this.update(root,current,command,"pass-review-policy-updated",next=>{next.auditPass={...(next.auditPass||{pass:1}),reviewPolicy,reviewPolicyFrozenAt:["draft","reviewing-check-brief"].includes(next.phase)?null:next.auditPass?.reviewPolicyFrozenAt||this.clock()};if(next.findingReview?.state==="draft")next.findingReview={...next.findingReview,policy:reviewPolicy,revision:Number(next.findingReview.revision||0)+1,updatedAt:this.clock()};return next;},{reviewPolicy});
  }

  async setFindingGroupDisposition(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    if(current.phase!=="reviewing-findings")throw Object.assign(new Error("Finding groups are not awaiting review."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const review=this.findingReviewService.setDisposition(current.findingReview,command,{at:this.clock()});
    return this.update(root,current,command,"finding-group-disposition",next=>{next.findingReview=review;return next;},{groupId:command.groupId,disposition:command.disposition});
  }

  async mergeFindingGroups(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;if(current.phase!=="reviewing-findings")throw Object.assign(new Error("Finding groups are not awaiting review."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const review=this.findingReviewService.merge(current.findingReview,command,{at:this.clock()}),ids=[...new Set((command.groupIds||[]).map(String))],targetId=ids[0],reviewTarget=review.groups.find(item=>item.groupId===targetId);
    return this.update(root,current,command,"finding-groups-merged",next=>{next.findingReview=review;next.fixAnalysis={...next.fixAnalysis,groups:(next.fixAnalysis?.groups||[]).filter(group=>!ids.includes(group.groupId)||group.groupId===targetId).map(group=>group.groupId===targetId?{...group,key:reviewTarget.key,findingIds:[...reviewTarget.findingIds],state:"pending",analysis:null}:group)};return next;},{groupIds:ids,targetId});
  }

  async splitFindingGroup(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;if(current.phase!=="reviewing-findings")throw Object.assign(new Error("Finding groups are not awaiting review."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const sourceId=String(command.groupId||""),review=this.findingReviewService.split(current.findingReview,command,{at:this.clock()}),replacements=review.groups.filter(group=>group.groupId===sourceId||String(group.key||"").startsWith(`${current.findingReview.groups.find(item=>item.groupId===sourceId)?.key||sourceId}:part-`));
    return this.update(root,current,command,"finding-group-split",next=>{next.findingReview=review;next.fixAnalysis={...next.fixAnalysis,groups:(next.fixAnalysis?.groups||[]).flatMap(group=>group.groupId===sourceId?replacements.map(item=>({...group,groupId:item.groupId,key:item.key,findingIds:[...item.findingIds],state:"pending",analysis:null})):[group])};return next;},{groupId:sourceId,partitions:command.partitions});
  }

  async startProjectFix(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    if(current.phase!=="reviewing-findings")throw Object.assign(new Error("Findings are not awaiting the start of fixes."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const snapshot=this.findingReviewService.freeze(current.findingReview,current,{at:this.clock()}),findings=this.findingReviewService.applyToFindings(current.findings,snapshot,{author:"user",at:this.clock()}),accepted=new Set(snapshot.groups.filter(group=>group.disposition==="fix").map(group=>group.groupId)),grouped={...current.fixAnalysis,groups:(current.fixAnalysis?.groups||[]).filter(group=>accepted.has(group.groupId))};
    const started=await this.update(root,current,command,"project-fix-started",next=>{
      next.findingReviewSnapshot=snapshot;next.findingReview={...next.findingReview,state:"frozen",frozenAt:snapshot.frozenAt};next.findings=findings;next.fixAnalysis=grouped;
      if(!grouped.groups.length){next.result=computeResult({criteria:next.criteria,findings:next.findings,coverage:next.inventory?.coverage||{},implementationSteps:next.implementationPlan?.steps||[]});next.phase=next.result.status;next.pendingRun=null;next.report=this.reportService?.create(next)||null;}
      else{next.phase="grouping-fixes";next.pendingRun={kind:"fix-analysis",commandId:command.commandId,stage:"queued",queuedAt:this.clock()};}
      return next;
    },{reviewHash:snapshot.hash,groupCount:grouped.groups.length});
    return grouped.groups.length?this.scheduleBackground(root,started,command.commandId,()=>this.runFixAnalysis(root,started,command.commandId)):started;
  }

  async beginFixAnalysis(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if (!["reviewing-audit", "attention"].includes(current.phase)) throw Object.assign(new Error("Fix analysis is not available."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const grouped = this.fixAnalysisService.create(current);
    if(!grouped.groups.length)throw Object.assign(new Error("There are no active findings to fix."),{code:"NO_ACTIVE_PROJECT_CHECK_FINDINGS"});
    const started=await this.update(root,current,command,"fix-analysis-started",next=>{next.fixAnalysis=grouped;next.phase="grouping-fixes";next.pendingRun={kind:"fix-analysis",commandId:command.commandId,stage:"queued",queuedAt:this.clock()};return next;},{groupCount:grouped.groups.length});
    return this.scheduleBackground(root,started,command.commandId,()=>this.runFixAnalysis(root,started,command.commandId));
  }
  async runFixAnalysis(root,current,baseCommandId){
    try{
      const started=await this.beginExternalRun(root,current.sessionId,"fix-analysis",baseCommandId,["grouping-fixes","paused","stopped"]),pending=started.pendingRun||started.suspendedPendingRun;
      if(started.phase!=="grouping-fixes"||pending?.kind!=="fix-analysis"||pending.stage!=="executing")return started;
      const analyzed = await this.fixAnalysisService.analyze(started, started.fixAnalysis, root);
      const decisions=started.setup?.participationMode==="user-led"?[]:(analyzed.analysis.groups||[]).filter(group=>group.state==="analyzed"&&!analyzed.analysis.questions.some(question=>question.groupId===group.groupId)).map(group=>{const option=(group.analysis?.options||[]).find(item=>item.recommended)||(group.analysis?.options||[])[0];return option?{decisionId:`decision-${crypto.randomUUID()}`,groupId:group.groupId,optionId:option.optionId||null,questionIds:[],text:`${option.title}: ${option.description}`.trim(),author:"coordinator",automatic:true,at:this.clock()}:null;}).filter(Boolean);
      const value=await this.commitRunBoundary(root,started.sessionId,{commandId:`${baseCommandId}:analysis`,type:"fix-analysis-result",pendingKind:"fix-analysis",phases:["grouping-fixes","paused","stopped"]},next=>{next.decisions=[...(next.decisions||[]),...decisions];next.fixAnalysis={...analyzed.analysis,groups:(analyzed.analysis.groups||[]).map(group=>{const decision=decisions.find(item=>item.groupId===group.groupId);return decision?{...group,state:"decision-recorded",decisionId:decision.decisionId}:group;})};next.chatConversation=analyzed.chatConversation;next.phase="deep-fix-analysis";next.pendingRun=null;return this.applyBoundaryControl(next);});
      const changed=this.changed(value,"fix-analysis-result"),decided=new Set((changed.decisions||[]).map(item=>item.groupId)),ready=(changed.fixAnalysis?.groups||[]).every(group=>decided.has(group.groupId));
      if(changed.phase==="deep-fix-analysis"&&changed.setup?.participationMode==="automatic"&&ready){
        const planning=await this.store.update(root,changed.sessionId,{expectedRevision:changed.revision,commandId:`${baseCommandId}:automatic-global-plan`,type:"global-fix-plan-started"},next=>{next.fixAnalysis={...next.fixAnalysis,phase:"global-planning"};next.pendingRun={kind:"global-fix-plan",commandId:`${baseCommandId}:automatic-global-plan`,stage:"queued",queuedAt:this.clock()};return next;});
        this.changed(planning,"global-fix-plan-started");
        return this.runGlobalFixPlan(root,planning,`${baseCommandId}:automatic-global-plan`);
      }
      return changed;
    }catch(error){return this.failRun(root,current,baseCommandId,error);}
  }
  async recordDecision(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if (current.phase !== "deep-fix-analysis") throw Object.assign(new Error("Decision is outside deep analysis."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const group=(current.fixAnalysis?.groups||[]).find(item=>item.groupId===String(command.groupId||""));if(!group)throw Object.assign(new Error("Decision requires a known group."),{code:"INVALID_FIX_DECISION"});
    const optionId=command.optionId==null||command.optionId===""?null:String(command.optionId),knownOptions=new Set((group.analysis?.options||[]).map(item=>String(item.optionId))),expectedQuestions=(current.fixAnalysis?.questions||[]).filter(item=>item.groupId===group.groupId&&item.state!=="answered").map(item=>String(item.questionId)).sort(),receivedQuestions=[...new Set((command.questionIds||[]).map(String))].sort();
    if(optionId&&!knownOptions.has(optionId))throw Object.assign(new Error("Decision refers to an unknown option."),{code:"INVALID_FIX_DECISION"});
    if(JSON.stringify(expectedQuestions)!==JSON.stringify(receivedQuestions))throw Object.assign(new Error("Decision must answer the current material questions for this group."),{code:"INVALID_FIX_DECISION",questionIds:expectedQuestions});
    const decision = this.fixAnalysisService.recordDecision(current.fixAnalysis, {...command,optionId,questionIds:receivedQuestions,author:"user"});
    return this.update(root, current, command, "decision-recorded", next => {
      next.decisions = [...(next.decisions || []).filter(item => item.groupId !== decision.groupId), decision];
      next.fixAnalysis = {...next.fixAnalysis,
        groups:(next.fixAnalysis.groups || []).map(group => group.groupId === decision.groupId ? {...group,state:"decision-recorded",decisionId:decision.decisionId} : group),
        questions:(next.fixAnalysis.questions || []).map(question => question.groupId === decision.groupId ? {...question,state:"answered",decisionId:decision.decisionId} : question)
      };
      next.chatConversation ||= {conversationId:null,messages:[]};
      next.chatConversation.messages = [...(next.chatConversation.messages || []), {role:"user",kind:"fix-decision",groupId:decision.groupId,text:decision.text,decisionId:decision.decisionId,at:decision.at}];
      return next;
    });
  }
  async finishFixAnalysis(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if (current.phase !== "deep-fix-analysis") throw Object.assign(new Error("Fix analysis is not active."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const decided = new Set((current.decisions || []).map(item => item.groupId));
    const missing = (current.fixAnalysis?.groups || []).filter(group => !decided.has(group.groupId));
    if (missing.length) throw Object.assign(new Error("Every analyzed finding group requires a DecisionRecord before planning."), {code:"FIX_DECISIONS_REQUIRED", groupIds:missing.map(item => item.groupId)});
    const started=await this.update(root,current,command,"global-fix-plan-started",next=>{next.fixAnalysis={...next.fixAnalysis,phase:"global-planning"};next.pendingRun={kind:"global-fix-plan",commandId:command.commandId,stage:"queued",queuedAt:this.clock()};return next;});
    return this.scheduleBackground(root,started,command.commandId,()=>this.runGlobalFixPlan(root,started,command.commandId));
  }
  async runGlobalFixPlan(root,current,baseCommandId){
    try{
      const started=await this.beginExternalRun(root,current.sessionId,"global-fix-plan",baseCommandId,["deep-fix-analysis","paused","stopped"]),pending=started.pendingRun||started.suspendedPendingRun;
      if(started.phase!=="deep-fix-analysis"||pending?.kind!=="global-fix-plan"||pending.stage!=="executing")return started;
      const planned = await this.fixAnalysisService.plan(started, root),plans = this.campaignPlanner.build({...started,fixAnalysis:planned.fixAnalysis});
      const value=await this.commitRunBoundary(root,started.sessionId,{commandId:`${baseCommandId}:plan`,type:"fix-plan-generated",pendingKind:"global-fix-plan",phases:["deep-fix-analysis","paused","stopped"]},next=>{next.fixAnalysis={...planned.fixAnalysis,state:"closed"};next.chatConversation=planned.chatConversation;next.fixPlan=plans.fixPlan;next.implementationPlan=plans.implementationPlan;next.phase="reviewing-fix-plan";next.pendingRun=null;return this.applyBoundaryControl(next);});
      const changed=this.changed(value,"fix-plan-generated");
      return Number(changed.schemaVersion||1)>=2&&changed.phase==="reviewing-fix-plan"?this.acceptGeneratedFixPlan(root,changed,baseCommandId):changed;
    }catch(error){return this.failRun(root,current,baseCommandId,error);}
  }
  async queueFixSpecifications(root,reviewed,baseCommandId){
    if(Number(reviewed.fixSpecificationVersion||0)!==1)return reviewed;
    const {currentOperation}=require("./fix-specification-service"),set=this.fixSpecificationService.create(reviewed);
    const queued=await this.store.update(root,reviewed.sessionId,{expectedRevision:reviewed.revision,commandId:`${baseCommandId}:specifications-queued`,type:"fix-specifications-queued"},next=>{
      next.fixSpecificationSet=set;next.phase=set.state==="ready"?"preparing-campaign":"preparing-fix-specifications";next.pendingRun=set.state==="ready"?null:{...currentOperation(set),commandId:baseCommandId,queuedAt:this.clock()};return next;
    });
    this.changed(queued,"fix-specifications-queued");
    return this.scheduleBackground(root,queued,baseCommandId,()=>this.runFixSpecifications(root,queued,baseCommandId));
  }
  async runFixSpecifications(root,current,baseCommandId){
    const {currentOperation}=require("./fix-specification-service");
    try{
      let working=current;
      while(working.phase==="preparing-fix-specifications"){
        let pending=working.pendingRun;
        if(pending?.kind!=="fix-specifications")return working;
        if(pending.stage==="queued"){
          working=await this.beginExternalRun(root,working.sessionId,"fix-specifications",pending.operationId,["preparing-fix-specifications","paused","stopped"]);
          pending=working.pendingRun;if(working.phase!=="preparing-fix-specifications"||pending?.stage!=="executing")return working;
        }
        if(pending.stage!=="executing")return working;
        const prepared=await this.fixSpecificationService.prepare(working,root,pending);
        const latest=await this.get(root,working.sessionId),active=latest.pendingRun;
        if(latest.phase!=="preparing-fix-specifications"||active?.operationId!==pending.operationId||active?.inputHash!==pending.inputHash||active?.setId!==pending.setId)return latest;
        const updatedSet=await this.fixSpecificationService.apply(latest,root,pending,prepared.response.output,{threadId:prepared.response.threadId,turnId:prepared.response.turnId,modelId:prepared.response.modelId||null,reasoningEffort:prepared.response.reasoningEffort||null,usage:prepared.response.usage||null});
        try{
          working=await this.commitRunBoundary(root,latest.sessionId,{commandId:`${pending.operationId}:accepted`,type:"fix-specification-result",pendingKind:"fix-specifications",phases:["preparing-fix-specifications","paused","stopped"]},next=>{
            const actual=next.pendingRun||next.suspendedPendingRun;
            if(next.fixSpecificationSet?.setId!==pending.setId||actual?.operationId!==pending.operationId||actual?.purpose!==pending.purpose||actual?.stepId!==pending.stepId||actual?.inputHash!==pending.inputHash)throw Object.assign(new Error("Late specification result was rejected."),{code:"FIX_SPECIFICATION_STALE_OPERATION"});
            next.fixSpecificationSet=updatedSet;
            if(updatedSet.state==="ready"){
              this.fixSpecificationService.assertReady(next);
              next.phase="preparing-campaign";next.pendingRun=null;next.result=null;
            }else if(updatedSet.state==="attention"){
              next.phase="attention";next.pendingRun=null;next.result={status:"attention",reason:"fix-specification-blocked",message:updatedSet.blockedReason||null};
            }else next.pendingRun={...currentOperation(updatedSet),commandId:baseCommandId,queuedAt:this.clock()};
            return this.applyBoundaryControl(next);
          });
        }catch(error){if(error?.code==="FIX_SPECIFICATION_STALE_OPERATION")return this.get(root,working.sessionId);throw error;}
        this.changed(working,"fix-specification-result");
      }
      if(working.phase==="preparing-campaign"&&!working.baselinePreflight){
        const preview=await this.checkpointService.previewBaseline(root,working);
        const value=await this.store.update(root,working.sessionId,{expectedRevision:working.revision,commandId:`${baseCommandId}:spec-preflight`,type:"campaign-preflight"},next=>{this.fixSpecificationService.assertReady(next);next.baselinePreflight={...preview,generation:next.generation,scopeHash:next.reviewedScope.hash,planHash:next.fixPlan.hash};return next;});
        const prepared=this.changed(value,"campaign-preflight");
        return this.continueAutomaticProjectWrite(root,prepared,baseCommandId);
      }
      return working;
    }catch(error){return this.failRun(root,current,baseCommandId,error);}
  }
  async retryFixSpecifications(root,sessionId,command={}){
    const {currentOperation}=require("./fix-specification-service"),current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    if(current.phase!=="attention"||!current.fixSpecificationSet||current.fixSpecificationSet.state==="ready"||String(command.setId||"")!==current.fixSpecificationSet.setId)throw Object.assign(new Error("Нельзя повторить неактуальный набор спецификаций."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const set=structuredClone(current.fixSpecificationSet);set.state="preparing";set.blockedReason=null;set.revision+=1;if(String(command.note||"").trim())set.issues=[...(set.issues||[]),{stepIds:(command.stepIds||[]).filter(id=>set.order.includes(String(id))).map(String),message:String(command.note).trim()}].filter(item=>item.stepIds.length);
    const pending=currentOperation(set),queued=await this.update(root,current,command,"fix-specifications-retried",next=>{next.fixSpecificationSet=set;next.phase="preparing-fix-specifications";next.result=null;next.pendingRun={...pending,commandId:command.commandId,queuedAt:this.clock()};return next;},{setId:set.setId,purpose:set.purpose});
    return this.scheduleBackground(root,queued,command.commandId,()=>this.runFixSpecifications(root,queued,command.commandId));
  }
  async acceptGeneratedFixPlan(root,current,baseCommandId){
    const allowed=new Set(current.reviewedScope?.paths||[]),steps=current.implementationPlan?.steps||[],outside=[...new Set(steps.flatMap(step=>step.writeSet||[]).filter(value=>!allowed.has(value)))];
    if(outside.length){const value=await this.store.update(root,current.sessionId,{expectedRevision:current.revision,commandId:`${baseCommandId}:scope-expansion`,type:"fix-plan-scope-expansion"},next=>{next.phase="reviewing-findings";next.result={status:"attention",reason:"fix-plan-scope-expansion",paths:outside};next.fixPlan=null;next.implementationPlan=null;if(next.findingReviewSnapshot)next.findingReview={...next.findingReviewSnapshot,state:"draft",revision:Number(next.findingReviewSnapshot.revision||0)+1,updatedAt:this.clock()};return next;});return this.changed(value,"fix-plan-scope-expansion");}
    const hashes=new Map((current.inventory?.entries||[]).filter(item=>item.kind==="file").map(item=>[item.path,item.hash||null])),reviewedSteps=serializeConflictingSteps(steps.map(step=>({...step,expectedHashes:Object.fromEntries((step.writeSet||[]).map(value=>[value,hashes.has(value)?hashes.get(value):null]))}))),revision=Number(current.fixPlan?.revision||0)+1,fixPlan=withPlanHash({...current.fixPlan,revision,steps:reviewedSteps,state:"reviewed",reviewedScopeHash:current.reviewedScope.hash,reviewedAt:this.clock()}),implementationPlan={...current.implementationPlan,revision,state:"reviewed",planHash:fixPlan.hash,steps:structuredClone(reviewedSteps)};
    const reviewed=await this.store.update(root,current.sessionId,{expectedRevision:current.revision,commandId:`${baseCommandId}:auto-review`,type:"fix-plan-reviewed"},next=>{next.fixPlan=fixPlan;next.implementationPlan=implementationPlan;next.grants=(next.grants||[]).map(grant=>grant.type==="fix-campaign"&&!grant.revokedAt?this.grantService.revoke(grant,this.clock()):grant);next.baselinePreflight=null;next.phase="preparing-campaign";return next;});this.changed(reviewed,"fix-plan-reviewed");
    if(Number(reviewed.fixSpecificationVersion||0)===1)return this.queueFixSpecifications(root,reviewed,baseCommandId);
    const preview=await this.checkpointService.previewBaseline(root,reviewed),prepared=await this.store.update(root,reviewed.sessionId,{expectedRevision:reviewed.revision,commandId:`${baseCommandId}:preflight`,type:"campaign-preflight"},next=>{next.baselinePreflight={...preview,generation:next.generation,scopeHash:next.reviewedScope.hash,planHash:next.fixPlan.hash};return next;}),changed=this.changed(prepared,"campaign-preflight");return this.continueAutomaticProjectWrite(root,changed,baseCommandId);
  }
  async reviewFixPlan(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if (!canReviewFixPlan(current)) throw Object.assign(new Error("Fix plan is not awaiting review."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const originals=new Map((current.implementationPlan?.steps||current.fixPlan?.steps||[]).map(item=>[item.stepId,item])),requested=Array.isArray(command.steps)?command.steps:[...originals.values()],hashes=new Map((current.inventory?.entries||[]).filter(item=>item.kind==="file").map(item=>[item.path,item.hash||null])),steps=[],seenSteps=new Set();
    for(const item of requested){const original=originals.get(item.stepId);if(!original||seenSteps.has(item.stepId))throw Object.assign(new Error("Fix plan contains an unknown or duplicate step."),{code:"INVALID_FIX_PLAN_STEP",stepId:item.stepId});seenSteps.add(item.stepId);const writeSet=[...new Set(await Promise.all((item.writeSet||original.writeSet||[]).map(value=>normalizeReviewedWritePath(root,value))))];if(!writeSet.length)throw Object.assign(new Error("Fix plan step requires a reviewed write path."),{code:"INVALID_FIX_PLAN_SCOPE",stepId:item.stepId});steps.push({...structuredClone(original),title:String(item.title||original.title),description:String(item.description??original.description??"").slice(0,20000),writeSet,expectedHashes:Object.fromEntries(writeSet.map(value=>[value,hashes.has(value)?hashes.get(value):null]))});}
    if(!steps.length)throw Object.assign(new Error("Fix plan must contain at least one step."),{code:"EMPTY_FIX_PLAN"});
    for(const step of steps)for(const relative of step.writeSet)assertWritablePath(relative,protectedPathsFor(current));
    const included=new Set(steps.map(item=>item.stepId));for(const step of steps)step.dependencies=(step.dependencies||[]).filter(item=>included.has(item));steps.splice(0,steps.length,...serializeConflictingSteps(steps));
    const reviewedPaths=[...new Set([...(current.reviewedScope?.paths||[]),...steps.flatMap(item=>item.writeSet)])].sort(),reviewedScope={...(current.reviewedScope||current.scope),revision:Number(current.reviewedScope?.revision||current.scope?.revision||0)+1,paths:reviewedPaths};reviewedScope.hash=canonicalHash(reviewedScope);
    const reviewed=await this.update(root, current, command, "fix-plan-reviewed", next => {
      const revision = Number(next.fixPlan?.revision || 0) + 1;
      next.reviewedScope=reviewedScope;if(next.implementationMap)next.implementationMap.reviewedPaths=reviewedPaths;
      next.fixPlan = withPlanHash({...next.fixPlan, revision, steps, state:"reviewed", reviewedScopeHash:reviewedScope.hash, reviewedAt:this.clock()});
      next.implementationPlan = {...next.implementationPlan, revision, state:"reviewed", planHash:next.fixPlan.hash, steps:structuredClone(steps)};
      next.grants = (next.grants || []).map(grant => grant.type === "fix-campaign" && !grant.revokedAt ? this.grantService.revoke(grant, this.clock()) : grant);
      next.baselinePreflight=null;next.phase = "preparing-campaign";
      return next;
    });
    if(Number(reviewed.fixSpecificationVersion||0)===1)return this.queueFixSpecifications(root,reviewed,command.commandId);
    if(automaticGrantReviewAllowed(reviewed,"fix-campaign",this.grantSpecification(reviewed,"fix-campaign"))){const preview=await this.checkpointService.previewBaseline(root,reviewed),prepared=await this.store.update(root,reviewed.sessionId,{expectedRevision:reviewed.revision,commandId:`${command.commandId}:automatic-preflight`,type:"campaign-preflight"},next=>{next.baselinePreflight={...preview,generation:next.generation,scopeHash:next.reviewedScope.hash,planHash:next.fixPlan.hash};return next;}),changed=this.changed(prepared,"campaign-preflight");return this.continueAutomaticProjectWrite(root,changed,command.commandId);}
    return reviewed;
  }
  async returnToFixAnalysis(root,sessionId,command={}){const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;if(!canReviewFixPlan(current))throw Object.assign(new Error("Fix plan is not awaiting review."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});return this.update(root,current,command,"fix-plan-returned",next=>{next.phase="deep-fix-analysis";next.fixAnalysis={...next.fixAnalysis,state:"active",phase:"global-plan"};next.fixPlan=null;next.implementationPlan=null;next.grants=(next.grants||[]).map(grant=>grant.type==="fix-campaign"&&!grant.revokedAt?this.grantService.revoke(grant,this.clock()):grant);return next;});}
  async prepareCampaignPreflight(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    this.fixSpecificationService.assertReady(current);
    if(current.phase!=="preparing-campaign"||current.fixPlan?.state!=="reviewed")throw Object.assign(new Error("Campaign preflight is not available."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const preview=await this.checkpointService.previewBaseline(root,current);
    const prepared=await this.update(root,current,command,"campaign-preflight",next=>{next.baselinePreflight={...preview,generation:next.generation,scopeHash:next.reviewedScope.hash,planHash:next.fixPlan.hash};next.grants=(next.grants||[]).map(grant=>grant.type==="fix-campaign"&&!grant.revokedAt?this.grantService.revoke(grant,this.clock()):grant);return next;},{treeFingerprint:preview.treeFingerprint,objectCount:preview.objectCount,estimatedBytes:preview.estimatedBytes});
    return this.continueAutomaticProjectWrite(root,prepared,command.commandId);
  }
  async startCampaign(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    this.fixSpecificationService.assertReady(current);
    if (current.phase !== "preparing-campaign") throw Object.assign(new Error("Campaign is not ready."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const preflight=current.baselinePreflight;
    if(preflight?.state!=="ready"||preflight.generation!==current.generation||preflight.scopeHash!==current.reviewedScope.hash||preflight.planHash!==current.fixPlan.hash)throw Object.assign(new Error("A current reviewed baseline preflight is required."),{code:"BASELINE_PREFLIGHT_REQUIRED"});
    const fresh=await this.checkpointService.previewBaseline(root,current);
    if(fresh.treeFingerprint!==preflight.treeFingerprint||fresh.estimatedBytes!==preflight.estimatedBytes){return this.update(root,current,command,"campaign-preflight-stale",next=>{next.baselinePreflight={...fresh,state:"stale",generation:next.generation,scopeHash:next.reviewedScope.hash,planHash:next.fixPlan.hash,previousTreeFingerprint:preflight.treeFingerprint};next.grants=(next.grants||[]).map(grant=>grant.type==="fix-campaign"&&!grant.revokedAt?this.grantService.revoke(grant,this.clock()):grant);next.result={status:"attention",reason:"baseline-preflight-stale"};return next;},{previousTreeFingerprint:preflight.treeFingerprint,currentTreeFingerprint:fresh.treeFingerprint});}
    const grant = (current.grants || []).find(item => item.grantId === command.grantId);
    this.grantService.assertMatches(grant, {sessionId:current.sessionId, generation:current.generation, scopeHash:current.reviewedScope.hash, planHash:current.fixPlan.hash, capabilities:["fix-campaign"], mode:"structured"});
    const started=await this.update(root,current,command,"campaign-baseline-intent",next=>{next.pendingRun={kind:"campaign-baseline",commandId:command.commandId,grantId:grant.grantId,startedAt:this.clock()};return next;});
    return this.scheduleBackground(root,started,command.commandId,()=>this.continueCampaignBaseline(root,started,command.commandId,grant.grantId));
  }
  async continueCampaignBaseline(root,current,baseCommandId,grantId){try{this.fixSpecificationService.assertReady(current);const baseline={...await this.checkpointService.createBaseline(root,current,await this.inventoryService.scan(root)),preflightTreeFingerprint:current.baselinePreflight?.treeFingerprint||null};const value=await this.commitRunBoundary(root,current.sessionId,{commandId:`${baseCommandId}:baseline`,type:"campaign-started",pendingKind:"campaign-baseline",phases:["preparing-campaign","paused","stopped"]},next=>{this.fixSpecificationService.assertReady(next);this.consumeGrant(next,grantId);next.baseline=baseline;next.campaign={state:"fixing",grantId,startedAt:this.clock(),mutations:[],stepChecks:[]};next.pendingRun={kind:"campaign-loop",commandId:baseCommandId,startedAt:this.clock()};next.phase="fixing";return this.applyBoundaryControl(next);});this.changed(value,"campaign-started");return value.phase==="fixing"?this.runCampaignLoop(root,value,baseCommandId):value;}catch(error){return this.failRun(root,current,baseCommandId,error);}}
  async executeCampaignStep(root,current,step,commandId){
    this.fixSpecificationService.assertReady(current);
    const campaignGrant=(current.grants||[]).find(item=>item.grantId===current.campaign?.grantId);
    this.grantService.assertMatches(campaignGrant,{sessionId:current.sessionId,generation:campaignGrant?.generation,scopeHash:current.reviewedScope.hash,planHash:current.fixPlan.hash,capabilities:["fix-campaign"],mode:"structured"});
    const checkingOnly=step.checkRetryOnly===true&&step.checkLoop?.execution?.completed===true&&step.checkLoop.status==="blocked";
    const continuing=current.campaign?.activeStep?.stepId===step.stepId&&current.campaign.activeStep.stage==="executing";
    await this.checkpointService?.assertStorageBudget?.(root,current,{additionalBytes:2*1024*1024});if(!continuing)await this.checkpointService.assertStepPreconditions(root,current,step);
    if(continuing)commandId=current.campaign.activeStep.commandId;
    const attempt=continuing?current.campaign.activeStep.attempt:Number(step.attempt||0)+1,started=continuing?current:await this.store.update(root,current.sessionId,{expectedRevision:current.revision,commandId:`${commandId}:intent`,type:"campaign-step-execution"},next=>{next.campaign.activeStep={stepId:step.stepId,attempt,stage:"executing",startedAt:this.clock(),commandId};return next;});this.changed(started,"campaign-step-execution");
    const outcome=await this.campaignRunner.runStep({session:started,step:started.implementationPlan.steps.find(item=>item.stepId===step.stepId),projectRoot:root}),treeMutations=await this.checkpointService.mutationManifest(root,started.baseline),allowed=new Set(step.writeSet||[]),previousOwned=new Map((started.campaign?.mutations||[]).map(item=>[item.path,item])),treeByPath=new Map(treeMutations.map(item=>[item.path,item]));
    const declaredMutations=checkingOnly?[]:outcome.execution?.mutations||[],declaredPaths=new Set(declaredMutations.map(item=>typeof item==="string"?item:item?.path).filter(Boolean).map(String));
    if([...declaredPaths].some(item=>!allowed.has(item)))throw Object.assign(new Error("Campaign executor declared a path outside the reviewed step write set."),{code:"STEP_WRITE_SET_VIOLATION",paths:[...declaredPaths].filter(item=>!allowed.has(item))});
    const sameOwnedState=(now,before)=>Boolean(now&&before)&&(now.afterHash??null)===(before.afterHash??null)&&(now.afterType??null)===(before.afterType??null);
    const changedAllowed=new Set([...allowed].filter(item=>{const now=treeByPath.get(item)||null,before=previousOwned.get(item)||null;return !(now===null&&before===null)&&!sameOwnedState(now,before);})),undeclared=[...changedAllowed].filter(item=>!declaredPaths.has(item)),missing=[...declaredPaths].filter(item=>!changedAllowed.has(item));
    if(undeclared.length||missing.length)throw Object.assign(new Error("Campaign write ownership does not match the executor result."),{code:"STEP_WRITE_OWNERSHIP_CONFLICT",undeclared,missing});
    const baselineByPath=new Map(this.checkpointService.baselineEntries(started.baseline).map(item=>[item.path,item]));
    for(const declared of declaredMutations.filter(item=>item&&typeof item==="object")){const relative=String(declared.path||""),actual=treeByPath.get(relative)||{afterHash:baselineByPath.get(relative)?.hash||null,afterType:baselineByPath.get(relative)?.type||null};if(Object.prototype.hasOwnProperty.call(declared,"afterHash")&&(declared.afterHash??null)!==(actual.afterHash??null))throw Object.assign(new Error("Campaign output changed after the isolated executor applied it."),{code:"STEP_WRITE_OWNERSHIP_CONFLICT",path:relative,expected:declared.afterHash??null,actual:actual.afterHash??null});}
    const ownedPaths=new Set(declaredPaths);
    const mutationRecords=[];
    for(const relative of ownedPaths){const baselineEntry=baselineByPath.get(relative),previous=previousOwned.get(relative),mutation=treeByPath.get(relative)||{path:relative,beforeHash:previous?.afterHash||null,afterHash:baselineEntry?.hash||null,beforeType:previous?.afterType||null,afterType:baselineEntry?.type||null,kind:"reverted"};let afterBlobHash=null;if(mutation.afterType==="file"){const content=await fs.readFile(path.resolve(root,...relative.split("/")));if(crypto.createHash("sha256").update(content).digest("hex")!==mutation.afterHash)throw Object.assign(new Error("Campaign mutation changed while it was being recorded."),{code:"STEP_EXPECTED_HASH_MISMATCH",path:relative});afterBlobHash=(await this.store.putBlob(root,started.sessionId,content)).hash;}mutationRecords.push({...mutation,stepId:step.stepId,attempt,resultVersion:outcome.loop.resultVersion,afterBlobHash,verification:structuredClone(outcome.loop),recordedAt:this.clock()});}
    const ownedMap=new Map(previousOwned);for(const relative of ownedPaths){const mutation=treeByPath.get(relative);if(mutation)ownedMap.set(relative,{...mutation,afterBlobHash:mutationRecords.find(item=>item.path===relative)?.afterBlobHash||null});else ownedMap.delete(relative);}
    const ownedMutations=[...ownedMap.values()].sort((a,b)=>a.path.localeCompare(b.path)),ownedPathSet=new Set(ownedMutations.map(item=>item.path)),concurrentChanges=treeMutations.filter(item=>!ownedPathSet.has(item.path));
    const changed=[...new Set([...ownedPaths,...treeMutations.filter(item=>{const previous=(started.campaign?.observedTreeMutations||[]).find(value=>value.path===item.path);return JSON.stringify(previous||null)!==JSON.stringify(item);}).map(item=>item.path)])],projection=changed.length?await this.mutationProjection(root,started,changed,{preserveGrantId:campaignGrant.grantId}):null;
    const value=await this.commitRunBoundary(root,started.sessionId,{commandId,type:"campaign-step-result",pendingKind:"campaign-loop",phases:["fixing","paused","stopped"]},next=>{
      if(projection)Object.assign(next,projection);
      const target=next.implementationPlan.steps.find(item=>item.stepId===step.stepId),freshFiles=new Map((next.inventory?.entries||[]).filter(item=>item.kind==="file").map(item=>[item.path,item.hash||null]));
      target.attempt=(target.attempt||0)+(checkingOnly?0:1);target.resultVersion=outcome.loop.resultVersion;target.checkLoop=outcome.loop;target.checkRetryOnly=false;
      if(["pass","unverified"].includes(outcome.loop.status)){
        target.state=outcome.loop.status==="pass"?"confirmed":"unverified";target.blockedReason=null;
        for(const later of next.implementationPlan.steps){
          if(later.stepId===target.stepId||stepExecutionAvailable(later))continue;
          for(const record of mutationRecords){
            if(!(later.writeSet||[]).includes(record.path))continue;
            if(!(later.dependencies||[]).includes(target.stepId))throw Object.assign(new Error("Overlapping steps must have a reviewed dependency."),{code:"STEP_WRITE_SET_VIOLATION",path:record.path});
            later.expectedHashes={...(later.expectedHashes||{}),[record.path]:record.afterHash??null};
          }
        }
      }
      else if(outcome.loop.status==="findings"&&target.attempt<=target.retryBudget){target.state="revise";target.expectedHashes=Object.fromEntries((target.writeSet||[]).map(item=>[item,freshFiles.has(item)?freshFiles.get(item):target.expectedHashes?.[item]??null]));}
      else if(outcome.loop.status==="blocked"){
        target.state="blocked";target.blockedReason=outcome.loop.checks.find(item=>item.state==="blocked")?.reason||"step-check-blocked";
        target.expectedHashes=Object.fromEntries((target.writeSet||[]).map(item=>[item,freshFiles.has(item)?freshFiles.get(item):target.expectedHashes?.[item]??null]));
      }else target.state="blocked";
      next.campaign.stepChecks.push(outcome.loop);next.campaign.mutations=ownedMutations;next.campaign.mutationRecords=[...(next.campaign.mutationRecords||[]),...mutationRecords];next.campaign.concurrentChanges=concurrentChanges;next.campaign.observedTreeMutations=treeMutations;next.campaign.activeStep=null;
      if(next.implementationPlan.steps.every(stepExecutionAvailable)){
        next.pendingRun=null;
        if(next.setup?.finalChecksEnabled===false){next.phase="complete";next.campaign.state="complete";const unverifiedSteps=next.implementationPlan.steps.filter(item=>item.state==="unverified").length;next.result=unverifiedSteps?{status:"attention",reason:"step-check-unverified",unverifiedSteps,finalChecksSkipped:true}:{status:"complete",reason:"final-checks-disabled"};next.report=this.reportService?.create(next)||null;}
        else{next.phase="integration-verify";next.campaign.state="integration-verify";next.recheckNeedsDynamicGrant=Boolean(next.dynamicPlan?.methods?.length);}
      }
      return this.applyBoundaryControl(next);
    });await this.cleanupRecoveredStepWorkspaces(root,value);return this.changed(value,"campaign-step-result");
  }
  async runCampaignLoop(root,current,baseCommandId){
    let working=current;
    try{
      while(working.phase==="fixing"){
        const steps=working.implementationPlan?.steps||[],confirmed=new Set(steps.filter(stepExecutionAvailable).map(item=>item.stepId));
        const step=steps.find(item=>["planned","revise"].includes(item.state)&&(item.dependencies||[]).every(id=>confirmed.has(id)));
        if(!step){
          working=await this.store.update(root,working.sessionId,{expectedRevision:working.revision,commandId:`${baseCommandId}:dependency-blocked`,type:"campaign-blocked"},next=>{
            const blocked=(next.implementationPlan?.steps||[]).filter(item=>item.state==="blocked"),exhausted=blocked.filter(item=>Number(item.attempt||0)>Number(item.retryBudget||0));
            next.pendingRun=null;
            if(blocked.length&&!exhausted.length){next.phase="paused";next.suspendedPhase="fixing";next.suspendedPendingRun={kind:"campaign-loop",commandId:baseCommandId,startedAt:this.clock()};const conflicts=next.campaign?.conflicts||[],reason=conflicts.some(item=>blocked.some(value=>value.stepId===item.stepId))?"campaign-concurrent-edit":"campaign-branch-blocked";next.result={status:"blocked",reason,stepIds:blocked.map(item=>item.stepId),conflicts};}
            else{next.phase="attention";next.result={status:"attention",reason:exhausted.length?"campaign-retry-budget-exhausted":"campaign-dependency-blocked",stepIds:(exhausted.length?exhausted:blocked).map(item=>item.stepId)};}
            return next;
          });
          return this.changed(working,"campaign-blocked");
        }
        try{working=await this.executeCampaignStep(root,working,step,`${baseCommandId}:step:${step.stepId}:${Number(step.attempt||0)+1}`);}
        catch(error){
          if(!["STEP_EXPECTED_HASH_MISMATCH","STEP_RESOURCE_LOCKED"].includes(error?.code))throw error;
          const latest=await this.get(root,working.sessionId),attempt=Math.max(Number(step.attempt||0)+1,Number(latest.campaign?.activeStep?.attempt||0));
          working=await this.store.update(root,latest.sessionId,{expectedRevision:latest.revision,commandId:`${baseCommandId}:conflict:${step.stepId}:${attempt}`,type:"campaign-step-conflict",data:{stepId:step.stepId,path:error.path||null,code:error.code}},next=>{
            const target=next.implementationPlan.steps.find(item=>item.stepId===step.stepId);target.state="blocked";target.attempt=attempt;target.blockedReason=error.code==="STEP_RESOURCE_LOCKED"?"resource-conflict":"concurrent-edit";
            next.campaign.activeStep=null;next.campaign.conflicts=[...(next.campaign.conflicts||[]),{stepId:step.stepId,path:error.path||null,code:error.code,expected:error.expected??null,actual:error.actual??null,modelRun:error.modelRun||null,at:this.clock()}];next.error=null;return next;
          });this.changed(working,"campaign-step-conflict");
        }
      }
      if(working.phase==="complete"&&working.campaign?.state==="complete"&&this.campaignCommitService)return this.finalizeCampaign(root,working,baseCommandId);
      if(working.phase==="integration-verify"){
        if((working.dynamicPlan?.methods||[]).length)return this.continueAutomaticProjectWrite(root,working,baseCommandId);
        const started=await this.store.update(root,working.sessionId,{expectedRevision:working.revision,commandId:`${baseCommandId}:automatic-final-recheck`,type:"final-recheck-started"},next=>{next.phase="reauditing";next.recheck={state:"running",beforeGeneration:next.generation,beforeFindings:structuredClone(next.findings||[]),beforeResult:structuredClone(next.result)};next.pendingRun={kind:"final-recheck",commandId:baseCommandId,stage:"queued",queuedAt:this.clock()};return next;});this.changed(started,"automatic-final-recheck");return this.runStructuredAudit(root,started,`${baseCommandId}:automatic`,true);
      }
      return working;
    }catch(error){return this.failRun(root,working,baseCommandId,error);}
  }
  async runCampaignStep(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if(command.retryChecksOnly===true){
      const step=current.implementationPlan?.steps?.find(item=>item.stepId===command.stepId);
      if(current.phase==="complete"&&!current.pendingRun&&current.campaign&&step?.state==="confirmed"&&step.checkLoop?.execution?.completed===true&&current.implementationPlan.steps.every(item=>item.state==="confirmed")){
        if(current.commitResult?.state==="verified")return current;
        if(this.campaignCommitService)return this.finalizeCampaign(root,current,command.commandId);
      }
      if(!["attention","complete"].includes(current.phase)||current.pendingRun||step?.state!=="unverified"||step.checkLoop?.execution?.completed!==true)throw Object.assign(new Error("No completed implementation with an unverified check is available."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
      const started=await this.update(root,current,command,"step-check-retry-started",next=>{next.pendingRun={kind:"step-check-retry",commandId:command.commandId,stepId:step.stepId};next.implementationPlan.steps.find(item=>item.stepId===step.stepId).checkAttempt=Number(step.checkAttempt||0)+1;return next;});
      return this.scheduleBackground(root,started,command.commandId,()=>this.retryCompletedStepChecks(root,started,command.commandId));
    }
    if (current.phase !== "fixing") throw Object.assign(new Error("Campaign is not fixing."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const step = current.implementationPlan.steps.find(item => item.stepId === command.stepId); if (!step) throw Object.assign(new Error("Implementation step not found."), {code:"STEP_NOT_FOUND"});
    return this.executeCampaignStep(root,current,step,command.commandId);
  }
  async retryCompletedStepChecks(root,current,baseCommandId){
    const step=current.implementationPlan.steps.find(item=>item.stepId===current.pendingRun.stepId),scanned=await this.inventoryService.scan(root,{exclusions:current.setup?.exclusions||[]}),fresh=new Map(scanned.entries.map(item=>[item.path,item]));
    for(const entry of current.inventory?.entries||[])if(entry.kind==="file"&&entry.coverage==="included"&&entry.hash!==fresh.get(entry.path)?.hash)throw Object.assign(new Error("Project files changed after the last audit; run a fresh audit before retaining completed checks."),{code:"PROJECT_CHANGED",path:entry.path});
    const outcome=await this.campaignRunner.runStep({session:current,step:{...step,checkRetryOnly:true},projectRoot:root});
    const value=await this.commitRunBoundary(root,current.sessionId,{commandId:`${baseCommandId}:checked`,type:"step-check-retry-complete",pendingKind:"step-check-retry",phases:["attention","complete","paused","stopped"]},next=>{
      const target=next.implementationPlan.steps.find(item=>item.stepId===step.stepId);target.checkLoop=outcome.loop;target.resultVersion=outcome.loop.resultVersion;target.state=outcome.loop.status==="pass"?"confirmed":outcome.loop.status==="unverified"?"unverified":"blocked";
      next.inventory=inventoryForReviewedPaths(scanned,next.reviewedScope?.paths||scanned.reviewedPaths,{selection:next.scope.kind==="selection"});next.result=computeResult({criteria:next.criteria,findings:next.findings,coverage:next.inventory.coverage,implementationSteps:next.implementationPlan.steps});if(outcome.loop.status!=="pass")next.result={...next.result,status:"attention",reason:"step-check-not-confirmed"};if(next.recheck?.result)next.recheck={...next.recheck,state:"complete"};next.pendingRun=null;next.phase=next.result.status==="complete"?"complete":"attention";next.report=this.reportService?.create(next)||null;return next;
    });
    const changed=this.changed(value,"step-check-retry-complete");
    if(changed.phase==="complete"&&changed.campaign&&changed.implementationPlan.steps.every(item=>item.state==="confirmed")&&changed.commitResult?.state!=="verified"&&this.campaignCommitService)return this.finalizeCampaign(root,changed,baseCommandId);
    return changed;
  }
  async finalRecheck(root, sessionId, command = {}) {
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if (!["integration-verify", "reauditing"].includes(current.phase)) throw Object.assign(new Error("Final recheck is not available."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const dynamicCapabilities=[...new Set((current.dynamicPlan?.methods || []).map(item=>item.method))];
    if(dynamicCapabilities.length){if(current.recheckNeedsDynamicGrant)throw Object.assign(new Error("Final dynamic recheck requires a fresh visible grant."),{code:"CAPABILITY_GRANT_REQUIRED"});this.grantService.assertMatches(this.latestGrant(current,"dynamic-execution"),{sessionId:current.sessionId,generation:current.generation,scopeHash:current.reviewedScope?.hash||current.scope.hash,planHash:current.criteriaPlan.hash,capabilities:dynamicCapabilities,mode:"structured"});}
    const started = await this.update(root, current, command, "final-recheck-started", next => { next.phase = "reauditing"; next.recheck={state:"running",beforeGeneration:next.generation,beforeFindings:structuredClone(next.findings||[]),beforeResult:structuredClone(next.result)};next.pendingRun = {kind:"final-recheck", commandId:command.commandId,stage:"queued",queuedAt:this.clock()}; return next; });
    return this.scheduleBackground(root,started,command.commandId,()=>this.runStructuredAudit(root, started, command.commandId, true));
  }
  async restoreBaseline(root, sessionId, command = {}) {
    command[SOURCE_REVIEW_PERMIT]?.validate?.();
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if (!current.baseline) throw Object.assign(new Error("Baseline is unavailable."), {code:"BASELINE_UNAVAILABLE"});
    const preview = await this.checkpointService.restore(root, current, current.baseline, {dryRun:true});
    if (command.confirmed !== true) return {...current, restorePreview:preview};
    if(command[SOURCE_REVIEW_FINGERPRINT]&&preview.currentTreeFingerprint!==command[SOURCE_REVIEW_FINGERPRINT])throw Object.assign(new Error("Проект изменился после показа восстановления. Нужен актуальный просмотр."),{code:"RESTORE_PREVIEW_STALE"});
    const started=await this.update(root,current,command,"baseline-restore-started",next=>{next.phase="recovery-required";next.pendingRestore={previousPhase:current.phase,preview,startedAt:this.clock()};next.result={status:"attention",reason:"baseline-restore-running"};return next;},{changes:preview.changes||[]});
    try{
      const restore=await this.checkpointService.restore(root,started,started.baseline,{expectedCurrentFingerprint:command[SOURCE_REVIEW_FINGERPRINT]||null});
      const projection=await this.mutationProjection(root,started,restore.changes||[]);
      const value=await this.store.update(root,sessionId,{expectedRevision:started.revision,commandId:`${command.commandId}:commit`,type:"baseline-restored"},next=>{Object.assign(next,projection);next.restore={...restore,commandId:command.commandId};next.pendingRestore=null;next.phase="attention";next.result={status:"attention",reason:"baseline-restored-needs-recheck"};return next;});
      return this.changed(value,"baseline-restored");
    }catch(error){
      if(error?.nativeEffectNotStarted===true){
        await this.store.update(root,sessionId,{expectedRevision:started.revision,commandId:`${command.commandId}:not-started`,type:"baseline-restore-not-started"},next=>{next.phase=next.pendingRestore?.previousPhase||"attention";next.pendingRestore=null;next.result={status:"attention",reason:error.code};return next;});throw error;
      }
      await this.store.update(root,sessionId,{expectedRevision:started.revision,commandId:`${command.commandId}:failed`,type:"baseline-restore-failed",data:{code:String(error?.code||"BASELINE_RESTORE_FAILED")}},next=>{next.pendingRestore={...(next.pendingRestore||{}),failedAt:this.clock(),error:{code:String(error?.code||"BASELINE_RESTORE_FAILED"),message:String(error?.message||error)}};next.phase="recovery-required";next.result={status:"attention",reason:"baseline-restore-incomplete"};return next;}).catch(()=>{});
      throw error;
    }
  }
  async pinReport(root, sessionId, command = {}) {
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;if(!current.report)throw Object.assign(new Error("Final report is unavailable."),{code:"REPORT_UNAVAILABLE"});
    return this.update(root,current,command,"report-pin",next=>{next.report={...next.report,pinned:command.pinned!==false,pinnedAt:command.pinned===false?null:this.clock()};return next;});
  }
  async exportReport(root, sessionId) { const current=await this.get(root,sessionId);if(!current.report)throw Object.assign(new Error("Final report is unavailable."),{code:"REPORT_UNAVAILABLE"});return {sessionId,currentRevision:current.revision,json:this.reportService.exportJson(current.report)}; }
  async runRetention(root, sessionId, command = {}) {
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;const plan=this.retentionService.plan(current,{forceRaw:command.forceRaw===true}),deletedAt=this.clock();
    const started=await this.update(root,current,command,"retention-started",next=>{if(plan.deleteEvidence)next.evidence=(next.evidence||[]).map(item=>item.available===false?item:evidenceTombstone(item,deletedAt,command.forceRaw===true?"early-deletion":"retention"));next.retention={...plan,state:"deleting",startedAt:deletedAt,trigger:command.forceRaw===true?"user":"lifecycle"};return next;});
    return this.continueRetention(root,started,command.commandId);
  }
  async continueRetention(root,current,baseCommandId){
    const plan=current.retention||{};for(const hash of [...new Set(plan.deleteBlobs||[])])await this.store.deleteBlob(root,current.sessionId,hash);
    const latest=await this.get(root,current.sessionId),updated=await this.store.update(root,current.sessionId,{expectedRevision:latest.revision,commandId:`${baseCommandId}:commit`,type:"retention"},next=>{if(plan.deleteStructured){next.findings=[];next.decisions=[];next.fixAnalysis=null;next.fixPlan=null;next.report=null;}next.retention={...plan,state:"applied",appliedAt:this.clock()};return next;});
    if(plan.deleteStructured)await this.store.pruneStructured(root,current.sessionId);return this.changed(updated,"retention");
  }
  async runRetentionSweep(root){
    if(!this.retentionService)return [];
    const changed=[];
    for(const summary of await this.list(root)){
      const current=await this.get(root,summary.sessionId);if(current.retention?.state==="deleting"){changed.push(await this.continueRetention(root,current,`retention-recovery-${current.revision}`));continue;}const plan=this.retentionService.plan(current);
      if(!plan.deleteEvidence&&!plan.deleteStructured)continue;
      changed.push(await this.runRetention(root,current.sessionId,{commandId:`retention-lifecycle-${current.revision}-${Date.now()}`,expectedRevision:current.revision}));
    }
    return changed;
  }
  async pause(root, sessionId, command = {}) {
    if(this.queueAdapter&&command[NATIVE_QUEUE_CONTROL]!==true&&command.accountSwitch!==true)return this.queueAdapter.control(root,sessionId,command,"pause");
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if(command.accountSwitch!==true&&current.accountSwitchPending===true&&current.phase==="paused"){
      const paused=await this.update(root,current,command,"pause",next=>{next.accountSwitchPending=false;return next;});await this.turnControlAdapter?.stop?.(sessionId,{projectId:paused.projectId,projectRoot:root});return paused;
    }
    if (["stopped","paused"].includes(current.phase)||(["complete","attention"].includes(current.phase)&&!current.pendingRun)) return current;
    const paused=current.pendingRun
      ?await this.update(root,current,command,"pause-requested",next=>{next.pauseRequestedAt=this.clock();next.suspendedPhase=next.phase;next.suspendedPendingRun=next.pendingRun;next.phase="paused";next.pendingRun=null;if(command.accountSwitch===true)next.accountSwitchPending=true;return next;})
      :await this.update(root, current, command, "pause", next => { next.suspendedPhase = next.phase; next.suspendedPendingRun=next.pendingRun;next.phase = "paused"; next.pendingRun = null;if(command.accountSwitch===true)next.accountSwitchPending=true;return next; });
    await this.turnControlAdapter?.stop?.(sessionId,{projectId:paused.projectId,projectRoot:root});return paused;
  }
  prepareResume(next){
    if(next.executionStopProofRequired)throw Object.assign(new Error('Native остановка Проверки проекта ещё не подтверждена.'),{code:'NATIVE_STOP_UNCONFIRMED'});
    next.phase=next.suspendedPhase||"attention";next.pendingRun=next.suspendedPendingRun||null;
    if(next.pendingRun?.kind==="campaign-loop"&&next.implementationPlan)next.implementationPlan.steps=next.implementationPlan.steps.map(item=>{
      if(item.state!=="blocked")return item;
      if(item.checkLoop?.status==="blocked"&&item.checkLoop.execution?.completed===true)return {...item,state:"revise",checkRetryOnly:true,checkAttempt:Number(item.checkAttempt||0)+1};
      return Number(item.attempt||0)<=Number(item.retryBudget||0)?{...item,state:"revise",checkRetryOnly:false}:item;
    });
    if(next.error?.code==="usage_limit_exceeded"||ADMISSION_PAUSE_CODES.has(next.error?.code)){next.error=null;next.result=null;}next.suspendedPhase=null;next.suspendedPendingRun=null;next.pauseRequestedAt=null;next.stopRequestedAt=null;next.resumeRequestedAt=null;next.accountSwitchPending=false;
    return next;
  }
  async resume(root, sessionId, command = {}) {
    if(this.queueAdapter&&command[NATIVE_QUEUE_CONTROL]!==true)return this.queueAdapter.control(root,sessionId,command,"resume");
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if(current.executionStopProofRequired)throw Object.assign(new Error('Native остановка Проверки проекта ещё не подтверждена.'),{code:'NATIVE_STOP_UNCONFIRMED'});
    if (!["paused","stopped"].includes(current.phase)&&!limitInterruptedRead(current)) throw Object.assign(new Error("Session has no resumable pause or interrupted read."), {code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const key=this.backgroundKey(root,sessionId),active=this.backgroundJobs.get(key);
    if(active){
      const marked=await this.update(root,current,command,"resume-requested",next=>{command.assertEffectCurrent?.();next.resumeRequestedAt=this.clock();return next;});
      let continuation;
      continuation=active.catch(()=>{}).then(async()=>{
        const latest=await this.get(root,sessionId);
        if((!["paused","stopped"].includes(latest.phase)&&!limitInterruptedRead(latest))||!latest.resumeRequestedAt)return latest;
        const resumed=await this.store.update(root,sessionId,{expectedRevision:latest.revision,commandId:`${command.commandId}:after-boundary`,type:"resume",assertCurrent:command.assertEffectCurrent},next=>{command.assertEffectCurrent?.();return this.prepareResume(next);});
        command.assertEffectCurrent?.();
        this.changed(resumed,"resume");
        return this.runBackgroundLifecycle(root,resumed,`${command.commandId}:after-boundary`,()=>this.runPending(root,resumed,`${command.commandId}:after-boundary`));
      }).finally(()=>{if(this.backgroundJobs.get(key)===continuation)this.backgroundJobs.delete(key);});
      this.backgroundJobs.set(key,continuation);
      return marked;
    }
    const resumed=await this.update(root, current, command, "resume", next => {command.assertEffectCurrent?.();return this.prepareResume(next);});
    command.assertEffectCurrent?.();
    return this.schedulePending(root,resumed,`${command.commandId}:resume`);
  }
  runPending(root,resumed,base){
    const kind=resumed.pendingRun?.kind;
    if(kind==="fix-specifications")return this.runFixSpecifications(root,resumed,base);
    if(kind==="check-preflight")return this.runCheckPreflight(root,resumed,base);
    if(kind==="semantic-analysis")return this.runSemanticAnalysis(root,resumed,base);
    if(kind==="scope-mapping")return this.prepareScope(root,resumed,base);
    if(kind==="structured-audit")return this.runStructuredAudit(root,resumed,base,false);
    if(kind==="final-recheck")return this.runStructuredAudit(root,resumed,base,true);
    if(kind==="quick-series")return this.runQuickSeries(root,resumed,base);
    if(kind==="campaign-baseline")return this.continueCampaignBaseline(root,resumed,base,resumed.pendingRun.grantId);
    if(kind==="campaign-loop")return this.runCampaignLoop(root,resumed,base);
    if(kind==="fix-analysis")return this.runFixAnalysis(root,resumed,base);
    if(kind==="global-fix-plan")return this.runGlobalFixPlan(root,resumed,base);
    if(kind==="step-check-retry")return this.retryCompletedStepChecks(root,resumed,base);
    return resumed;
  }
  schedulePending(root,resumed,base){
    const kind=resumed.pendingRun?.kind;
    if(kind==="fix-specifications")return this.scheduleBackground(root,resumed,base,()=>this.runFixSpecifications(root,resumed,base));
    if(kind==="check-preflight")return this.scheduleBackground(root,resumed,base,()=>this.runCheckPreflight(root,resumed,base));
    if(kind==="semantic-analysis")return this.scheduleBackground(root,resumed,base,()=>this.runSemanticAnalysis(root,resumed,base));
    if(kind==="scope-mapping")return this.scheduleBackground(root,resumed,base,()=>this.prepareScope(root,resumed,base));
    if(kind==="structured-audit")return this.scheduleBackground(root,resumed,base,()=>this.runStructuredAudit(root,resumed,base,false));
    if(kind==="final-recheck")return this.scheduleBackground(root,resumed,base,()=>this.runStructuredAudit(root,resumed,base,true));
    if(kind==="quick-series")return this.scheduleBackground(root,resumed,base,()=>this.runQuickSeries(root,resumed,base));
    if(kind==="campaign-baseline")return this.scheduleBackground(root,resumed,base,()=>this.continueCampaignBaseline(root,resumed,base,resumed.pendingRun.grantId));
    if(kind==="campaign-loop")return this.scheduleBackground(root,resumed,base,()=>this.runCampaignLoop(root,resumed,base));
    if(kind==="fix-analysis")return this.scheduleBackground(root,resumed,base,()=>this.runFixAnalysis(root,resumed,base));
    if(kind==="global-fix-plan")return this.scheduleBackground(root,resumed,base,()=>this.runGlobalFixPlan(root,resumed,base));
    return resumed;
  }
  async resolveRecovery(root,sessionId,command={}){
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    if(current.phase!=="recovery-required"||current.result?.reason!=="unknown-outcome")throw Object.assign(new Error("Session has no unknown outcome to resolve."),{code:"INVALID_PROJECT_CHECK_TRANSITION"});
    const action=command.action==="retry"?"retry":"attention";
    const savedQuickWrite=action==="retry"&&current.quickSeries&&current.pendingQuickMutations?.mutations?.length;
    const resolved=await this.update(root,current,command,"recovery-resolved",next=>{
      if(savedQuickWrite){next.phase="waiting-permission";next.pendingRun=null;next.quickSeries.state="waiting-permission";next.quickSeries.stopReason="mutation-review";next.result={status:"attention",reason:"mutation-review"};}
      else if(action==="retry"){next.phase=next.suspendedPhase||"attention";next.pendingRun=next.suspendedPendingRun||null;}
      else{next.phase="attention";next.pendingRun=null;next.result={status:"attention",reason:"unknown-outcome-kept-for-review",pendingKind:next.suspendedPendingRun?.kind||null};}
      next.suspendedPhase=null;next.suspendedPendingRun=null;return next;
    },{action,pendingKind:current.suspendedPendingRun?.kind||null});
    if(savedQuickWrite)return this.continueAutomaticProjectWrite(root,resolved,`${command.commandId}:recovery-write`);
    return action==="retry"?this.schedulePending(root,resolved,`${command.commandId}:recovery-retry`):resolved;
  }
  async cancelPreview(root,current){
    if(current.baseline?.state==="verified")return this.checkpointService.restore(root,current,current.baseline,{dryRun:true});
    const journals=current.quickPassJournals?.length?current.quickPassJournals:[current.quickPassJournal].filter(Boolean);
    if(journals.some(item=>item.state==="committed"&&item.rollback?.state!=="rolled-back"))return this.quickPassJournal.previewRollbackSeries(root,journals);
    return {state:"dry-run",changes:[],conflicts:[],verified:true,restoreRequired:false};
  }
  async cancelSession(root,sessionId,command={}){
    command[SOURCE_REVIEW_PERMIT]?.validate?.();
    const current=await this.get(root,sessionId);if(!this.validateCommand(current,command))return current;
    if(current.pendingRun)throw Object.assign(new Error("Pause or stop the active run before cancelling the session."),{code:"PROJECT_CHECK_CANCEL_BUSY"});
    const author=String(command.author||"user").trim();if(!author)throw Object.assign(new Error("Cancellation author is required."),{code:"INVALID_PROJECT_CHECK_CANCEL"});
    const preview=await this.cancelPreview(root,current);
    if(command.confirmed!==true)return {...current,cancelPreview:preview};
    if(command[SOURCE_REVIEW_FINGERPRINT]&&preview.currentTreeFingerprint!==command[SOURCE_REVIEW_FINGERPRINT])throw Object.assign(new Error("Проект изменился после показа полной отмены. Нужен актуальный просмотр."),{code:"RESTORE_PREVIEW_STALE"});
    if((preview.conflicts||[]).length)throw Object.assign(new Error("Cancellation restore has conflicts."),{code:"PROJECT_CHECK_CANCEL_CONFLICT",paths:preview.conflicts});
    const started=await this.update(root,current,command,"session-cancel-started",next=>{next.pendingCancellation={author,preview,previousPhase:next.phase,startedAt:this.clock()};next.phase="recovery-required";return next;},{author,changes:preview.changes||[]});
    try{
      let restore;
      if(started.baseline?.state==="verified")restore=await this.checkpointService.restore(root,started,started.baseline,{expectedCurrentFingerprint:command[SOURCE_REVIEW_FINGERPRINT]||null});
      else{const journals=started.quickPassJournals?.length?started.quickPassJournals:[started.quickPassJournal].filter(Boolean);restore=journals.some(item=>item.state==="committed"&&item.rollback?.state!=="rolled-back")?await this.quickPassJournal.rollbackSeries(root,started,journals):{state:"not-required",changes:[],verified:true};}
      if(restore.verified!==true)throw Object.assign(new Error("Cancellation requires a verified restore."),{code:"PROJECT_CHECK_CANCEL_RESTORE_UNVERIFIED",paths:restore.conflicts||[]});
      const result=await this.store.cancelSession(root,sessionId,{expectedRevision:started.revision,commandId:`${command.commandId}:commit`,restore,author});
      this.emit("changed",{projectId:started.projectId,sessionId,revision:started.revision,reason:"session-cancelled",deleted:true});
      return result;
    }catch(error){
      if(error?.nativeEffectNotStarted===true){
        await this.store.update(root,sessionId,{expectedRevision:started.revision,commandId:`${command.commandId}:not-started`,type:"session-cancel-not-started"},next=>{next.phase=next.pendingCancellation?.previousPhase||"attention";next.pendingCancellation=null;next.result={status:"attention",reason:error.code};return next;});throw error;
      }
      await this.store.update(root,sessionId,{expectedRevision:started.revision,commandId:`${command.commandId}:failed`,type:"session-cancel-failed",data:{code:String(error?.code||"PROJECT_CHECK_CANCEL_FAILED")}},next=>{next.pendingCancellation={...(next.pendingCancellation||{}),failedAt:this.clock(),error:{code:String(error?.code||"PROJECT_CHECK_CANCEL_FAILED"),message:String(error?.message||error)}};next.pendingRun=null;next.phase="recovery-required";return next;}).catch(()=>{});
      throw error;
    }
  }
  async stop(root, sessionId, command = {}) {
    if(this.queueAdapter&&command[NATIVE_QUEUE_CONTROL]!==true)return this.queueAdapter.control(root,sessionId,command,"stop");
    const current = await this.get(root, sessionId); if (!this.validateCommand(current, command)) return current;
    if(current.phase==="stopped")return current;
    const stopped=current.pendingRun
      ?await this.update(root,current,command,"stop-requested",next=>{next.stopRequestedAt=this.clock();next.suspendedPhase=next.phase;next.suspendedPendingRun=next.pendingRun;next.phase="stopped";next.pendingRun=null;return next;})
      :await this.update(root,current,command,"stop",next=>{if(!["complete","attention"].includes(next.phase)){if(next.phase!=="paused"){next.suspendedPhase=next.phase;next.suspendedPendingRun=next.pendingRun;}next.phase="stopped";}next.pendingRun=null;if(next.quickSeries)next.quickSeries.stopReason="user-stopped";return next;});
    if(stopped.phase==="stopped")await this.turnControlAdapter?.stop?.(sessionId,{projectId:stopped.projectId,projectRoot:root});
    return stopped;
  }
  async failRun(root, current, baseCommandId, error) {
    const latest = await this.get(root, current.sessionId),uncertain=(latest.pendingRun||latest.suspendedPendingRun)?.kind==="campaign-loop"&&latest.campaign?.activeStep?.stage==="executing";
    if(error?.nativeEffectUnknown===true){
      const value=await this.store.update(root,latest.sessionId,{expectedRevision:latest.revision,commandId:`${baseCommandId}:unknown:${latest.revision}`,type:"native-turn-unconfirmed"},next=>{
        const manuallySuspended=["paused","stopped"].includes(next.phase);
        if(!manuallySuspended){next.suspendedPhase=next.phase;next.suspendedPendingRun=next.pendingRun;next.phase="recovery-required";next.pendingRun=null;}
        next.error={code:String(error.code||"PROJECT_CHECK_TURN_UNCONFIRMED"),message:String(error.message||error)};
        next.executionConfirmation={state:"unconfirmed",threadId:error.nativeThreadId||null,turnId:error.nativeTurnId||null};
        next.result={status:"attention",reason:"unknown-outcome",pendingKind:(next.pendingRun||next.suspendedPendingRun)?.kind||null};return next;
      });return this.changed(value,"native-turn-unconfirmed");
    }
    if(latest.phase==="stopped"||latest.phase==="paused"){
      if(latest.phase==="stopped"&&latest.stopRequestedAt)return this.changed(await this.store.update(root,latest.sessionId,{expectedRevision:latest.revision,commandId:`${baseCommandId}:stop-confirmed:${latest.revision}`,type:"stop-confirmed"},next=>{next.stopRequestedAt=null;return next;}),"stop-confirmed");
      return latest;
    }
    if(ADMISSION_PAUSE_CODES.has(error?.code)){
      const value=await this.store.update(root,latest.sessionId,{expectedRevision:latest.revision,commandId:`${baseCommandId}:admission-paused:${latest.revision}`,type:"admission-paused"},next=>{
        next.suspendedPhase=next.phase;next.suspendedPendingRun=next.pendingRun;next.pendingRun=null;next.phase="paused";next.error={code:error.code,message:String(error.message||error)};next.result={status:"attention",reason:"admission-paused"};return next;
      });return this.changed(value,"admission-paused");
    }
    if (error?.code === "STALE_PROJECT_CHECK_REVISION" && latest.revision !== current.revision) return latest;
    const value = await this.store.update(root, latest.sessionId, {expectedRevision:latest.revision, commandId:`${baseCommandId}:failed:${latest.revision}`, type:uncertain?"recovery-required":"run-failed"}, next => { next.error = {code:String(error?.code || "PROJECT_CHECK_FAILED"), message:String(error?.message || error)};if(uncertain){next.suspendedPhase="fixing";next.suspendedPendingRun={...(next.pendingRun||next.suspendedPendingRun),activeStep:structuredClone(next.campaign.activeStep)};next.phase="recovery-required";next.pendingRun=null;next.result={status:"attention",reason:"unknown-outcome",pendingKind:"campaign-loop",stepId:next.campaign.activeStep.stepId,attempt:next.campaign.activeStep.attempt};}else{if(error?.code==="usage_limit_exceeded"&&RESUMABLE_READ_RUNS.has(next.pendingRun?.kind)&&(!["structured-audit","final-recheck"].includes(next.pendingRun.kind)||!(next.dynamicPlan?.methods||[]).length)){next.suspendedPhase=next.phase;next.suspendedPendingRun=next.pendingRun;}next.phase="attention";next.pendingRun=null;next.result = error?.reason === "storage" ? {status:"blocked",reason:"storage",code:next.error.code} : {status:"attention", reason:next.error.code};} return next; });
    return this.changed(value, "failed");
  }
  async reconcileQuickSeries(root,session){const journal=await this.store.readQuickPassJournal(root,session.sessionId);const value=await this.store.update(root,session.sessionId,{expectedRevision:session.revision,commandId:`quick-reconcile-${session.revision}`,type:"quick-recovery"},next=>{next.quickPassJournal=journal||next.quickPassJournal;if(journal?.state==="committed"&&!(next.quickPassJournals||[]).some(item=>item.pass===journal.pass&&item.grantId===journal.grantId))next.quickPassJournals=[...(next.quickPassJournals||[]),journal];next.pendingRun=null;next.phase="recovery-required";next.quickSeries.state="attention";next.quickSeries.stopReason="unknown-outcome";next.result={status:"attention",reason:"unknown-outcome"};return next;});return this.changed(value,"quick-recovery");}
  async recoverPendingRestore(root,session){
    const changes=await this.checkpointService.mutationManifest(root,session.baseline),restored=changes.length===0;
    if(!restored){const value=await this.store.update(root,session.sessionId,{expectedRevision:session.revision,commandId:`restore-reconcile-${session.revision}`,type:"baseline-restore-recovery"},next=>{next.phase="recovery-required";next.result={status:"attention",reason:"baseline-restore-incomplete",remainingPaths:changes.map(item=>item.path)};return next;});return this.changed(value,"baseline-restore-recovery");}
    const projection=await this.mutationProjection(root,session,session.pendingRestore?.preview?.changes||[]),expectedFingerprint=session.baseline.treeFingerprint||null,restore={state:"restored",changes:session.pendingRestore?.preview?.changes||[],expectedFingerprint,actualFingerprint:expectedFingerprint,verified:true,recovered:true};
    const value=await this.store.update(root,session.sessionId,{expectedRevision:session.revision,commandId:`restore-reconcile-${session.revision}`,type:"baseline-restored"},next=>{Object.assign(next,projection);next.restore=restore;next.pendingRestore=null;next.phase="attention";next.result={status:"attention",reason:"baseline-restored-needs-recheck"};return next;});return this.changed(value,"baseline-restored");
  }
  async recoverPendingCancellation(root,session){
    let verification={verified:true,conflicts:[]},restore={state:"not-required",changes:[],verified:true,recovered:true};
    if(session.baseline?.state==="verified"){
      const changes=await this.checkpointService.mutationManifest(root,session.baseline);verification={verified:changes.length===0,conflicts:changes.map(item=>item.path)};restore={state:verification.verified?"restored":"attention",changes:session.pendingCancellation?.preview?.changes||[],conflicts:verification.conflicts,verified:verification.verified,recovered:true};
    }else{
      const journals=session.quickPassJournals?.length?session.quickPassJournals:[session.quickPassJournal].filter(Boolean);
      if(journals.some(item=>item.state==="committed"&&item.rollback?.state!=="rolled-back")){verification=await this.quickPassJournal.verifySeriesRolledBack(root,journals);restore={state:verification.verified?"rolled-back":"attention",changes:session.pendingCancellation?.preview?.changes||[],conflicts:verification.conflicts,verified:verification.verified,recovered:true};}
    }
    if(verification.verified){const result=await this.store.cancelSession(root,session.sessionId,{expectedRevision:session.revision,commandId:`cancel-reconcile-${session.revision}`,restore,author:session.pendingCancellation?.author||"recovery"});this.emit("changed",{projectId:session.projectId,sessionId:session.sessionId,revision:session.revision,reason:"session-cancelled",deleted:true});return result;}
    const value=await this.store.update(root,session.sessionId,{expectedRevision:session.revision,commandId:`cancel-reconcile-${session.revision}`,type:"session-cancel-recovery"},next=>{next.phase="recovery-required";next.result={status:"attention",reason:"cancellation-restore-incomplete",remainingPaths:verification.conflicts};return next;});return this.changed(value,"session-cancel-recovery");
  }
  async cleanupRecoveredStepWorkspaces(root,session){
    if(session.campaign?.activeStep||typeof this.store.paths!=="function")return false;
    const workspaceRoot=path.join(this.store.paths(root,session.sessionId).campaign,"workspaces");
    try{await fs.rm(workspaceRoot,{recursive:true,force:true,maxRetries:10,retryDelay:100});return true;}catch(error){if(error?.code==="ENOENT")return true;return false;}
  }
  async cleanupRecoveredQuickContexts(root,session){
    const pendingKind=(session.pendingRun||session.suspendedPendingRun)?.kind;
    if(["quick-series","quick-mutation"].includes(pendingKind)||typeof this.store.paths!=="function")return false;
    const contextRoot=path.join(this.store.paths(root,session.sessionId).scope,"quick-contexts");
    try{await fs.rm(contextRoot,{recursive:true,force:true,maxRetries:10,retryDelay:100});return true;}catch(error){if(error?.code==="ENOENT")return true;return false;}
  }
  async recover(root) {
    await this.store.reconcileIndex?.(root);
    await this.runRetentionSweep(root);
    const recovered = [];
    for (const summary of await this.list(root)) {
      await this.store.migrate?.(root,summary.sessionId);let session = await this.get(root, summary.sessionId);
      // A saved model answer awaiting permission is not an interrupted write.
      // Older releases left the finished quick-series run attached to this wait.
      const savedPass=session.quickSeries?.passes?.at(-1),mutationWait=session.pendingQuickMutations;
      if(savedPass?.state==="pass-complete"&&mutationWait?.pass===savedPass.pass&&savedPass.pass===session.quickSeries.completedPasses&&mutationWait.mutations?.length&&(
        session.phase==="waiting-permission"&&session.pendingRun?.kind==="quick-series"
        ||session.phase==="recovery-required"&&session.result?.reason==="unknown-outcome"&&session.quickSeries?.stopReason==="unknown-outcome"&&!session.pendingRun
      )){
        const events=await this.store.eventsFor(root,session.sessionId),lastAnswer=events.findLastIndex(event=>event.type==="quick-pass-result-committed"),afterAnswer=events.slice(lastAnswer+1);
        if(lastAnswer>=0&&!afterAnswer.some(event=>/^quick-mutation-intent(?:-|$)|^quick-mutations-applied|^pause|^stop/u.test(event.type||""))){
          session=await this.store.update(root,session.sessionId,{expectedRevision:session.revision,commandId:`quick-permission-wait-${session.revision}`,type:"quick-permission-wait-restored"},next=>{next.phase="waiting-permission";next.pendingRun=null;next.suspendedPendingRun=null;next.suspendedPhase=null;next.quickSeries.state="waiting-permission";next.quickSeries.stopReason="mutation-review";next.result={status:"attention",reason:"mutation-review"};return next;});
          this.changed(session,"quick-permission-wait-restored");
        }
      }
      // Earlier releases cleared the read continuation on quota failure. The
      // existing committed event identifies this one legacy final read exactly.
      if(session.phase==="attention"&&session.error?.code==="usage_limit_exceeded"&&!session.pendingRun&&!session.suspendedPendingRun&&session.recheck?.state==="running"&&!(session.dynamicPlan?.methods||[]).length&&!session.campaign?.activeStep){
        const event=[...await this.store.eventsFor(root,session.sessionId)].reverse().find(item=>item.type==="final-recheck-started-committed");
        if(event?.commandId){const commandId=event.commandId.replace(/:automatic-final-recheck$/u,"");session=await this.store.update(root,session.sessionId,{expectedRevision:session.revision,commandId:`legacy-read-limit-${session.revision}`,type:"technical-read-migrated"},next=>{next.suspendedPhase="reauditing";next.suspendedPendingRun={kind:"final-recheck",commandId,stage:"executing"};return next;});}
      }
      if(limitInterruptedRead(session)){session=await this.store.update(root,session.sessionId,{expectedRevision:session.revision,commandId:`read-limit-recovery-${session.revision}`,type:"technical-read-resume"},next=>this.prepareResume(next));this.changed(session,"technical-read-resume");}await this.cleanupRecoveredStepWorkspaces(root,session);await this.cleanupRecoveredQuickContexts(root,session);
      if(session.pendingCancellation){recovered.push(await this.recoverPendingCancellation(root,session));continue;}
      if(session.pendingRestore){recovered.push(await this.recoverPendingRestore(root,session));continue;}
      if (!session.pendingRun||["paused","stopped"].includes(session.phase)) continue;
      // These roles read project files; their durable turn identity remains
      // unchanged so saved answers are consumed instead of billed again.
      const readOnlyRecovery={
        "fix-specifications":()=>this.runFixSpecifications(root,session,session.pendingRun.commandId),
        "check-preflight":()=>this.runCheckPreflight(root,session,session.pendingRun.commandId),
        "scope-mapping":()=>this.prepareScope(root,session,session.pendingRun.commandId),
        "semantic-analysis":()=>this.runSemanticAnalysis(root,session,session.pendingRun.commandId),
        "fix-analysis":()=>this.runFixAnalysis(root,session,session.pendingRun.commandId),
        "global-fix-plan":()=>this.runGlobalFixPlan(root,session,session.pendingRun.commandId),
        "step-check-retry":()=>this.retryCompletedStepChecks(root,session,session.pendingRun.commandId)
      };
      if(readOnlyRecovery[session.pendingRun.kind]){
        await this.scheduleBackground(root,session,session.pendingRun.commandId,readOnlyRecovery[session.pendingRun.kind]);recovered.push(session);continue;
      }
      if (session.pendingRun.kind === "quick-series"&&session.pendingRun.stage==="queued"){await this.scheduleBackground(root,session,`${session.pendingRun.commandId}:recovery`,()=>this.runQuickSeries(root,session,`${session.pendingRun.commandId}:recovery`));recovered.push(session);}
      else if (session.pendingRun.kind === "quick-series") recovered.push(await this.reconcileQuickSeries(root,session));
      else if (session.pendingRun.kind === "structured-audit"&&session.pendingRun.stage==="queued"){await this.scheduleBackground(root,session,`${session.pendingRun.commandId}:recovery`,()=>this.runStructuredAudit(root,session,`${session.pendingRun.commandId}:recovery`,false));recovered.push(session);}
      else if (session.pendingRun.kind === "structured-audit"&&!(session.dynamicPlan?.methods||[]).length) {await this.scheduleBackground(root,session,session.pendingRun.commandId,()=>this.runStructuredAudit(root,session,session.pendingRun.commandId,false));recovered.push(session);}
      else if (session.pendingRun.kind === "final-recheck"&&session.pendingRun.stage==="queued"){await this.scheduleBackground(root,session,`${session.pendingRun.commandId}:recovery`,()=>this.runStructuredAudit(root,session,`${session.pendingRun.commandId}:recovery`,true));recovered.push(session);}
      else if (session.pendingRun.kind === "final-recheck"&&!(session.dynamicPlan?.methods||[]).length) {await this.scheduleBackground(root,session,session.pendingRun.commandId,()=>this.runStructuredAudit(root,session,session.pendingRun.commandId,true));recovered.push(session);}
      else if (session.pendingRun.kind === "campaign-baseline") recovered.push(await this.continueCampaignBaseline(root,session,`${session.pendingRun.commandId}:recovery`,session.pendingRun.grantId));
      else if(session.pendingRun.kind==="quick-mutation")recovered.push(await this.reconcileQuickSeries(root,session));
      else if(session.pendingRun.kind==="fix-analysis"&&session.pendingRun.stage==="queued"){await this.scheduleBackground(root,session,`${session.pendingRun.commandId}:recovery`,()=>this.runFixAnalysis(root,session,`${session.pendingRun.commandId}:recovery`));recovered.push(session);}
      else if(session.pendingRun.kind==="global-fix-plan"&&session.pendingRun.stage==="queued"){await this.scheduleBackground(root,session,`${session.pendingRun.commandId}:recovery`,()=>this.runGlobalFixPlan(root,session,`${session.pendingRun.commandId}:recovery`));recovered.push(session);}
      else if(session.pendingRun.kind==="campaign-loop"&&!session.campaign?.activeStep){await this.scheduleBackground(root,session,`${session.pendingRun.commandId}:recovery`,()=>this.runCampaignLoop(root,session,`${session.pendingRun.commandId}:recovery`));recovered.push(session);}
      else if(session.phase==="fixing"&&session.pendingRun.kind==="campaign-loop"&&session.campaign?.activeStep?.stage==="executing"&&(
        session.implementationPlan?.steps?.some(item=>item.stepId===session.campaign.activeStep.stepId&&item.checkRetryOnly===true&&item.checkLoop?.status==="blocked"&&item.checkLoop.execution?.completed===true)
        ||await this.campaignRunner?.executor?.hasPreparedExecution?.({session,step:session.implementationPlan?.steps?.find(item=>item.stepId===session.campaign.activeStep.stepId),projectRoot:root})
      )){
        await this.scheduleBackground(root,session,`${session.pendingRun.commandId}:recovery`,()=>this.runCampaignLoop(root,session,`${session.pendingRun.commandId}:recovery`));recovered.push(session);
      }
      else {
        const value = await this.store.update(root, session.sessionId, {expectedRevision:session.revision, commandId:`reconcile-${session.revision}`, type:"recovery-required"}, next => { next.suspendedPhase=next.phase;next.suspendedPendingRun=next.pendingRun;next.pendingRun=null;next.phase = "recovery-required"; next.result = {status:"attention", reason:"unknown-outcome",pendingKind:next.suspendedPendingRun?.kind||null,stepId:next.campaign?.activeStep?.stepId||null,attempt:next.campaign?.activeStep?.attempt||null}; return next; });
        recovered.push(value);
      }
    }
    return recovered;
  }
}

module.exports = {ProjectCheckSessionService,automaticGrantReviewAllowed,dedupeFindings,inventoryForReviewedPaths,structuredSessionIdFor};
