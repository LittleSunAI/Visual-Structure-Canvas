"use strict";
const {invariant}=require('../multi-project/errors'),{ContentPreparedArtifactRegistry}=require('./prepared-artifact-registry'),{inspectPreparedFileInput}=require('./prepared-file-input'),{preparedFileCandidate}=require('./prepared-file-checks');
// Host metadata publication only. Registration/capability stays closed until the
// native editor, reviewer, import context and controls support the same type.
class ContentPreparedFileRegistry extends ContentPreparedArtifactRegistry{
 validateArgs(args){invariant(args&&typeof args.assignmentId==='string'&&Object.keys(args).every(k=>['jobId','assignmentId','description','replaceHash'].includes(k))&&(args.description===undefined||typeof args.description==='string'&&args.description.length<=2048),'CONTENT_PREPARED_FILE_INVALID','Use the exact assigned owned file and an optional bounded connection purpose.');}
 async candidate({saved,job,args,owner}){
  await inspectPreparedFileInput({input:saved.input,jobId:job.id,assignmentId:args.assignmentId,store:this.store,permit:this.permit,signal:this.signal,validate:owner});
  const candidate=preparedFileCandidate(saved.input,{jobId:job.id,assignmentId:args.assignmentId,description:args.description??''});
  return {...candidate,checks:{...candidate.checks,binaryHashesVerified:true}};
 }
}
module.exports={ContentPreparedFileRegistry};
