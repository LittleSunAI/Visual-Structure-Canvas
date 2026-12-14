'use strict';
const {invariant}=require('../multi-project/errors');
const {serialize,fingerprint}=require('./contracts');
const {createContentScopedReader}=require('./scoped-reader');
const {readStagedApplicationArtifact}=require('./application-artifact-staging');

// Existing bounded map_snapshot tools, with a distinct immutable Content URI
// namespace. A Windows deny-root shell is never needed to read the manifest.
// Ordinary relative paths still address the read-only actual native source.
function createApplicationReviewReader({adapter,ref,prepared,snapshots,permit,root,validate,validateCall,signal=null}){
 const source=createContentScopedReader({root,validate,validateCall,signal}),prefix='canvas-content://',refs=new Map([
  [`${prefix}review-input.json`,{kind:'review'}],[`${prefix}transfer.json`,{kind:'transfer'}],
  ...prepared.transfer.value.pages.map(page=>[`${prefix}manifest-${page.offset}.json`,{kind:'manifest',offset:page.offset,limit:page.limit,link:page.ref}]),
  ...prepared.transfer.value.materials.map(item=>[`${prefix}material-${item.jobId}.json`,{kind:item.kind,jobId:item.jobId,link:item.ref}])
 ]),names=[...refs.keys()],pending=new Set();
 const check=async()=>{await validate();invariant(!signal?.aborted,'OPERATION_STOPPED','Application reviewer read stopped.');};
 const handle=async(name,args={})=>{
  await check();const offset=args.offset??0;invariant(Number.isSafeInteger(offset)&&offset>=0,'INVALID_SNAPSHOT_REQUEST','Reviewer reads use a bounded positive offset.');
  if(name==='map_snapshot_list'){
   const virtual=names.slice(offset,offset+200),live=await source.handleTool(name,{offset:Math.max(0,offset-names.length)});await check();const total=names.length+live.total,files=[...virtual,...live.files].slice(0,200);return {files,total,nextOffset:offset+200<total?offset+200:null};
  }
  if(name!=='map_snapshot_read'||!String(args.path||'').startsWith(prefix))return source.handleTool(name,args);
  const selected=refs.get(args.path);invariant(selected,'CONTENT_APPLICATION_REVIEW_CHANGED','Only exact selected immutable Content references are readable.');
  const current=await snapshots.readPinned(ref,{permit,signal,link:prepared.link});invariant(fingerprint(current)===fingerprint(prepared),'CONTENT_APPLICATION_REVIEW_CHANGED','Reviewer delivery changed while reading the selected immutable input.');
  let value;if(selected.kind==='review')value=current.value;else if(selected.kind==='transfer')value=current.transfer.value;else value=(await readStagedApplicationArtifact({adapter,ref,permit,signal,...selected})).value;
  const text=serialize(value);await check();return {path:args.path,offset,totalCharacters:text.length,text:text.slice(offset,offset+24000),nextOffset:offset+24000<text.length?offset+24000:null};
 };
 return {root:source.root,tools:source.tools,...(validateCall?{validateCall}:{}),get sourceReadCount(){return source.sourceReadCount;},get activeReadCount(){return pending.size+source.activeReadCount;},async waitForIdle(){while(pending.size)await Promise.allSettled([...pending]);await source.waitForIdle();},handleTool(name,args){const call=handle(name,args).finally(()=>pending.delete(call));pending.add(call);return call;}};
}
module.exports={createApplicationReviewReader};
