"use strict";
const fs=require("node:fs/promises");
const {AtomicJsonStore}=require("../multi-project/atomic-json-store");
const {physicalPath}=require("../multi-project/model-source-permissions");
const {invariant}=require("../multi-project/errors");
const {fingerprint,hash,serialize}=require("./contracts");

// A projection of the already frozen task/wishes/user message. No live source,
// catalog scan or claim that a whole attached document has been read.
class ContentDiscussionCache {
  constructor({adapter}) {this.adapter=adapter;this.store=adapter.service.store;}
  async ensure(ref,permit) {
    const {input,binding,operation}=await this.adapter.read(ref);
    const role=require("./discussion-role").discussionRole(input.request.payload);
    invariant(operation.type==="discuss" && input.roleAssignments?.[role],"CONTENT_DISCUSSION_INPUT_REQUIRED","Discussion needs its captured addressed role assignment.");
    const claims=binding.claims.filter(claim=>claim.namespace==="project-content-artifacts" && claim.mode==="write");
    invariant(claims.length===1 && physicalPath(claims[0].resourceRoot)===binding.artifactRoot,"CONTENT_BINDING_MISSING","Discussion cache needs its captured artifact writer.");
    permit.validate(claims,{requiresModel:false});
    const fileId=`discussion-${operation.inputHash.slice(7)}`,file=await this.store.operationArtifactPath(ref.projectId,operation.id,fileId);
    const value={schemaVersion:"ContentDiscussionContext.v1",...(role!=="advisor"?{discussionRole:role}:{}),inputHash:operation.inputHash,task:{id:input.taskSnapshot.id,title:input.taskSnapshot.title,requirements:input.taskSnapshot.requirements,selectedMaterialIds:input.taskSnapshot.selectedMaterialIds,groups:input.taskSnapshot.groups},instructions:input.instructions,
      message:input.request.payload.text || "",attachments:input.request.payload.attachments || [],coverage:{liveSourceRead:false,wholeAttachedDocumentsRead:false,catalogIncluded:false}};
    const json=new AtomicJsonStore({filePath:file}),previous=await json.read(null);
    invariant(!previous || fingerprint(previous)===fingerprint(value),"CONTENT_CACHE_CHANGED","A frozen discussion context cannot be overwritten by current defaults or source content.");
    if(!previous) {
      permit.validate(claims,{requiresModel:false});await this.store.operationArtifactPath(ref.projectId,operation.id,fileId);await json.write(value);
    }
    await this.store.operationArtifactPath(ref.projectId,operation.id,fileId);
    const bytes=await fs.readFile(file);invariant(fingerprint(JSON.parse(bytes.toString("utf8")))===fingerprint(value),"CONTENT_CACHE_CHANGED","Discussion context publication is incomplete or changed.");
    const text=serialize(value);
    invariant(Buffer.byteLength(text)<=128*1024,"CONTENT_CONTEXT_DELIVERY_TOO_LARGE","Large source-free context needs addressed delivery rather than an unbounded model message.");
    return {root:binding.artifactRoot,file,relativePath:`cache/${fileId}.json`,hash:hash(bytes),inputHash:operation.inputHash,coverage:value.coverage,text};
  }
}
module.exports={ContentDiscussionCache};
