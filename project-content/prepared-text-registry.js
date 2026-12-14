"use strict";
const {invariant}=require('../multi-project/errors'),{hash}=require('./contracts'),{checkPreparedText}=require('./text-material-checks'),{ContentPreparedArtifactRegistry}=require('./prepared-artifact-registry');
class ContentPreparedTextRegistry extends ContentPreparedArtifactRegistry{
 validateArgs(args){invariant(args&&typeof args.content==='string'&&Object.keys(args).every(key=>['jobId','content','replaceHash'].includes(key)),'CONTENT_PREPARED_TEXT_INVALID','Only the assigned job, text and previous artifact hash are accepted.');}
 candidate({job,args}){return {schemaVersion:'ContentPreparedText.v1',contentHash:hash(Buffer.from(args.content)),content:args.content,checks:checkPreparedText(job,args.content)};}
}
module.exports={ContentPreparedTextRegistry};
