const {EventEmitter} = require("events");
const readline = require("readline");
const {userError, isAuthenticationRequiredMessage} = require("./errors");

class JsonlRpcClient extends EventEmitter {
  constructor(input, output, {defaultTimeoutMs}) {
    super();
    this.output = output;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.reader = readline.createInterface({input, crlfDelay: Infinity});
    this.reader.on("line", line => this.handleLine(line));
    this.reader.on("close", () => this.rejectAll(userError("process_stopped", "Codex остановлен.", "Codex App Server stdout closed.")));
  }

  send(message) {
    if (this.closed || !this.output.writable) throw Object.assign(userError("process_stopped", "Codex не запущен.", "Attempted to write to a closed App Server stream."),{rpcNotSent:true});
    this.output.write(`${JSON.stringify(message)}\n`);
  }

  notify(method, params) {
    this.send({method, params});
  }

  respond(id, result) { this.send({id, result}); }

  respondError(id, code, message) { this.send({id, error: {code, message}}); }

  request(method, params, timeoutMs = this.defaultTimeoutMs) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(userError("rpc_timeout", "Codex не ответил вовремя. Повторите действие.", `Timed out waiting for ${method}.`));
      }, timeoutMs);
      this.pending.set(id, {resolve, reject, timer, method});
      try {
        this.send({method, id, params});
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      const protocolError = userError("invalid_json", "Codex вернул некорректный ответ.", `Invalid JSON from App Server: ${error.message}`);
      this.emit("protocol-error", protocolError);
      return;
    }

    // JSON-RPC servers can issue requests of their own. They have both an id
    // and a method, whereas a response has an id and result/error only.
    if (Object.prototype.hasOwnProperty.call(message, "id") && message.method) {
      this.emit("server-request", message);
      return;
    }
    if (Object.prototype.hasOwnProperty.call(message, "id")) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) {
        const rpcMessage = message.error.message || "Unknown RPC error";
        const error=isAuthenticationRequiredMessage(rpcMessage)
          ? userError("authentication_required", "Войдите через ChatGPT, чтобы продолжить работу с Codex.", `${pending.method}: ${rpcMessage}`)
          : userError("rpc_error", "Codex не смог выполнить запрос.", `${pending.method}: ${rpcMessage}`);
        error.rpcRequestRejected=[-32600,-32601,-32602].includes(message.error.code)||error.code==="authentication_required";
        pending.reject(error);
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (message.method) this.emit("notification", message);
  }

  rejectAll(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  close(reason = userError("process_stopped", "Codex остановлен.", "RPC client closed.")) {
    if (this.closed) return;
    this.closed = true;
    this.reader.close();
    this.rejectAll(reason);
  }
}

module.exports = {JsonlRpcClient};
