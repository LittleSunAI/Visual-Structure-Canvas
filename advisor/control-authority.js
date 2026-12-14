'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const fail=()=>Object.assign(Error('Нет действующего разрешения самостоятельно управлять этим выполнением. Отвечать за пользователя или менять инструмент — отдельные разрешения.'),{code:'ADVISOR_CONTROL_NOT_APPROVED'});
const liveStates=new Set(['accepted','dispatching','uncertain']);
function matchesTarget(draft,target){
 if(draft.projectId!==target.projectId||draft.toolId!==target.ownerType)return false;
 return [draft.receipt,draft.stageReceipt].some(r=>{
  if(!r)return false;
  if(draft.toolId==='project-workflow')return r.launched===true&&target.nativeKind==='workflow-task'&&r.taskId===target.ownerId&&r.projectId===target.nativeProjectId&&Boolean(r.runId)&&r.runId===target.runId;
  return r.accepted===true&&r.projectId===draft.projectId&&r.ownerType===target.ownerType&&r.nativeKind===target.nativeKind&&r.ownerId===target.ownerId;
 });
}
// Resolve policy on the existing assignments and permissions; no command queue
// or duplicate registry. A project command cannot borrow a task-local grant.
function decision(runtime,target,frame,action){
 const documents=runtime.documents,entries=documents.store('assignments').value?.entries||[],permissions=documents.store('permissions').value||{entries:[]},generation=runtime.accountGeneration();
 const projects=target.nativeKind==='execution-scope'&&target.scope==='global'?frame.projects:frame.projects.filter(p=>p.projectId===target.projectId);
 if(!projects.length)throw fail();
 const decisions=[];
 for(const project of projects){
  const drafts=entries.filter(e=>e.kind==='assistant-preparation'&&e.projectId===project.projectId&&e.accountGeneration===generation&&liveStates.has(e.state));
  const scoped=target.nativeKind==='execution-scope';
  // A project-wide pause suppresses dispatch; it cannot continue an owner's
  // work or answer its questions. Its explicit project grant must not borrow
  // task-local authority, but an unrelated task's ask-to-continue is no veto.
  // Resume and all other actions still check every narrower restriction.
  const related=scoped?(action==='pause'?[]:drafts):drafts.filter(e=>matchesTarget(e,target));
  const addresses=[...(scoped||!related.length?[{projectId:project.projectId,workItemId:null}]:[]),...related.map(e=>({projectId:project.projectId,workItemId:e.workItemId||e.id}))];
  for(const address of addresses){
   const policy=runtime.operatingPolicy.resolveEntries(permissions,address),source=policy.sources.inTool,entry=policy.entries.find(e=>e.id===source?.id&&e.policyRevision===source.revision);
   if(policy.effective.inTool!=='automatic'||!entry||entry.source?.kind!=='human'||!entry.projectBindings?.some(b=>b.projectId===project.projectId&&b.canonicalRoot===project.canonicalRoot))throw fail();
   decisions.push({address,policyId:entry.id,policyRevision:entry.policyRevision});
  }
 }
 return decisions;
}
async function authorizeControl(runtime,target,actor,bridge,frame,action){
 const frameGuard=bridge.commitGuard(frame,actor);
 try{const human=await bridge.requireHuman(actor);await bridge.confirmProjectAction?.(actor,{action:"Управление выполнением: "+action,projectId:target.projectId,targetId:target.ownerId,details:JSON.stringify(target)},{human,frame});return {identity:human.id,kind:'human',assertCurrent:frameGuard};}catch(error){if(error.code!=='ADVISOR_HUMAN_SOURCE_REQUIRED')throw error;}
 // Load authoritative values before capturing the synchronous effect guard.
 await runtime.documents.get('permissions');await runtime.documents.get('assignments');
 const basis=decision(runtime,target,frame,action),assertCurrent=()=>{frameGuard();if(!same(decision(runtime,target,frame,action),basis))throw fail();};
 assertCurrent();return {kind:'policy',identity:'policy:'+JSON.stringify([actor.inputId||null,basis]),assertCurrent};
}
module.exports={authorizeControl,matchesTarget};
