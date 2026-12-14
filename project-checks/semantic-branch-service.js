"use strict";

const crypto=require("node:crypto");

const SEMANTIC_BRANCH_OUTPUT_SCHEMA={
  type:"object",additionalProperties:false,
  properties:{
    summary:{type:"string"},
    branches:{type:"array",items:{type:"object",additionalProperties:false,properties:{
      title:{type:"string"},instruction:{type:"string"},paths:{type:"array",items:{type:"string"}}
    },required:["title","instruction","paths"]}}
  },
  required:["summary","branches"]
};

const normalizePath=value=>String(value||"").replace(/\\/gu,"/").replace(/^\.\//u,"");

class SemanticBranchService{
  constructor({adapter=null,maxBranches=100}={}){this.adapter=adapter;this.maxBranches=maxBranches;}
  setAdapter(adapter){this.adapter=adapter;}
  async analyze({session,projectRoot,inventory,implementationMap=null}){
    if(!this.adapter?.analyze)throw Object.assign(new Error("Semantic branch analyzer is unavailable."),{code:"PROJECT_CHECK_SEMANTIC_ANALYZER_UNAVAILABLE"});
    const availablePaths=(inventory.entries||[]).filter(item=>item.kind==="file"&&item.coverage==="included").map(item=>item.path),available=new Set(availablePaths);
    const basePaths=session.scope.kind==="selection"?[...new Set(implementationMap?.proposedPaths||[])].filter(value=>available.has(value)):availablePaths;
    const permitted=new Set(basePaths),response=await this.adapter.analyze({sessionId:session.sessionId,title:session.title,instruction:session.instruction,projectRoot,availablePaths:basePaths,canvasSnapshot:session.scope.kind==="selection"?session.scope.canvasSnapshot:null,implementationMap,outputSchema:SEMANTIC_BRANCH_OUTPUT_SCHEMA}),output=response?.output;
    if(!output||typeof output.summary!=="string"||!Array.isArray(output.branches))throw Object.assign(new Error("Semantic analyzer did not return usable branches."),{code:"INVALID_PROJECT_CHECK_SEMANTIC_BRANCHES"});
    const branches=[];
    for(const item of output.branches.slice(0,this.maxBranches)){
      const title=String(item?.title||"").trim(),instruction=String(item?.instruction||"").trim();
      if(!title||!instruction)continue;
      const requestedPaths=[...new Set((Array.isArray(item.paths)?item.paths:[]).map(normalizePath).filter(Boolean))],paths=requestedPaths.filter(value=>permitted.has(value)),rejectedPaths=requestedPaths.filter(value=>!permitted.has(value));
      branches.push({branchId:`semantic-${branches.length+1}-${crypto.randomUUID()}`,title:title.slice(0,500),instruction:instruction.slice(0,20000),paths:paths.length?paths:[...basePaths],rejectedPaths,state:"pending",completedPasses:0});
    }
    if(!branches.length)branches.push({branchId:`semantic-1-${crypto.randomUUID()}`,title:"Общая проверка",instruction:session.instruction,paths:[...basePaths],rejectedPaths:[],state:"pending",completedPasses:0});
    return {summary:output.summary.slice(0,20000),branches,analysis:{threadId:response.threadId||null,turnId:response.turnId||null,modelId:response.modelId||null,reasoningEffort:response.reasoningEffort||null,usage:response.usage||null}};
  }
}

module.exports={SemanticBranchService,SEMANTIC_BRANCH_OUTPUT_SCHEMA};
