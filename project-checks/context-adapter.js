"use strict";

const path = require("node:path");
const {ContextPackageBuilder} = require("../context-delivery/context-package-builder");
const {ContextReceiptStore} = require("../context-delivery/context-receipt-store");
const {resolveProjectCheckPrompt} = require("./prompt-catalog");
const {roleIntroduction,sessionInstructions}=require("./instruction-parts");

function attachmentName(prefix, relativePath) {
  const safe = String(relativePath || "material").replace(/[^A-Za-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "");
  return `${prefix}-${safe || "material"}`.slice(0, 180);
}

function modelProfileForRole(session, deliveryRole) {
  const role = String(deliveryRole || "");
  const profileKey = ["check-advisor-preparation", "check-advisor-findings-review"].includes(role) ? "advisor"
    : ["checker", "quick-check", "visual-check"].includes(role) ? "checkers"
    : ["finding-grouping", "fix-analysis", "fix-planning", "scope-analysis", "semantic-analysis"].includes(role) ? "analysis"
    : role === "fix-execution" ? "executor"
    : role === "fix-specification-author" ? "specAuthor"
    : role === "fix-specification-analyze" ? "specAnalyzer"
    : role === "fix-specification-edit" ? "specEditor" : "control";
  const configured = session?.setup?.roleProfiles?.[profileKey] || {};
  return {profileKey, ...(configured.modelId ? {modelId:configured.modelId} : {}), ...(configured.reasoningEffort ? {reasoningEffort:configured.reasoningEffort} : {}), ...(configured.promptId ? {promptId:configured.promptId} : {})};
}

class ProjectCheckContextAdapter {
  constructor({store, builder = new ContextPackageBuilder(), receiptStore = null} = {}) {
    if (!store) throw new Error("ProjectCheckContextAdapter requires a ProjectCheckStore.");
    this.store = store;
    this.builder = builder;
    this.receiptStore = receiptStore || new ContextReceiptStore({rootProvider:(projectRoot, sessionId) => path.join(store.paths(projectRoot, sessionId).session, "context-delivery")});
  }

  async prepare({projectRoot, session, request}) {
    const root = request.contextRoot || projectRoot, role = request.deliveryRole || "checker", materials = [];
    const part=sessionInstructions(session);
    materials.push({id:"check-brief",label:"CHECK_BRIEF.md",content:session.checkBrief?.markdown || session.instruction,required:true});
    const deliverySetup=structuredClone(session.checkSetup || {mode:session.mode,scopeStrategy:session.scopeStrategy || "whole",setup:session.setup});
    // Role additions are delivered in the selected role's introduction. Other
    // roles' wishes are not general instructions for this assignment.
    for(const profiles of [deliverySetup.roleProfiles,deliverySetup.setup?.roleProfiles])for(const profile of Object.values(profiles||{}))if(profile&&typeof profile==="object")delete profile.instruction;
    materials.push({id:"check-setup",label:"CHECK_SETUP.json",content:JSON.stringify(deliverySetup,null,2),required:false});
    if (session.reviewedScope) materials.push({id:"reviewed-scope",label:"REVIEWED_SCOPE.json",content:JSON.stringify(session.reviewedScope,null,2),required:false});
    if (session.findingReview&&["check-advisor-findings-review","fix-analysis","fix-planning"].includes(role)) materials.push({id:"finding-review",label:"FINDING_REVIEW.json",content:JSON.stringify(session.findingReview,null,2),required:false});
    if (session.fixAnalysis&&role==="fix-planning") materials.push({id:"fix-analysis",label:"FIX_ANALYSIS.json",content:JSON.stringify(session.fixAnalysis,null,2),required:false});
    if (session.fixPlan&&role.startsWith("fix-specification-")) materials.push({id:"fix-plan",label:"FIX_PLAN.json",content:JSON.stringify(session.fixPlan,null,2),required:false});
    for (const material of request.deliveryMaterials || []) materials.push(material);
    for(const [index,attachment] of (request.receiptAttachments||[]).entries()){
      const sourcePath=path.resolve(String(attachment.sourcePath||""));
      materials.push({id:`immutable-attachment:${index}`,label:`${part("immutableAttachment")} ${attachment.name||path.basename(sourcePath)}`,root:path.dirname(sourcePath),relativePath:path.basename(sourcePath),required:false,inline:false,attachOnly:true,name:attachment.name||path.basename(sourcePath)});
    }
    const available = new Set(request.allowedPaths || session.reviewedScope?.paths || []);
    for (const relativePath of available) materials.push({id:`source:${relativePath}`,label:`${part("projectFile")} ${relativePath}`,root,relativePath,required:false,inline:false,name:attachmentName("source",relativePath)});
    for (const entry of session.attachmentScope?.entries || []) {
      if(entry.status==="unavailable")materials.push({id:`attachment-limit:${entry.relativePath}`,label:part("unavailableMaterial"),content:`${entry.relativePath}: ${entry.reason||"unavailable"}. ${part("availableOnly")}`,required:false});
      else materials.push({id:`attachment:${entry.relativePath}`,label:`${part("attachedMaterial")} ${entry.relativePath}`,root:projectRoot,relativePath:entry.relativePath,required:false,inline:false,name:attachmentName("material",entry.relativePath||entry.name)});
    }
    const assignmentId = request.assignmentId || `${role}-${session.generation || 0}-${session.revision}`;
    const profile=modelProfileForRole(session,role),selectedPrompt = resolveProjectCheckPrompt(role,profile.promptId,session.setup?.roleProfiles?.[profile.profileKey]?.instruction,part);
    const built = await this.builder.build({root, assignmentId, role, mode:session.scopeStrategy || "whole", materials,
      captureMaterials:true,includeWarnings:true,introduction:[roleIntroduction(role,part),selectedPrompt.text].filter(Boolean).join("\n\n"),
      contextText:session.instructionSet?part:null
    });
    const prepared = await this.receiptStore.prepare({projectRoot, sessionId:session.sessionId, package:built});
    return {...prepared,readOnlyContextRoot:path.join(this.receiptStore.rootProvider(projectRoot,session.sessionId),"prepared"),
      promptId:selectedPrompt.promptId,promptVersion:selectedPrompt.promptVersion,
      existingContextText:part("existingContext").replace("{{hash}}",()=>prepared.contextHash)
    };
  }

  invocation(prepared, {existingThread = false} = {}) {
    const bootstrapIncluded = !existingThread;
    return {
      bootstrapIncluded,
      developerInstructions:bootstrapIncluded ? prepared.bootstrapText : prepared.existingContextText??`Контекст задания уже доставлен. Context hash: ${prepared.contextHash}. Не расширяй назначение.`,
      replacementDeveloperInstructions:prepared.bootstrapText,
      attachments:prepared.attachments,
      replacementAttachments:prepared.attachments,
      readablePaths:prepared.readablePaths
    };
  }

  invocationAttachments(request, delivery) {
    const key=item=>item?.sourcePath?path.resolve(item.sourcePath):String(item?.name||"");
    const reviewed=new Set([...(request.receiptAttachments||[]).map(key),...(delivery.attachments||[]).map(item=>key({sourcePath:item.originalSourcePath||item.sourcePath}))]);
    return [...(request.attachments||[]).filter(item=>!reviewed.has(key(item))),...(delivery.attachments||[])]
      .filter((item,index,items)=>items.findIndex(candidate=>key(candidate)===key(item))===index);
  }

  commit({projectRoot, sessionId, prepared, response, promptId = null, promptVersion = null, bootstrapIncluded = true}) {
    if (!response?.threadId || !response?.turnId) throw Object.assign(new Error("A real model turn is required for a context receipt."), {code:"CONTEXT_RECEIPT_TURN_REQUIRED"});
    return this.receiptStore.commit({projectRoot, sessionId, prepared, threadId:response.threadId, turnId:response.turnId, modelId:response.modelId || null, reasoningEffort:response.reasoningEffort || null, promptId:promptId || prepared.promptId || null, promptVersion:promptVersion || prepared.promptVersion || null, bootstrapIncluded, instructionDelivery:response.instructionDelivery || null});
  }


  receipts(projectRoot, sessionId) { return this.receiptStore.list({projectRoot, sessionId}); }
}

module.exports = {ProjectCheckContextAdapter, roleIntroduction, attachmentName, modelProfileForRole};
