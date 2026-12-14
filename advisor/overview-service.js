"use strict";

class GlobalOverviewService {
  constructor({projectCatalog, taskProvider = null, operationProvider = null, clock = Date.now} = {}) {
    this.projectCatalog=projectCatalog;this.taskProvider=taskProvider;this.operationProvider=operationProvider;this.clock=clock;this.generation=0;
  }
  async snapshot({excludedProjectIds=[],includedProjectIds=null}={}){
    const excluded=new Set(excludedProjectIds.map(String)),included=includedProjectIds===null?null:new Set(includedProjectIds.map(String)),catalog=(await this.projectCatalog.list()).filter(entry=>!included||included.has(String(entry.projectId))),projects=[],errors=[];
    await Promise.all(catalog.map(async entry=>{
      const readAt=new Date(this.clock()).toISOString(),included=!excluded.has(String(entry.projectId));
      const item={projectId:String(entry.projectId),name:String(entry.displayName||entry.name||entry.projectId),included,readAt,freshness:"fresh",revision:entry.revision||null,tasks:[],operations:[],errors:[]};
      if(included){
        try{item.tasks=this.taskProvider?await this.taskProvider(entry):[];}catch(error){item.errors.push({source:"tasks",reason:String(error?.code||error?.message||error)});}
        try{item.operations=this.operationProvider?await this.operationProvider(entry):[];}catch(error){item.errors.push({source:"operations",reason:String(error?.code||error?.message||error)});}
      }
      if(item.errors.length){item.freshness="partial";errors.push(...item.errors.map(error=>({...error,projectId:item.projectId})));}
      projects.push(item);
    }));
    projects.sort((a,b)=>a.name.localeCompare(b.name,"ru"));
    return {schemaVersion:1,generation:++this.generation,generatedAt:new Date(this.clock()).toISOString(),completeness:errors.length?"partial":"complete",projects,errors};
  }
}

module.exports={GlobalOverviewService};
