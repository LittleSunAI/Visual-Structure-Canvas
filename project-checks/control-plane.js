"use strict";

class ProjectChecksControlPlane {
  constructor({service, getProjectRoot}) { this.service = service; this.getProjectRoot = getProjectRoot; }
  root() { return this.getProjectRoot(); }
  async overview() { const root = this.root(); return {projectRoot:root, sessions:await this.service.list(root), checkers:await this.service.catalog(root), methodAvailability:this.service.methodRunner?.availability?.() || {"static-read":{available:true}}}; }
  async session(sessionId) { const root=this.root(),id=String(sessionId||""),session=await this.service.get(root,id),contextReceipts=this.service.contextAdapter?await this.service.contextAdapter.receipts(root,id):session.contextReceipts||[];return {...session,contextReceipts,events:await this.service.events(root,id)}; }
  async create(input) { return this.service.create(this.root(), input || {}); }
  async executionContextReadonly(){const root=this.root();return this.service.queueAdapter.executionContextReadonly(String(this.service.projectIdForRoot(root)));}
  async controlExecution(request){const root=this.root();return this.service.queueAdapter.controlExecution(String(this.service.projectIdForRoot(root)),request);}
  async replayCompletedCommandReadonly(request,receipt){
    const unavailable=()=>Object.assign(new Error('Saved native finding decision ACK is unavailable.'),{code:'NATIVE_CHECK_COMMAND_REPLAY_UNAVAILABLE'});
    if(request?.type!=='set-finding-group-disposition'||!request.commandId||request.commandId!==receipt?.idempotencyKey||request.sessionId!==receipt.ownerId||receipt.ownerType!=='project-check'||receipt.requiresModel!==false||receipt.status!=='completed'||!receipt.projectId||!/^[a-f0-9]{64}$/u.test(receipt.commandFingerprint||''))throw unavailable();
    const session=await this.service.store.getReadonly(this.root(),request.sessionId,{projectId:receipt.projectId});
    if(!session||session.projectId!==receipt.projectId||session.sessionId!==request.sessionId||!session.commandIds?.includes(request.commandId))throw unavailable();
    return session;
  }
  async observe(operation,payload={}){
    const root=this.root(),session=await this.service.get(root,String(payload.sessionId||"")),observer=this.observation;
    if(!observer)throw Object.assign(new Error("Наблюдение проверки недоступно."),{code:"PROJECT_CHECK_OBSERVATION_UNAVAILABLE"});
    if(operation==="conversations")return observer.conversations(root,session);
    if(operation==="conversation")return observer.conversation(root,session,String(payload.threadId||""));
    if(operation==="journal-page")return observer.journalPage(root,session,payload);
    if(operation==="journal-file")return observer.journalFile(root,session,payload);
    throw new Error("Unknown observation operation");
  }
  async command(request = {}) {
    const type = String(request.type || ""), sessionId = String(request.sessionId || "");
    if (type === "launch") return this.service.launch(this.root(), sessionId, request);
    if (type === "start-project-check") return this.service.startProjectCheck(this.root(), sessionId, request);
    if (type === "send-check-advisor-message") return this.service.sendCheckAdvisorMessage(this.root(), sessionId, request);
    if (type === "update-check-preferences") return this.service.updateCheckPreferences(this.root(), sessionId, request);
    if (type === "update-check-draft") return this.service.updateCheckDraft(this.root(), sessionId, request);
    if (type === "update-check-settings") return this.service.updateCheckSettings(this.root(), sessionId, request);
    if (type === "set-pass-review-policy") return this.service.setPassReviewPolicy(this.root(), sessionId, request);
    if (type === "set-finding-group-disposition") return this.service.setFindingGroupDisposition(this.root(), sessionId, request);
    if (type === "merge-finding-groups") return this.service.mergeFindingGroups(this.root(), sessionId, request);
    if (type === "split-finding-group") return this.service.splitFindingGroup(this.root(), sessionId, request);
    if (type === "start-project-fix") return this.service.startProjectFix(this.root(), sessionId, request);
    if (type === "import-checker") return this.service.importChecker(this.root(), request);
    if (type === "copy-checker") return this.service.copyChecker(this.root(), request);
    if (type === "add-chat-proposal") return this.service.addChatProposal(this.root(), sessionId, request);
    if (type === "review-chat-proposal") return this.service.reviewChatProposal(this.root(), sessionId, request);
    if (type === "propose-finding-fix") return this.service.proposeFindingFix(this.root(), sessionId, request);
    if (type === "review-scope") return this.service.reviewScope(this.root(), sessionId, request);
    if (type === "accept-canvas-scope-delta") return this.service.acceptCanvasScopeDelta(this.root(), sessionId, request);
    if (type === "review-plan") return this.service.reviewPlan(this.root(), sessionId, request);
    if (type === "grant") return this.service.grant(this.root(), sessionId, request);
    if (type === "apply-quick-mutations") return this.service.applyQuickMutations(this.root(), sessionId, request);
    if (type === "approve-quick-scope-delta") return this.service.approveQuickScopeDelta(this.root(), sessionId, request);
    if (type === "rollback-quick-pass") return this.service.rollbackQuickPass(this.root(), sessionId, request);
    if (type === "transition-to-structured") return this.service.transitionToStructured(this.root(), sessionId, request);
    if (type === "begin-fix-analysis") return this.service.beginFixAnalysis(this.root(), sessionId, request);
    if (type === "record-decision") return this.service.recordDecision(this.root(), sessionId, request);
    if (type === "set-finding-disposition") return this.service.setFindingDisposition(this.root(), sessionId, request);
    if (type === "finish-fix-analysis") return this.service.finishFixAnalysis(this.root(), sessionId, request);
    if (type === "review-fix-plan") return this.service.reviewFixPlan(this.root(), sessionId, request);
    if (type === "retry-fix-specifications") return this.service.retryFixSpecifications(this.root(), sessionId, request);
    if (type === "return-to-fix-analysis") return this.service.returnToFixAnalysis(this.root(), sessionId, request);
    if (type === "prepare-campaign") return this.service.prepareCampaignPreflight(this.root(), sessionId, request);
    if (type === "start-campaign") return this.service.startCampaign(this.root(), sessionId, request);
    if (type === "run-campaign-step") return this.service.runCampaignStep(this.root(), sessionId, request);
    if (type === "final-recheck") return this.service.finalRecheck(this.root(), sessionId, request);
    if (type === "restore-baseline") return this.service.restoreBaseline(this.root(), sessionId, request);
    if (type === "cancel-session") return this.service.cancelSession(this.root(), sessionId, request);
    if (type === "pin-report") return this.service.pinReport(this.root(), sessionId, request);
    if (type === "export-report") return this.service.exportReport(this.root(), sessionId);
    if (type === "run-retention") return this.service.runRetention(this.root(), sessionId, request);
    if (type === "delete-evidence-now") return this.service.runRetention(this.root(), sessionId, {...request,forceRaw:true});
    if (type === "pause") return this.service.pause(this.root(), sessionId, request);
    if (type === "resume") return this.service.resume(this.root(), sessionId, request);
    if (type === "resolve-recovery") return this.service.resolveRecovery(this.root(), sessionId, request);
    if (type === "stop") return this.service.stop(this.root(), sessionId, request);
    throw Object.assign(new Error("Unknown project checks command."), {code:"UNKNOWN_PROJECT_CHECK_COMMAND"});
  }
}

module.exports = {ProjectChecksControlPlane};
