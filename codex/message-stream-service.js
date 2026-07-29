const {EventEmitter} = require("events");
const {userError} = require("./errors");

class MessageStreamService extends EventEmitter {
  constructor({rpc, timeoutMs}) {
    super();
    this.rpc = rpc;
    this.timeoutMs = timeoutMs;
    this.active = null;
    this.lastUsage = null;
  }

  normalizeUsage(value) {
    const source = value?.usage || value?.tokenUsage || value?.tokens || value;
    if (!source || typeof source !== "object") return null;
    const number = (...keys) => {
      for (const key of keys) {
        const candidate = Number(source[key]);
        if (Number.isFinite(candidate) && candidate >= 0) return candidate;
      }
      return null;
    };
    const inputTokens = number("inputTokens", "input_tokens", "promptTokens", "prompt_tokens");
    const outputTokens = number("outputTokens", "output_tokens", "completionTokens", "completion_tokens");
    const totalTokens = number("totalTokens", "total_tokens") ?? (inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null);
    if (inputTokens === null && outputTokens === null && totalTokens === null) return null;
    return {inputTokens, outputTokens, totalTokens};
  }

  async start(params) {
    const turnResult = await this.rpc.request("turn/start", params);
    const {threadId} = params;
    const turnId = turnResult.turn.id;
    const completion = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.active = null;
        reject(userError("turn_timeout", "Codex не завершил ответ вовремя.", `Timed out waiting for turn ${turnId}.`));
      }, this.timeoutMs);
      this.active = {threadId, turnId, text: "", resolve, reject, timer};
    });
    return {threadId, turnId, completion};
  }

  handleNotification({method, params = {}}) {
    if (!this.active || params.turnId !== this.active.turnId && params.turn?.id !== this.active.turnId) return;
    const usage = this.normalizeUsage(params.turn?.usage || params.usage || params.tokenUsage);
    if (usage) this.lastUsage = usage;
    if (method === "item/agentMessage/delta") {
      const delta = String(params.delta || "");
      this.active.text += delta;
      this.emit("delta", {turnId: this.active.turnId, text: this.active.text});
      return;
    }
    if (method !== "turn/completed") return;
    const active = this.active;
    this.active = null;
    clearTimeout(active.timer);
    this.lastUsage = this.normalizeUsage(params.turn?.usage || params.usage || params.tokenUsage) || this.lastUsage;
    if (params.turn.status !== "completed") {
      active.reject(userError("turn_failed", "Ответ Codex был прерван или завершился ошибкой.", params.turn.error?.message || `Turn ended with ${params.turn.status}.`));
      return;
    }
    const finalText = active.text.trim() || (params.turn.items || [])
      .filter(item => item.type === "agentMessage")
      .map(item => item.text)
      .join("\n")
      .trim();
    active.resolve(finalText);
  }

  async interrupt() {
    if (!this.active) return false;
    const {threadId, turnId} = this.active;
    await this.rpc.request("turn/interrupt", {threadId, turnId});
    return true;
  }

  cancel(error) {
    if (!this.active) return;
    const active = this.active;
    this.active = null;
    clearTimeout(active.timer);
    active.reject(error);
  }
}

module.exports = {MessageStreamService};
