"use strict";
const {invariant}=require('../multi-project/errors'),{ContentPreparedArtifactRegistry}=require('./prepared-artifact-registry'),{inspectPreparedLinkInput}=require('./prepared-link-input'),{preparedLinkCandidate}=require('./prepared-link-checks');
// Addressed native editor host tool. Capture capability stays closed until
// role delivery and full native lifecycle prove this data type.
class ContentPreparedLinkRegistry extends ContentPreparedArtifactRegistry{
 validateArgs(args){invariant(args&&typeof args.assignmentId==='string'&&Object.keys(args).every(k=>['jobId','assignmentId','description','replaceHash'].includes(k))&&(args.description===undefined||typeof args.description==='string'&&args.description.length<=2048),'CONTENT_PREPARED_LINK_INVALID','Choose only the exact assigned resource and an optional bounded description.');}
 async candidate({saved,job,args,owner}){await inspectPreparedLinkInput({input:saved.input,jobId:job.id,assignmentId:args.assignmentId,store:this.store,permit:this.permit,signal:this.signal,validate:owner});return preparedLinkCandidate(saved.input,{jobId:job.id,assignmentId:args.assignmentId,description:args.description??''});}
}
module.exports={ContentPreparedLinkRegistry};
