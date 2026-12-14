"use strict";

function snapshotMessages(records){
  const messages=[],seen=new Set();
  for(const record of records){
    const turn=record.turn||{},items=Array.isArray(turn.messages)&&turn.messages.length?turn.messages:turn.response?[{role:"assistant",text:turn.response}]:[];
    for(const [index,message] of items.entries()){
      const key=String(message.id||`${turn.turnId||record.turnId}:${index}:${message.role}:${message.text||message.content||""}`);
      if(seen.has(key))continue;seen.add(key);messages.push({...message,id:key});
    }
  }
  return messages;
}

class ProjectCheckObservationService{
  constructor({turnStore,contextAdapter,readThread=null,journalStore=()=>null,projectIdForRoot}={}){Object.assign(this,{turnStore,contextAdapter,readThread,journalStore,projectIdForRoot});}
  async records(root,session){
    const turns=await this.turnStore.list(root,session.sessionId),receipts=await this.contextAdapter.receipts(root,session.sessionId);
    return [...turns,...receipts].filter(record=>record?.threadId);
  }
  async conversations(root,session){
    const groups=new Map();
    for(const record of await this.records(root,session)){
      let group=groups.get(record.threadId);if(!group){group={threadId:record.threadId,role:record.role||null,assignments:[],titles:[],records:[]};groups.set(record.threadId,group);}
      group.records.push(record);if(record.assignmentId&&!group.assignments.includes(record.assignmentId))group.assignments.push(record.assignmentId);
      if(record.title&&!group.titles.includes(record.title))group.titles.push(record.title);
    }
    return [...groups.values()].map(group=>{
      const ordered=group.records.sort((a,b)=>String(a.completedAt||a.committedAt||a.startedAt||a.createdAt||"").localeCompare(String(b.completedAt||b.committedAt||b.startedAt||b.createdAt||""))),latest=ordered[ordered.length-1],messages=snapshotMessages(ordered);
      const turn=latest.turn||latest,actualProfile=Boolean(latest.turn?.turnId||latest.turnId&&latest.committedAt);
      const active=ordered.some(item=>["selected","starting","running","started"].includes(item.state)&&!ordered.some(other=>other.assignmentId===item.assignmentId&&other.operationId===item.operationId&&other.state==="completed"));
      const answered=ordered.filter(item=>item.state==="completed"&&(item.turn?.messages?.length||item.turn?.response)).at(-1);
      return {threadId:group.threadId,role:group.role,assignments:group.assignments,titles:group.titles,state:active?["paused","stopped","attention","recovery-required"].includes(session.phase)?session.phase:"working":"completed",lastTurnId:answered?.turn?.turnId||null,updatedAt:latest.completedAt||latest.committedAt||latest.startedAt||latest.createdAt||null,profileSource:actualProfile?"actual":turn.modelId||turn.reasoningEffort?"configured":null,modelId:turn.modelId||null,reasoningEffort:turn.reasoningEffort||null,preview:String(messages.at(-1)?.text||messages.at(-1)?.content||"").slice(0,300)};
    });
  }
  async conversation(root,session,threadId){
    const records=(await this.records(root,session)).filter(item=>item.threadId===threadId);
    if(!records.length)throw Object.assign(new Error("Этот чат не принадлежит выбранной проверке."),{code:"PROJECT_CHECK_THREAD_NOT_OWNED"});
    let messages=snapshotMessages(records.sort((a,b)=>String(a.completedAt||a.committedAt||"").localeCompare(String(b.completedAt||b.committedAt||"")))),source="saved",notice=null;
    let readError=null;
    if(this.readThread)try{const read=await this.readThread(threadId);if(Array.isArray(read?.messages)){messages=read.messages;source="thread";}}catch(error){readError={code:error?.code||null,message:String(error?.message||error)};notice="История сервера сейчас недоступна. Показаны сохранённые сообщения.";}
    return {threadId,messages,source,notice,readError};
  }
  async journalPage(root,session,options={}){
    const journal=this.journalStore();if(!journal)return {items:[],cursor:null};
    return journal.page({projectId:this.projectIdForRoot(root),ownerType:"project-check",ownerId:session.sessionId,filter:options.filter,density:options.density,cursor:options.cursor,limit:options.limit});
  }
  async journalFile(root,session,{entryId,relativePath,versionId=null}={}){
    const journal=this.journalStore();if(!journal)throw Object.assign(new Error("История недоступна."),{code:"PROJECT_CHECK_JOURNAL_UNAVAILABLE"});
    return journal.readFile({projectId:this.projectIdForRoot(root),ownerType:"project-check",ownerId:session.sessionId,entryId,relativePath,versionId});
  }
}
module.exports={ProjectCheckObservationService,snapshotMessages};
