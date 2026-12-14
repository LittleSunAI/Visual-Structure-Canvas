'use strict';
// Only unsent renderer text/reply/selection. Native owners keep attachments,
// history, queues and execution; switching a view never transfers a draft.
((global)=>{
 function keyFor({projectRoot,ideaActive=false,target=null,nativeIdeaScope=null}={}){
  if(projectRoot!=null&&typeof projectRoot!=='string')return null;
  const project=(projectRoot||'<projectless>').replace(/\\/g,'/').replace(/\/+$/u,'').toLowerCase();
  if(ideaActive){
   if(target?.ready!==true||!target.workspaceId||!target.stage)return null;
   return JSON.stringify([project,'idea-architect',target.workspaceId,target.stage,target.technicalWorkspaceId||null]);
  }
  // Close/restore is asynchronous: don't label a still-native Idea scope as
  // ordinary merely because its tab has already changed.
  if(nativeIdeaScope)return null;
  return JSON.stringify([project,'ordinary']);
 }
 function create({capture,restore}){
  const saved=new Map();let current=null,initialized=false;
  const copy=value=>value==null?null:JSON.parse(JSON.stringify(value));
  function save(){if(current)saved.set(current,copy(capture()));}
  function bind(key,{adoptInitial=false}={}){
   if(initialized&&key===current)return false;
   if(!initialized&&key&&adoptInitial)saved.set(key,copy(capture()));
   else save();
   initialized=true;current=key||null;restore(copy(current?saved.get(current)||null:null));return true;
  }
  return {bind,save,current:()=>current};
 }
 const api={keyFor,create};if(typeof module!=='undefined'&&module.exports)module.exports=api;else global.CodexComposerDrafts=api;
})(typeof window!=='undefined'?window:globalThis);
