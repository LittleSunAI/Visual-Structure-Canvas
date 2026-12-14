"use strict";

const {MessageStreamService}=require("../codex/message-stream-service");
const {LIVE_TOOLS}=require("./live-service");
const {createToolArgumentValidator}=require("./tool-arguments");

// A separate provider thread can explain a result or answer an already
// delegated question without changing the user's conversational context.
class AdvisorBackgroundEvents {
  constructor(runtime){this.runtime=runtime;this.active=null;}

  async process(event,{autonomous=false}={}){
    const runtime=this.runtime;
    if(this.active||!runtime.backgroundCapacity?.())return false;
    const epoch=runtime.manifestStore.value.conversationEpoch,account=runtime.accountGeneration();
    const controller=new AbortController(),inputId=`background:${event.sourceId}`;
    const guard=()=>{
      if(runtime.availability==="off"||runtime.accountGeneration()!==account||runtime.manifestStore.value.conversationEpoch!==epoch)
        throw Object.assign(Error("Контекст фонового события изменился."),{code:"ADVISOR_EVENT_STALE"});
    };
    let admission,stream,rpc,onNotification,receipt;
    this.active={event,controller,guard,inputId,autonomous};
    try{
      guard();
      const old=(await runtime.textInputsStore.get()).entries.find(item=>item.id===inputId);
      if(old?.startRequested)return false;
      admission=await runtime.acquireModelTurn?.({ownerId:`advisor-event:${event.sourceId}`,projectId:event.projectId,resourceRoots:[],signal:controller.signal,documentNamespace:`advisor-event/${event.sourceId}`});
      guard();
      await runtime.connectionService.ensureAuthenticated();rpc=runtime.connectionService.getRpc();
      const settings=await runtime.settingsStore.get();
      const manifest=runtime.manifestStore.value,instructionSet=runtime.live?.state==='active'?runtime.liveInstructionSet??null:manifest.advisorThreadId?manifest.advisorInstructionSet??null:runtime.captureAdvisorInstructions?.()??null;
      const names=autonomous?["read_advisor_work_activity","read_advisor_analysis","answer_advisor_question","answer_advisor_direct_question"]:[];
      const tools=require("./tool-localization").localizeToolDefinitions(LIVE_TOOLS.filter(tool=>names.includes(tool.name)).map(({name,description,parameters})=>({type:"function",name,description,inputSchema:parameters})),"live",instructionSet);
      const dynamicTools=tools.length?[{type:"namespace",name:"advisor",tools}]:[];
      const instructions=require('./instructions').conversationInstructions.resolve(instructionSet)('background');
      const started=await rpc.request("thread/start",{cwd:runtime.dataRoot,sandbox:"read-only",approvalPolicy:"never",ephemeral:false,model:settings.advisorModelId,developerInstructions:instructions,dynamicTools});
      const threadId=started.thread?.id||started.threadId||started.id;
      if(!threadId)throw Error("Не получен адрес фонового диалога.");
      receipt={id:inputId,origin:"event",eventSourceId:event.sourceId,threadId,instructionIdentity:{hash:require('./instructions').hash(instructions),locale:instructionSet?.locale||'ru',schemaVersion:instructionSet?.schemaVersion||null},admissionProjectId:admission?.projectId||event.projectId,admissionCommandId:admission?.commandId,state:"prepared",startRequested:false};
      await runtime.saveTextInput(receipt);
      stream=new MessageStreamService({rpc,timeoutMs:Math.min(runtime.turnTimeoutMs,60000),beforeStart:guard});
      Object.assign(this.active,{stream,threadId,rpc,validate:createToolArgumentValidator(tools)});
      onNotification=value=>stream.handleNotification(value);rpc.on("notification",onNotification);
      const documents=await runtime.documents.list();
      const work=documents.assignments.entries.find(item=>item.id===event.assignmentId||item.id===event.workItemId);
      const data={event,work:work?{id:work.id,title:work.title,description:work.description,result:work.result,pendingQuestion:work.pendingQuestion}:null};
      await admission?.recordNativeDispatch?.({threadId});
      receipt={...receipt,startRequested:true,state:"starting"};await runtime.saveTextInput(receipt);
      const start=()=>stream.start({threadId,input:[{type:"text",text:JSON.stringify(data),text_elements:[]}],cwd:runtime.dataRoot,model:settings.advisorModelId,effort:settings.advisorReasoningEffort,approvalPolicy:"never",sandboxPolicy:{type:"readOnly",networkAccess:true}});
      const turn=await (admission?.run?admission.run(start):start());
      receipt={...receipt,turnId:turn.turnId,state:"running"};await runtime.saveTextInput(receipt);
      await admission?.recordNativeDispatch?.({threadId,turnId:turn.turnId});
      const answer=String(await turn.completion||"").trim();guard();
      if(!await runtime.conditionalRequests.eventCurrent(event))return true;
      await runtime.activityQueue.handled(event.sourceId);
      if(answer){
        const id=`background-result:${event.sourceId}`,targetId=`notification:${event.sourceId}`;
        const original=await runtime.timeline.find(targetId);
        const message=await runtime.timeline.append({eventId:id,updatesEventId:original?targetId:null,kind:"system",inputMode:"system",text:answer,projectRefs:event.projectId?[event.projectId]:[],sourceRefs:[{kind:"canvas-attention",sourceId:event.sourceId,summary:answer}]},{assertCurrent:guard});
        if(!message.duplicate){
          runtime.emit("message",{event:message,conversationEpoch:epoch,accountGeneration:account});
          runtime.emit("completed-reply",{eventId:original?targetId:id,notificationId:event.sourceId,notificationType:event.type,text:answer,conversationEpoch:epoch,accountGeneration:account});
        }
      }
      await runtime.saveTextInput({...receipt,state:"completed"});
      return true;
    }catch(error){
      if(stream?.active){
        const native=stream.active;
        await rpc.request("turn/interrupt",{threadId:native.threadId,turnId:native.turnId}).catch(()=>{});
      }
      if(receipt)await runtime.saveTextInput({...receipt,state:receipt.startRequested?"unconfirmed":"failed"}).catch(()=>{});
      return false;
    }finally{
      if(onNotification)rpc.off("notification",onNotification);
      const unresolved=stream?.active;
      try{
        await admission?.release(unresolved?"unconfirmed":"completed",unresolved?{threadId:unresolved.threadId,turnId:unresolved.turnId}:null);
      }catch(error){
        runtime.emit("delivery-error",{code:error.code||"ADVISOR_BACKGROUND_RELEASE_FAILED",message:error.message});
      }finally{
        this.active=null;
      }
    }
  }

  handleServerRequest(request){
    const active=this.active,params=request.params||{};
    if(request.method!=="item/tool/call"||!active?.threadId||params.threadId!==active.threadId)return false;
    const respond=(success,value)=>active.rpc.respond(request.id,{success,contentItems:[{type:"inputText",text:JSON.stringify(value)}]});
    Promise.resolve().then(async()=>{
      active.guard();
      if(!active.autonomous||params.namespace!=="advisor"||params.turnId!==active.stream.active?.turnId)throw Error("Фоновый инструмент недоступен.");
      const args=active.validate(params.tool,params.arguments),event=active.event;
      if(args.approved===true||args.workItemId&&args.workItemId!==event.workItemId||args.assignmentId&&args.assignmentId!==event.assignmentId)
        throw Error("Инструмент относится к другому поручению.");
      if((params.tool==="answer_advisor_question"||params.tool==="answer_advisor_direct_question")&&
        (!event.questionId||args.questionId!==event.questionId||args.questionRevision!==event.questionRevision))
        throw Error("Ответ относится к другой версии вопроса.");
      if(!await this.runtime.conditionalRequests.eventCurrent(event))throw Error("Вопрос уже изменился.");
      if(params.tool==="read_advisor_work_activity")return this.runtime.activity.read(args.workItemId);
      if(params.tool==="read_advisor_analysis")return this.runtime.analysis.read(args.assignmentId);
      if(params.tool==="answer_advisor_question")return this.runtime.activity.answer({...args,approved:false});
      if(params.tool==="answer_advisor_direct_question")return this.runtime.direct.answer({...args,approved:false,acceptOnly:true});
      throw Error("Недоступный фоновый инструмент.");
    }).then(value=>respond(true,value)).catch(error=>respond(false,{message:error.message}));
    return true;
  }
}

module.exports={AdvisorBackgroundEvents};
