"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");
const {canonicalHash}=require("./domain");
const {inside}=require("./method-runner");

// The model controls only the phase transition. The application derives IDs,
// hashes, evidence and mutations from the isolated workspace.
const QUICK_OUTPUT_SCHEMA={
  type:"object",additionalProperties:false,
  properties:{
    outcome:{type:"string",enum:["continue","needs-decision","blocked"]},
    summary:{type:"string"}
  },
  required:["outcome","summary"]
};

const digest=value=>crypto.createHash("sha256").update(value).digest("hex");
const normalizePath=value=>String(value||"").replace(/\\/gu,"/").replace(/^\.\//u,"");

async function workspaceFiles(root){
  const result=[];
  const visit=async directory=>{
    for(const entry of await fs.readdir(directory,{withFileTypes:true})){
      const absolute=path.join(directory,entry.name),relative=normalizePath(path.relative(root,absolute));
      const info=await fs.lstat(absolute);
      if(info.isSymbolicLink()||(!info.isDirectory()&&!info.isFile()))throw Object.assign(new Error(`Quick workspace contains an unsupported object: ${relative}.`),{code:"QUICK_WORKSPACE_SCOPE_VIOLATION",path:relative});
      if(info.isDirectory())await visit(absolute);else result.push(relative);
    }
  };
  await visit(root);return result.sort();
}

async function deriveMutations(contextRoot,allowedPaths,allowedFileHashes){
  const allowed=new Set(allowedPaths.map(normalizePath)),present=new Set(await workspaceFiles(contextRoot)),unexpected=[...present].filter(item=>!allowed.has(item));
  if(unexpected.length)throw Object.assign(new Error("Quick check created files outside its reviewed scope."),{code:"QUICK_WORKSPACE_SCOPE_VIOLATION",paths:unexpected});
  const mutations=[];
  for(const relative of allowed){
    const target=path.resolve(contextRoot,...relative.split("/"));
    if(!inside(contextRoot,target))throw Object.assign(new Error("Quick workspace path escapes its root."),{code:"QUICK_WORKSPACE_SCOPE_VIOLATION",path:relative});
    let content=null;try{content=await fs.readFile(target);}catch(error){if(error?.code!=="ENOENT")throw error;}
    const expectedHash=allowedFileHashes[relative]||null;
    if(!content){mutations.push({path:relative,expectedHash,content:"",sideEffects:["deletion"]});continue;}
    if(digest(content)===expectedHash)continue;
    const text=content.toString("utf8");
    if(!Buffer.from(text,"utf8").equals(content))throw Object.assign(new Error(`Quick check changed a non-text file: ${relative}.`),{code:"QUICK_BINARY_MUTATION_UNSUPPORTED",path:relative});
    mutations.push({path:relative,expectedHash,content:text,sideEffects:[]});
  }
  return mutations;
}

function systemFinding(session,pass,outcome,summary){
  if(outcome==="continue")return [];
  const checker=session.checkerSnapshots?.[0],criterion=checker?.criteria?.[0],criterionId=typeof criterion==="string"?criterion:criterion?.criterionId;
  if(!checker||!criterionId)return [];
  return [{findingId:`quick-${pass}-${crypto.randomUUID()}`,checkerId:checker.checkerId,criterionId,severity:"medium",confidence:"medium",confirmation:"hypothesis",state:"active",claim:String(summary||outcome).slice(0,20000),anchors:[{kind:"quick-conversation",path:null,line:null,column:null,symbolId:null,nodeId:null,fileHash:null,state:"unmapped"}],evidenceIds:[]}];
}

class ChatCheckConversationService{
  constructor({adapter=null}={}){this.adapter=adapter;}
  setAdapter(adapter){this.adapter=adapter;}
  async runPass({session,pass,projectRoot,contextRoot=projectRoot,controlPlaneRoot=null,allowedPaths=[],allowedFileHashes={},attachments=[],selectionContext=null}){
    if(!this.adapter?.runTurn)throw Object.assign(new Error("Project-check chat adapter is unavailable."),{code:"PROJECT_CHECK_CHAT_UNAVAILABLE"});
    const response=await this.adapter.runTurn({
      deliveryRole:"quick-check",assignmentId:`quick-pass-${pass}`,
      threadId:session.quickSeries.conversationId.startsWith("pending-")?null:session.quickSeries.conversationId,
      sessionId:session.sessionId,title:session.title,projectRoot,contextRoot,controlPlaneRoot,
      allowedPaths:[...allowedPaths],allowedFileHashes:{...allowedFileHashes},attachments:[...attachments],selectionContext:selectionContext?structuredClone(selectionContext):null,
      permissionMode:session.setup?.permissionMode||"review-required",
      instruction:session.effectiveInstruction||session.instruction,
      instructionHash:session.effectiveInstruction?canonicalHash(session.effectiveInstruction):session.instructionHash,
      pass,outputSchema:QUICK_OUTPUT_SCHEMA
    });
    const output=response?.output;
    if(!response?.threadId||!output||!QUICK_OUTPUT_SCHEMA.properties.outcome.enum.includes(output.outcome)||typeof output.summary!=="string")throw Object.assign(new Error("Project-check chat did not return its one valid transition result."),{code:"INVALID_PROJECT_CHECK_CHAT_RESULT"});
    const proposedMutations=await deriveMutations(contextRoot,allowedPaths,allowedFileHashes),findings=systemFinding(session,pass,output.outcome,output.summary);
    return {threadId:response.threadId,turnId:response.turnId||null,output:{outcome:output.outcome==="continue"?"pass-complete":output.outcome,summary:output.summary,findings,proposedMutations,limitations:output.outcome==="blocked"?[output.summary]:[]},modelId:response.modelId||null,reasoningEffort:response.reasoningEffort||null,usage:response.usage||null,at:new Date().toISOString()};
  }
}

module.exports={ChatCheckConversationService,QUICK_OUTPUT_SCHEMA,deriveMutations,workspaceFiles,systemFinding};
