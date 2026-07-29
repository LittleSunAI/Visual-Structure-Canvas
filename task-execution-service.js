const {EventEmitter} = require("events");

function timestamp() { return new Date().toISOString(); }

class TaskExecutionService extends EventEmitter {
  constructor({workspaceService, execute}) {
    super();
    this.workspaceService = workspaceService;
    this.execute = execute;
    this.running = new Map();
    this.pending = new Map();
    this.queuePaused = new Map();
    this.pumping = new Set();
    this.shuttingDown = false;
  }
  key(projectRoot, taskId) { return `${projectRoot}\u0000${taskId}`; }
  hasActive() { return this.running.size > 0; }
  hasActiveForOtherProject(projectRoot) { return [...this.running.values()].some(item => item.projectRoot !== projectRoot); }
  state(projectRoot = null) {
    return {
      queuePaused: projectRoot ? Boolean(this.queuePaused.get(projectRoot)) : false,
      active: [...this.running.values()].map(item => ({
        projectRoot: item.projectRoot,
        taskId: item.taskId,
        startedAt: item.startedAt,
        requestedAction: item.requestedAction || null
      }))
    };
  }
  async load(projectRoot) {
    if (!this.queuePaused.has(projectRoot)) {
      const settings = this.workspaceService.getDispatcherSettings
        ? await this.workspaceService.getDispatcherSettings(projectRoot)
        : {queuePaused: false};
      this.queuePaused.set(projectRoot, Boolean(settings.queuePaused));
    }
    return this.state(projectRoot);
  }
  async setQueuePaused(projectRoot, paused) {
    this.queuePaused.set(projectRoot, Boolean(paused));
    if (this.workspaceService.setDispatcherSettings) {
      await this.workspaceService.setDispatcherSettings(projectRoot, {queuePaused: Boolean(paused)});
    }
    this.emit("changed", this.state(projectRoot));
    if (!paused) this.pump(projectRoot).catch(() => {});
    return this.state(projectRoot);
  }
  async request(projectRoot, taskId) {
    if (this.shuttingDown) throw new Error("Task dispatcher is shutting down");
    await this.load(projectRoot);
    const key = this.key(projectRoot, taskId);
    if (this.running.has(key) || this.pending.has(key)) return this.pending.get(key) || this.running.get(key).promise;
    let task = await this.workspaceService.findTask(projectRoot, taskId);
    if (!task) throw new Error("Task not found");
    if (!["draft", "queued", "paused", "waiting", "failed", "interrupted"].includes(task.status)) throw new Error("Task cannot be started in its current status");
    if (this.hasActive()) {
      if (task.status !== "queued") task = await this.workspaceService.updateTask(projectRoot, taskId, {status: "queued", execution: {...task.execution, phase: "queued"}});
      this.emit("changed", this.state(projectRoot));
      return task;
    }
    const promise = this.run(projectRoot, taskId).finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
    return promise;
  }
  async pump(projectRoot) {
    await this.load(projectRoot);
    if (this.shuttingDown || this.queuePaused.get(projectRoot) || this.hasActive() || this.pumping.has(projectRoot)) return null;
    this.pumping.add(projectRoot);
    try {
      const next = (await this.workspaceService.listTasks(projectRoot)).find(task => task.status === "queued");
      return next ? await this.request(projectRoot, next.id) : null;
    } finally {
      this.pumping.delete(projectRoot);
    }
  }
  async pause(projectRoot, taskId) {
    const key = this.key(projectRoot, taskId);
    const active = this.running.get(key);
    if (active) {
      active.requestedAction = "pause";
      active.controller.abort("pause");
      this.emit("changed", this.state(projectRoot));
      return this.workspaceService.findTask(projectRoot, taskId);
    }
    const task = await this.workspaceService.findTask(projectRoot, taskId);
    if (!task || !["draft", "queued", "waiting", "failed", "interrupted"].includes(task.status)) throw new Error("Task cannot be paused in its current status");
    return this.workspaceService.updateTask(projectRoot, taskId, {status: "paused", execution: {...task.execution, phase: "paused", pausedAt: timestamp()}});
  }
  async stop(projectRoot, taskId) {
    const key = this.key(projectRoot, taskId);
    const active = this.running.get(key);
    if (active) {
      active.requestedAction = "stop";
      active.controller.abort("stop");
      this.emit("changed", this.state(projectRoot));
      return this.workspaceService.findTask(projectRoot, taskId);
    }
    const task = await this.workspaceService.findTask(projectRoot, taskId);
    if (!task || ["completed", "cancelled", "superseded"].includes(task.status)) throw new Error("Task cannot be stopped in its current status");
    return this.workspaceService.updateTask(projectRoot, taskId, {status: "interrupted", execution: {...task.execution, phase: "interrupted", interruptedAt: timestamp()}});
  }
  async cancel(projectRoot, taskId) {
    const key = this.key(projectRoot, taskId);
    const active = this.running.get(key);
    if (active) {
      active.requestedAction = "cancel";
      active.controller.abort("cancel");
      this.emit("changed", this.state(projectRoot));
      return this.workspaceService.findTask(projectRoot, taskId);
    }
    const task = await this.workspaceService.findTask(projectRoot, taskId);
    if (!task || ["completed", "cancelled", "superseded"].includes(task.status)) throw new Error("Task cannot be cancelled in its current status");
    return this.workspaceService.updateTask(projectRoot, taskId, {status: "cancelled", execution: {...task.execution, phase: "cancelled", finishedAt: timestamp()}});
  }
  async retry(projectRoot, taskId) {
    const task = await this.workspaceService.findTask(projectRoot, taskId);
    if (!task || !["failed", "interrupted", "paused"].includes(task.status)) throw new Error("Only a failed, interrupted or paused task can be retried");
    await this.workspaceService.updateTask(projectRoot, taskId, {status: "queued", execution: {...task.execution, phase: "queued", error: null}});
    return this.request(projectRoot, taskId);
  }
  async shutdown() {
    if (this.shuttingDown && !this.pending.size) return;
    this.shuttingDown = true;
    for (const active of this.running.values()) {
      active.requestedAction = "stop";
      if (!active.controller.signal.aborted) active.controller.abort("application-close");
    }
    this.emit("changed", this.state());
    await Promise.allSettled([...this.pending.values()]);
  }
  async run(projectRoot, taskId) {
    const key = this.key(projectRoot, taskId);
    const task = await this.workspaceService.findTask(projectRoot, taskId);
    if (!task) throw new Error("Task not found");
    const startedAt = timestamp();
    const controller = new AbortController();
    const activeStage = task.execution?.approvedAt ? "execution" : "intake";
    const active = {projectRoot, taskId, startedAt, controller, requestedAction: null, promise: null};
    this.running.set(key, active);
    this.emit("changed", this.state(projectRoot));
    try {
      await this.workspaceService.updateTask(projectRoot, taskId, {
        status: "running",
        execution: {
          ...(task.execution || {}),
          startedAt,
          finishedAt: null,
          phase: activeStage,
          attempts: Number(task.execution?.attempts || 0) + 1,
          error: null,
          stages: {
            ...(task.execution?.stages || {}),
            [activeStage]: {...(task.execution?.stages?.[activeStage] || {}), status: "running", startedAt, finishedAt: null, error: null}
          }
        }
      });
      const result = await this.execute({projectRoot, task: await this.workspaceService.findTask(projectRoot, taskId), signal: controller.signal});
      const latest = await this.workspaceService.findTask(projectRoot, taskId);
      if (!latest || latest.status === "cancelled") return latest;
      const approved = Boolean(latest.execution?.approvedAt);
      const incomplete = approved && result?.completed === false;
      const finishedAt = timestamp();
      const phase = incomplete ? "incomplete" : (approved ? "completed" : "awaiting_user_confirmation");
      const nextStatus = incomplete ? "failed" : (approved ? "completed" : "waiting");
      const mergedStages = {...(latest.execution?.stages || {}), ...(result?.stages || {})};
      if (!result?.stages?.[activeStage]) {
        mergedStages[activeStage] = {
          ...(latest.execution?.stages?.[activeStage] || {}),
          status: incomplete ? "failed" : "completed",
          finishedAt,
          summary: result?.summary || null,
          error: incomplete ? (result?.error || "Codex reported incomplete execution.") : null,
          usage: result?.usage || null
        };
      }
      return this.workspaceService.updateTask(projectRoot, taskId, {
        status: nextStatus,
        execution: {
          ...(latest.execution || {}),
          finishedAt,
          phase,
          error: incomplete ? (result?.error || "Codex reported incomplete execution.") : null,
          result: result || null,
          usage: result?.usage || latest.execution?.usage || null,
          stages: mergedStages
        }
      });
    } catch (error) {
      const latest = await this.workspaceService.findTask(projectRoot, taskId);
      const action = active.requestedAction || (controller.signal.aborted ? String(controller.signal.reason || "stop") : null);
      if (latest?.status === "cancelled") return latest;
      const finishedAt = timestamp();
      const status = action === "pause" ? "paused" : action === "cancel" ? "cancelled" : action === "stop" ? "interrupted" : "failed";
      const phase = status === "paused" ? "paused" : status === "cancelled" ? "cancelled" : status === "interrupted" ? "interrupted" : "failed";
      return this.workspaceService.updateTask(projectRoot, taskId, {
        status,
        execution: {
          ...(latest?.execution || {}),
          finishedAt,
          phase,
          error: status === "failed" ? String(error?.message || error) : null,
          stages: {
            ...(latest?.execution?.stages || {}),
            [activeStage]: {
              ...(latest?.execution?.stages?.[activeStage] || {}),
              status,
              finishedAt,
              error: status === "failed" ? String(error?.message || error) : null
            }
          }
        }
      });
    } finally {
      this.running.delete(key);
      this.emit("changed", this.state(projectRoot));
      if (!this.shuttingDown && !this.queuePaused.get(projectRoot)) setImmediate(() => this.pump(projectRoot).catch(() => {}));
    }
  }
}

module.exports = {TaskExecutionService};
