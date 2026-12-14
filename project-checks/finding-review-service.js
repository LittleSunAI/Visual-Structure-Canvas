"use strict";

const crypto = require("node:crypto");
const {normalizeProtectedPath}=require("./protected-paths");
const {canonicalHash} = require("./domain");

const DISPOSITIONS = new Set(["fix", "false-positive", "deferred", "excluded", "accepted-risk", "needs-decision"]);

function findingStateFor(disposition) { return disposition === "fix" || disposition === "needs-decision" ? "active" : disposition; }

class FindingReviewService {
  create(session, grouped, {policy = null, at = new Date().toISOString()} = {}) {
    const groups = (grouped?.groups || []).map(group => ({
      groupId:group.groupId,
      key:group.key,
      findingIds:[...(group.findingIds || [])],
      disposition:"fix",
      reason:"",
      protectedPaths:[],
      priority:"normal"
    }));
    const value = {schemaVersion:"FindingReviewDraft.v1", reviewId:`review-${crypto.randomUUID()}`, revision:1, state:"draft", policy:policy || session.reviewPolicyDefault || "automatic", pass:Number(session.auditPass?.pass || 1), groups, createdAt:at, updatedAt:at};
    return {...value, hash:canonicalHash(value)};
  }

  setDisposition(current, {groupId, disposition, reason = "", protectedPaths = null, priority = null}, {at = new Date().toISOString()} = {}) {
    if (!current || current.state !== "draft") throw Object.assign(new Error("Finding review is not editable."), {code:"FINDING_REVIEW_NOT_EDITABLE"});
    if (!DISPOSITIONS.has(disposition)) throw Object.assign(new Error("Unknown finding review disposition."), {code:"INVALID_FINDING_REVIEW_DISPOSITION"});
    const explanation = String(reason || "").trim();
    let found = false;
    const groups = current.groups.map(group => {
      if (group.groupId !== String(groupId)) return group;
      found = true;
      return {...group, disposition, reason:explanation, ...(Array.isArray(protectedPaths) ? {protectedPaths:[...new Set(protectedPaths.map(normalizeProtectedPath))]} : {}), ...(priority ? {priority:String(priority)} : {})};
    });
    if (!found) throw Object.assign(new Error("Finding review group does not exist."), {code:"FINDING_REVIEW_GROUP_NOT_FOUND"});
    const value = {...current, revision:current.revision + 1, groups, updatedAt:at};
    return {...value, hash:canonicalHash({...value, hash:undefined})};
  }

  merge(current,{groupIds,reason=""},{at=new Date().toISOString()}={}){
    if(!current||current.state!=="draft")throw Object.assign(new Error("Finding review is not editable."),{code:"FINDING_REVIEW_NOT_EDITABLE"});
    const ids=[...new Set((groupIds||[]).map(String))];if(ids.length<2)throw Object.assign(new Error("At least two finding groups are required for merge."),{code:"INVALID_FINDING_REVIEW_MERGE"});
    const selected=current.groups.filter(group=>ids.includes(group.groupId));if(selected.length!==ids.length)throw Object.assign(new Error("Finding review group does not exist."),{code:"FINDING_REVIEW_GROUP_NOT_FOUND"});
    const target=current.groups.find(group=>group.groupId===ids[0]),dispositions=new Set(selected.map(item=>item.disposition)),merged={...target,key:`merged:${selected.map(item=>item.key||item.groupId).join("+")}`,findingIds:[...new Set(selected.flatMap(item=>item.findingIds||[]))],disposition:dispositions.size===1?target.disposition:"needs-decision",reason:String(reason||"").trim(),protectedPaths:[...new Set(selected.flatMap(item=>item.protectedPaths||[]))]};
    const groups=current.groups.filter(group=>!ids.includes(group.groupId)||group.groupId===target.groupId).map(group=>group.groupId===target.groupId?merged:group),value={...current,revision:current.revision+1,groups,updatedAt:at};return {...value,hash:canonicalHash({...value,hash:undefined})};
  }

  split(current,{groupId,partitions},{at=new Date().toISOString()}={}){
    if(!current||current.state!=="draft")throw Object.assign(new Error("Finding review is not editable."),{code:"FINDING_REVIEW_NOT_EDITABLE"});
    const source=current.groups.find(group=>group.groupId===String(groupId));if(!source)throw Object.assign(new Error("Finding review group does not exist."),{code:"FINDING_REVIEW_GROUP_NOT_FOUND"});
    const parts=Array.isArray(partitions)?partitions.map(part=>[...new Set((part||[]).map(String))]).filter(part=>part.length):[];if(parts.length<2)throw Object.assign(new Error("At least two non-empty partitions are required."),{code:"INVALID_FINDING_REVIEW_SPLIT"});
    const expected=[...(source.findingIds||[])].sort(),actual=parts.flat().sort();if(actual.length!==new Set(actual).size||JSON.stringify(actual)!==JSON.stringify(expected))throw Object.assign(new Error("Split partitions must contain every source finding exactly once."),{code:"INVALID_FINDING_REVIEW_SPLIT"});
    const replacements=parts.map((findingIds,index)=>({...source,groupId:index===0?source.groupId:`group-${crypto.randomUUID()}`,key:`${source.key||source.groupId}:part-${index+1}`,findingIds,disposition:"needs-decision",reason:""})),groups=current.groups.flatMap(group=>group.groupId===source.groupId?replacements:[group]),value={...current,revision:current.revision+1,groups,updatedAt:at};return {...value,hash:canonicalHash({...value,hash:undefined})};
  }

  freeze(current, session, {at = new Date().toISOString()} = {}) {
    if (!current || current.state !== "draft") throw Object.assign(new Error("Finding review cannot be frozen."), {code:"FINDING_REVIEW_NOT_EDITABLE"});
    const unresolved = current.groups.filter(group => group.disposition === "needs-decision");
    if (unresolved.length) throw Object.assign(new Error("Some finding groups still require a decision."), {code:"FINDING_REVIEW_DECISION_REQUIRED", groupIds:unresolved.map(item => item.groupId)});
    const snapshot = {...current, schemaVersion:"FindingReviewSnapshot.v1", state:"frozen", frozenAt:at, scopeHash:session.reviewedScope?.hash || session.scope.hash, generation:session.generation};
    snapshot.hash = canonicalHash({...snapshot, hash:undefined});
    return snapshot;
  }

  applyToFindings(findings, review, {author = "user", at = new Date().toISOString()} = {}) {
    const byFinding = new Map(review.groups.flatMap(group => group.findingIds.map(findingId => [findingId, group])));
    return (findings || []).map(finding => {
      const group = byFinding.get(finding.findingId);
      if (!group) return finding;
      const state = findingStateFor(group.disposition), decision = {decision:group.disposition, reason:group.reason || "", author, at, reviewId:review.reviewId, groupId:group.groupId};
      return {...finding, state, disposition:decision, dispositionHistory:[...(finding.dispositionHistory || []), decision]};
    });
  }
}

module.exports = {FindingReviewService, DISPOSITIONS, findingStateFor};
