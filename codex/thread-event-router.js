const {EventEmitter} = require("events");
class ThreadEventRouter extends EventEmitter {
  constructor() { super(); this.runtimes = new Map(); this.turnOwners = new Map(); }
  register(runtime) { if (runtime.threadId) this.runtimes.set(runtime.threadId, runtime); }
  bindTurn(threadId, turnId) { if (threadId && turnId) this.turnOwners.set(turnId, threadId); }
  remove(threadId) { this.runtimes.delete(threadId); for (const [turnId, owner] of this.turnOwners) if (owner === threadId) this.turnOwners.delete(turnId); }
  route(notification) { const params = notification.params || {}; const threadId = params.threadId || params.turn?.threadId || this.turnOwners.get(params.turnId || params.turn?.id); const runtime = threadId && this.runtimes.get(threadId); if (runtime) this.emit("event", runtime, notification); }
}
module.exports = {ThreadEventRouter};
