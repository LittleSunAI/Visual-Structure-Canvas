const {EventEmitter} = require("events");
const {userError} = require("./errors");

const APPROVAL_METHODS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "applyPatchApproval",
  "execCommandApproval",
  "item/permissions/requestApproval"
]);

function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }
function grantedPermissions(requested) {
  const result={};
  if(requested?.network)result.network=clone(requested.network);
  if(requested?.fileSystem)result.fileSystem=clone(requested.fileSystem);
  return result;
}
function permissionSummary(requested) {
  const fileSystem=requested?.fileSystem||null;
  return requested?{network:Boolean(requested.network?.enabled),read:Array.isArray(fileSystem?.read)?fileSystem.read.length:0,write:Array.isArray(fileSystem?.write)?fileSystem.write.length:0,entries:Array.isArray(fileSystem?.entries)?fileSystem.entries.length:0}:null;
}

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
      files: params.files || params.changes || null, grantRoot:params.grantRoot||null,
      networkApprovalContext:clone(params.networkApprovalContext||null), availableDecisions:Array.isArray(params.availableDecisions)?[...params.availableDecisions]:null,
      requestedPermissions:clone(params.permissions||null), permissionSummary:permissionSummary(params.permissions), createdAt: new Date().toISOString()
    };
    this.pending.set(approval.id, approval);
    this.emit("changed", this.list());
    return true;
  }

  list() { return [...this.pending.values()].map(({requestedPermissions,...item}) => ({...item})); }

  discardWhere(predicate) {
    const removed = [];
    for (const [id, approval] of this.pending) {
      if (!predicate(approval)) continue;
      this.pending.delete(id);
      removed.push(approval);
    }
    if (removed.length) this.emit("changed", this.list());
    return removed.map(({requestedPermissions,...item}) => ({...item}));
  }

  discardTurn(threadId, turnId) {
    const expectedThread = String(threadId || "");
    const expectedTurn = String(turnId || "");
    if (!expectedThread && !expectedTurn) return [];
    return this.discardWhere(approval => {
      if (expectedThread && String(approval.threadId || "") !== expectedThread) return false;
      return !expectedTurn || String(approval.turnId || "") === expectedTurn;
    });
  }

  discardAll() { return this.discardWhere(() => true); }

  async decide(id, decision) {
    if (!new Set(["accept", "acceptForSession", "decline", "cancel"]).has(decision)) {
      throw userError("invalid_approval", "Неизвестное решение для запроса доступа.", `Invalid approval decision: ${decision}`);
    }
    const approval = this.pending.get(String(id));
    if (!approval) throw userError("approval_missing", "Запрос разрешения уже неактуален.", `Approval ${id} was not found.`);
    const rpc = this.rpcProvider();
    if (!rpc) throw userError("process_stopped", "Codex не запущен.", "Cannot respond to approval without RPC.");
    if (approval.method === "item/permissions/requestApproval") {
      const accepted=decision==="accept"||decision==="acceptForSession";
      rpc.respond(approval.requestId, {permissions:accepted?grantedPermissions(approval.requestedPermissions):{}, scope:decision === "acceptForSession" ? "session" : "turn"});
    } else {
      rpc.respond(approval.requestId, {decision});
    }
    this.pending.delete(String(id));
    this.emit("changed", this.list());
    return this.list();
  }
}

module.exports = {ApprovalService,grantedPermissions,permissionSummary};
