class CodexExecutionAuthority {
  constructor({rpcProvider,observationCoordinator=null} = {}) { this.rpcProvider = rpcProvider;this.observationCoordinator=observationCoordinator; }
  subscribe() { return () => {}; }
  rpc() { return typeof this.rpcProvider === "function" ? this.rpcProvider() : null; }
  async check(correlation = {}) {
    const rpc = this.rpc();
    if (!rpc || !correlation.threadId || !correlation.turnId) return {outcome: "indeterminate", action: "Codex недоступен для проверки"};
    try {
      const response = this.observationCoordinator
        ? await this.observationCoordinator.readThread(rpc,correlation.threadId,{includeTurns:true})
        : await rpc.request("thread/read", {threadId: correlation.threadId, includeTurns: true});
      const turn = (response?.thread?.turns || []).find(item => item.id === correlation.turnId);
      if (!turn) return {outcome: "indeterminate", action: "Сохранённый ход не найден в доступной истории"};
      if (turn.status === "inProgress") return {outcome: "active", stage: "executing", action: "Codex подтвердил выполняющийся ход", correlation};
      if (turn.status === "completed") return {outcome: "terminal", result: "success", action: "Codex подтвердил завершение", correlation};
      if (turn.status === "interrupted") return {outcome: "terminal", result: "stopped", action: "Codex подтвердил остановку", correlation};
      if (turn.status === "failed") return {outcome: "terminal", result: "error", action: "Codex подтвердил ошибку", correlation};
      return {outcome: "indeterminate", action: "Codex вернул неизвестное состояние хода"};
    } catch (_) { return {outcome: "indeterminate", action: "Проверка Codex не удалась"}; }
  }
  async requestStop(correlation = {}) {
    const rpc = this.rpc();
    if (!rpc || !correlation.threadId || !correlation.turnId) return {requested: false};
    await rpc.request("turn/interrupt", {threadId: correlation.threadId, turnId: correlation.turnId});
    return {requested: true};
  }
}

class AuxiliaryExecutionAuthority {
  constructor({lookup = () => null, requestStop = null, restartDispositions = {"code-map-description": "process-bound", "code-map-code-description": "process-bound"}} = {}) {
    this.lookup = lookup; this.stop = requestStop; this.restartDispositions = restartDispositions;
  }
  subscribe() { return () => {}; }
  async check(correlation = {}, options = {}) {
    const {afterRestart=false}=options;
    const jobType = correlation.jobType || null;
    if (afterRestart && this.restartDispositions[jobType] === "process-bound") return {outcome: "absent", action: "Локальный исполнитель завершился вместе с прежним процессом"};
    const job = await this.lookup(correlation, options);
    if (!job) return {outcome: "indeterminate", action: "Состояние вспомогательного исполнителя неизвестно"};
    if (["running", "pausing", "stopping"].includes(job.status)) return {outcome: "active", stage: job.status, action: "Вспомогательный исполнитель подтвердил активность"};
    if (job.status === "completed") return {outcome: "terminal", result: "success", action: "Вспомогательная операция завершена"};
    if (["paused"].includes(job.status)) return {outcome: "active", stage: "paused", action: "Пауза подтверждена"};
    if (["stopped", "interrupted"].includes(job.status)) return {outcome: "terminal", result: "stopped", action: "Остановка подтверждена"};
    if (job.status === "failed") return {outcome: "terminal", result: "error", action: "Вспомогательная операция завершилась ошибкой"};
    return {outcome: "indeterminate", action: "Неизвестное состояние вспомогательной операции"};
  }
  async requestStop(correlation, context = {}) { return typeof this.stop === "function" ? this.stop(correlation, context) : {requested: false}; }
}

module.exports = {CodexExecutionAuthority, AuxiliaryExecutionAuthority};
