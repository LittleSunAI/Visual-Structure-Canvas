const crypto = require("crypto");

// Lightweight runtime statistics for auxiliary model jobs (for example code-map
// descriptions). These records are not workflow tasks and never ask a model to
// fill service fields or create files in the product.
class LlmActivityService {
  constructor({onChanged = () => {}, clock = () => Date.now(), progressIntervalMs = 400, operationService = null} = {}) {
    this.onChanged = onChanged;
    this.clock = clock;
    this.progressIntervalMs = progressIntervalMs;
    this.operationService = operationService;
    this.active = new Map();
    this.finished = new Map();
  }

  async start(projectRoot, input = {}) {
    const id = `activity-${crypto.randomUUID()}`;
    const startedAt = new Date(this.clock()).toISOString();
    const jobType=input.operationType || "llm-request",jobId=input.payload?.descriptionJobId||id;
    const operation=this.operationService&&projectRoot?await this.operationService.accepted(projectRoot,{owner:"auxiliary-llm",ownerRef:{jobId,jobType},correlation:{jobId,jobType}}).catch(()=>null):null;
    const task = {
      id,
      projectRoot,
      title: String(input.title || "Запрос к модели").trim().slice(0, 160),
      status: "running",
      action: "llm",
      modelId: input.modelId || null,
      reasoningEffort: input.reasoningEffort || null,
      payload: {...(input.payload || {}), operationType: jobType}, operationId:operation?.operationId||null,...(operation?.attemptId?{attemptId:operation.attemptId}:{}),
      execution: {startedAt, progress: {total: Number(input.total || 0), completed: 0, current: input.current || null}}
    };
    this.active.set(id, {task, lastProgressAt: 0, requestedAction: null});
    if(operation)await this.operationService.confirmExecutor(projectRoot,operation.operationId,{jobId,jobType},{sourceEventId:`aux-start:${jobId}`,stage:"executing",action:"Локальный вспомогательный исполнитель запущен"}).catch(()=>null);
    this.onChanged();
    return task;
  }

  requestAction(taskId, action) { const record = this.active.get(taskId); if (record) {record.requestedAction = action;if(action==="stop"&&record.task.operationId)this.operationService?.event(record.task.projectRoot,record.task.operationId,{type:"stop-requested",sourceEventId:`aux-stop:${record.task.operationId}:${Date.now()}`}).catch(()=>null);} }
  requestActionByType(operationType, action) { for (const [id, record] of this.active) if (record.task.payload.operationType === operationType) this.requestAction(id, action); }

  async progress(_projectRoot, taskId, input = {}, options = {}) {
    const record = this.active.get(taskId);
    if (!record) return null;
    const current = this.clock();
    if (!options.force && current - record.lastProgressAt < this.progressIntervalMs) return null;
    record.lastProgressAt = current;
    record.task = {...record.task, execution: {...record.task.execution, usage: input.usage || record.task.execution.usage || null, progress: {total: Number(input.total || 0), completed: Number(input.completed || 0), current: input.current?.path || input.current || null}}};
    // Progress is transient UI telemetry. Persisting every pulse turned a busy
    // auxiliary job into a write/publish loop; accepted/start/terminal remain
    // the durable semantic boundaries for crash recovery.
    this.onChanged();
    return record.task;
  }

  async finish(_projectRoot, taskId, input = {}) {
    const record = this.active.get(taskId);
    if (!record) return this.finished.get(taskId) || null;
    const requested = record.requestedAction;
    const status = requested === "pause" ? "paused" : requested === "stop" ? "interrupted" : (input.status || "completed");
    const task = {...record.task, status, execution: {...record.task.execution, finishedAt: new Date(this.clock()).toISOString(), error: input.error || null, usage: input.usage || record.task.execution.usage || null, result: {summary: input.summary || null}}};
    if(task.operationId){const result=status==="completed"?"success":status==="interrupted"?"stopped":"error";await this.operationService?.terminal(task.projectRoot,task.operationId,result,{sourceEventId:`aux-terminal:${task.payload?.descriptionJobId||task.id}:${result}`,action:result==="success"?"Вспомогательная операция завершена":result==="stopped"?"Вспомогательная операция остановлена":"Вспомогательная операция завершилась ошибкой",progress:{total:Number(input.total||0),completed:Number(input.completed||0),unit:"items"}}).catch(()=>null);}
    this.active.delete(taskId);
    this.finished.set(taskId, task);
    this.onChanged();
    return task;
  }
}

module.exports = {LlmActivityService};
