class LlmActivityService {
  constructor({workspaceService,onChanged=()=>{},clock=()=>Date.now(),progressIntervalMs=400}) {
    this.workspaceService=workspaceService;
    this.onChanged=onChanged;
    this.clock=clock;
    this.progressIntervalMs=progressIntervalMs;
    this.active=new Map();
  }
  async start(projectRoot,input={}) {
    const operationType=String(input.operationType||"llm-request");
    let task=await this.workspaceService.createTask(projectRoot,{
      title:String(input.title||"Запрос к модели").trim().slice(0,160),
      description:String(input.description||"Выполнение запроса языковой моделью.").trim(),
      status:"draft",executionLevel:"idea",verification:"none",accessMode:input.accessMode||"readOnly",
      modelId:input.modelId||null,reasoningEffort:input.reasoningEffort||null,action:"llm",
      payload:{...(input.payload||{}),operationType,operationLabel:input.operationLabel||"Запрос к модели",source:input.source||operationType,correlationId:input.correlationId||null}
    });
    const startedAt=new Date(this.clock()).toISOString();
    task=await this.workspaceService.updateTask(projectRoot,task.id,{status:"running",execution:{...(task.execution||{}),attempts:1,phase:"execution",startedAt,finishedAt:null,error:null,usage:null,progress:{total:Number(input.total||0),completed:0,percent:Number(input.total)>0?0:null,current:input.current||null},stages:{execution:{status:"running",startedAt,modelId:input.modelId||null,reasoningEffort:input.reasoningEffort||null,summary:input.current||null}}}});
    this.active.set(task.id,{projectRoot,operationType,lastProgressAt:0,requestedAction:null});
    this.onChanged();return task;
  }
  requestAction(taskId,action) { const state=this.active.get(taskId);if(state)state.requestedAction=action; }
  requestActionByType(operationType,action) { for(const [taskId,state] of this.active)if(state.operationType===operationType)this.requestAction(taskId,action); }
  async progress(projectRoot,taskId,input={},options={}) {
    const state=this.active.get(taskId);if(!state)return null;
    const currentTime=this.clock();
    if(!options.force&&currentTime-state.lastProgressAt<this.progressIntervalMs)return null;
    state.lastProgressAt=currentTime;
    const task=await this.workspaceService.findTask(projectRoot,taskId);if(!task||task.status!=="running")return null;
    const total=Math.max(0,Number(input.total||0)),completed=Math.max(0,Number(input.completed||0)),percent=total?Math.min(100,Math.round(completed*100/total)):null,current=input.current?.path||input.current||null;
    const execution={...(task.execution||{}),phase:"execution",usage:input.usage||task.execution?.usage||null,progress:{total,completed,percent,current},stages:{...(task.execution?.stages||{}),execution:{...(task.execution?.stages?.execution||{}),status:"running",modelId:task.modelId||task.execution?.stages?.execution?.modelId||null,reasoningEffort:task.reasoningEffort||task.execution?.stages?.execution?.reasoningEffort||null,summary:current?`Сейчас: ${current}`:`Выполнено ${completed} из ${total}`}}};
    const updated=await this.workspaceService.updateTask(projectRoot,taskId,{execution});this.onChanged();return updated;
  }
  async finish(projectRoot,taskId,input={}) {
    const state=this.active.get(taskId);const task=await this.workspaceService.findTask(projectRoot,taskId);
    if(!task||(!state&&["completed","failed","paused","interrupted","cancelled","superseded"].includes(task.status))){this.active.delete(taskId);return task;}
    const requested=state?.requestedAction;
    const requestedStatus=requested==="pause"?"paused":requested==="stop"?"interrupted":String(input.status||"completed");
    const status=["completed","failed","paused","interrupted"].includes(requestedStatus)?requestedStatus:"failed",finishedAt=new Date(this.clock()).toISOString();
    const stageStatus=status==="completed"?"completed":status;
    const total=Math.max(0,Number(input.total??task.execution?.progress?.total??0)),completed=Math.max(0,Number(input.completed??task.execution?.progress?.completed??0));
    const summary=String(input.summary||(status==="completed"?"Запрос модели завершён.":status==="paused"?"Запрос поставлен на паузу.":status==="interrupted"?"Запрос остановлен.":"Запрос завершился ошибкой."));
    const execution={...(task.execution||{}),phase:status,finishedAt,error:status==="failed"?String(input.error||"Ошибка запроса модели."):null,usage:input.usage||task.execution?.usage||null,progress:{total,completed,percent:total?Math.min(100,Math.round(completed*100/total)):(status==="completed"?100:null),current:null},result:{summary,operationType:task.payload?.operationType||null,threadId:input.threadId||null},stages:{...(task.execution?.stages||{}),execution:{...(task.execution?.stages?.execution||{}),status:stageStatus,finishedAt,threadId:input.threadId||task.execution?.stages?.execution?.threadId||null,modelId:input.modelId||task.modelId||null,reasoningEffort:input.reasoningEffort||task.reasoningEffort||null,usage:input.usage||task.execution?.usage||null,summary,error:status==="failed"?String(input.error||"Ошибка запроса модели."):null}}};
    const updated=await this.workspaceService.updateTask(projectRoot,taskId,{status,execution});this.active.delete(taskId);this.onChanged();return updated;
  }
}

module.exports={LlmActivityService};
