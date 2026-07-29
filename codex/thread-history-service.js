const {makeThreadTitle, validateThreadTitle} = require("./thread-title-service");
const {userError} = require("./errors");

function toMessage(item) {
  if (item.type === "agentMessage") return {id: item.id, role: "assistant", text: item.text || "", createdAt: null};
  if (item.type !== "userMessage") return null;
  const text = (item.content || []).filter(input => input.type === "text").map(input => input.text || "").join("\n").trim();
  return text ? {id: item.id, role: "user", text, createdAt: null} : null;
}

class ThreadHistoryService {
  constructor({rpcProvider, registry, projectContextService}) { Object.assign(this, {rpcProvider, registry, projectContextService}); }
  rpc() { const rpc = this.rpcProvider(); if (!rpc) throw userError("app_server_stopped", "Codex App Server не запущен.", "Thread history needs an RPC connection."); return rpc; }
  projectPath() { return this.projectContextService.getContext().currentProjectDirectory || null; }
  codexWorkingDirectory() {
    const context = this.projectContextService.getContext();
    return context.codexWorkingDirectory || context.currentProjectDirectory || null;
  }
  async list({archived = false, cursor = null, searchTerm = null} = {}) {
    const projectPath = this.projectPath(); const codexWorkingDirectory = this.codexWorkingDirectory(); const registry = await this.registry.get(projectPath);
    // The bundled App Server distributed with the VS Code extension currently
    // reports its own threads as source "vscode". The app registry below is
    // therefore the authoritative filter for Visual Structure Canvas threads.
    const params = {cursor, limit: 30, sortKey: "recency_at", sortDirection: "desc", archived};
    // Include legacy project-root threads while scoping new threads to the
    // managed directory that owns AGENTS.md, .codex and repository skills.
    if (projectPath && codexWorkingDirectory && projectPath !== codexWorkingDirectory) {
      params.cwd = [projectPath, codexWorkingDirectory];
    } else if (codexWorkingDirectory || projectPath) {
      params.cwd = codexWorkingDirectory || projectPath;
    }
    if (searchTerm) params.searchTerm = searchTerm;
    const response = await this.rpc().request("thread/list", params);
    const registered = new Set(registry.threadIds);
    return {threads: (response.data || []).filter(thread => registered.has(thread.id)), nextCursor: response.nextCursor || null};
  }
  async read(threadId) { const response = await this.rpc().request("thread/read", {threadId, includeTurns: true}); return {thread: response.thread, messages: (response.thread.turns || []).flatMap(turn => (turn.items || []).map(toMessage).filter(Boolean))}; }
  async resume(threadId) {
    const params = {threadId};
    const cwd = this.codexWorkingDirectory();
    if (cwd) params.cwd = cwd;
    return this.rpc().request("thread/resume", params);
  }
  async setName(threadId, title) { const name = validateThreadTitle(title); await this.rpc().request("thread/name/set", {threadId, name}); return name; }
  async setInitialName(threadId, text) { const name = makeThreadTitle(text); await this.rpc().request("thread/name/set", {threadId, name}); return name; }
  async archive(threadId) { return this.rpc().request("thread/archive", {threadId}); }
  async unarchive(threadId) { return this.rpc().request("thread/unarchive", {threadId}); }
  async delete(threadId) { return this.rpc().request("thread/delete", {threadId}); }
}
module.exports = {ThreadHistoryService, toMessage};
