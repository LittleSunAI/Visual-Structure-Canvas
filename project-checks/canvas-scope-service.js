"use strict";

const {canonicalHash} = require("./domain");

function contentWithoutAttachments(content) {
  const safe = structuredClone(content || {});
  delete safe.attachments;
  return safe;
}

class CanvasScopeService {
  constructor({repositoryProvider}) { this.repositoryProvider = repositoryProvider; }

  async snapshot(projectRoot, scope) {
    if (scope.kind !== "selection") return null;
    const repository = this.repositoryProvider(projectRoot), index = await repository.loadIndex();
    const selectedGroups = new Set(scope.groupIds || []), queue = [...selectedGroups];
    while (queue.length) {
      const parent = queue.shift();
      if (!index.groups[parent]) throw Object.assign(new Error("Selected Canvas group no longer exists."), {code:"CANVAS_SCOPE_CHANGED"});
      for (const [id, summary] of Object.entries(index.groups)) {
        if ((summary.parentGroupIds || []).includes(parent) && !selectedGroups.has(id)) { selectedGroups.add(id); queue.push(id); }
      }
    }
    const capsuleIds = new Set(scope.capsuleIds || []), provenance = {};
    const groupPaths = {};
    const pathsTo = (target, trail = []) => {
      if (trail.includes(target)) return [];
      const summary = index.groups[target]; if (!summary) return [];
      const parents = (summary.parentGroupIds || []).filter(id => selectedGroups.has(id));
      if (!parents.length) return [[target]];
      return parents.flatMap(parent => pathsTo(parent, [...trail, target]).map(path => [...path, target]));
    };
    for (const [id, summary] of Object.entries(index.capsules)) {
      const origins = (summary.groupIds || []).filter(groupId => selectedGroups.has(groupId));
      if (origins.length) {
        capsuleIds.add(id); provenance[id] = origins;
        groupPaths[id] = origins.flatMap(origin => pathsTo(origin));
      }
    }
    const capsules = [];
    for (const id of capsuleIds) {
      const value = await repository.readCapsule(id);
      const content=contentWithoutAttachments(value.body.content);
      if(value.body.content?.documentSet){
        content.ownedDocuments=[];
        for(const documentId of ["technical",...(value.body.content.documentSet.additional||[])]){
          try{
            const document=await repository.readCapsuleDocument(id,documentId);
            content.ownedDocuments.push({documentId,name:document.name,content:document.content,sha256:document.sha256});
          }catch(error){
            (content.documentLimitations??=[]).push({documentId,code:String(error?.code||"document_unavailable")});
          }
        }
      }
      capsules.push({id, objectVersion:value.summary.objectVersion, title:value.summary.title, type:value.summary.type, category:value.summary.category, content, sourceGroupIds:provenance[id] || [], sourceGroupPaths:groupPaths[id] || []});
    }
    const groups = [];
    for (const id of selectedGroups) {
      const value = await repository.readGroup(id);
      groups.push({id, objectVersion:value.summary.objectVersion, title:value.summary.title, parentGroupIds:value.summary.parentGroupIds || [], content:value.body.content});
    }
    const value = {canvasRevision:index.project.revision, capsuleIds:[...capsuleIds].sort(), groupIds:[...selectedGroups].sort(), capsules, groups};
    return {...value, hash:canonicalHash({capsuleIds:value.capsuleIds,groupIds:value.groupIds,capsules,groups})};
  }
}

module.exports = {CanvasScopeService, contentWithoutAttachments};
