const {EventEmitter} = require("events");
const {userError} = require("./errors");

const APPROVAL_METHODS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "applyPatchApproval",
  "execCommandApproval",
  "item/permissions/requestApproval"
]);

class ApprovalService extends EventEmitter {
  constructor({rpcProvider}) {
    super();
    this.rpcProvider = rpcProvider;
    this.pending = new Map();
  }

  handleRequest(request) {
    if (!APPROVAL_METHODS.has(request.method)) return false;
    const params = request.params || {};
    const approval = {
      id: String(request.id), method: request.method, requestId: request.id,
      threadId: params.threadId || null, turnId: params.turnId || null,
      reason: params.reason || "Codex запрашивает разрешение.",
      command: params.command || null, cwd: params.cwd || null,
      files: params.files || params.changes || null, createdAt: new Date().toISOString()
    };
    this.pending.set(approval.id, approval);
    this.emit("changed", this.list());
    return true;
  }

  list() { return [...this.pending.values()].map(item => ({...item})); }

  async decide(id, decision) {
    if (!new Set(["accept", "acceptForSession", "decline", "cancel"]).has(decision)) {
      throw userError("invalid_approval", "Неизвестное решение для запроса доступа.", `Invalid approval decision: ${decision}`);
    }
    const approval = this.pending.get(String(id));
    if (!approval) throw userError("approval_missing", "Запрос разрешения уже неактуален.", `Approval ${id} was not found.`);
    const rpc = this.rpcProvider();
    if (!rpc) throw userError("process_stopped", "Codex не запущен.", "Cannot respond to approval without RPC.");
    if (approval.method === "item/permissions/requestApproval") {
      // This protocol has no decline enum. Granting an empty profile confines
      // the request just as a denial while keeping a valid server response.
      rpc.respond(approval.requestId, {permissions: {}, scope: decision === "acceptForSession" ? "session" : "turn"});
    } else {
      rpc.respond(approval.requestId, {decision});
    }
    this.pending.delete(String(id));
    this.emit("changed", this.list());
    return this.list();
  }
}

module.exports = {ApprovalService};
