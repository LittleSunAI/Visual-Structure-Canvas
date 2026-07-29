const {EventEmitter} = require("events");
const {CODEX_CONFIG} = require("./config");
const {createStatus} = require("./connection-state");
const {toCodexError, userError} = require("./errors");
const {JsonlRpcClient} = require("./jsonl-rpc-client");
const {CodexAuthService} = require("./auth-service");

class CodexConnectionService extends EventEmitter {
  constructor({processManager, openExternal, config = CODEX_CONFIG}) {
    super();
    this.processManager = processManager;
    this.openExternal = openExternal;
    this.config = config;
    this.rpc = null;
    this.auth = null;
    this.status = createStatus();
    this.activeTurn = null;
    this.testCompletion = null;
    this.readyPromise = null;
    this.processManager.on("exit", info => this.handleProcessExit(info));
    this.processManager.on("stderr", () => this.emit("log", {event: "Codex stderr received"}));
    this.processManager.on("log", entry => this.emit("log", entry));
  }

  getStatus() {
    return {...this.status, error: this.status.error ? {...this.status.error} : null};
  }

  updateStatus(phase, details = {}) {
    this.status = createStatus(phase, {...this.status, ...details, updatedAt: new Date().toISOString()});
    this.emit("status", this.getStatus());
    return this.status;
  }

  setError(error) {
    const normalized = toCodexError(error);
    return this.updateStatus(normalized.code === "not_installed" ? "not_installed" : "error", {
      error: {
        code: normalized.code,
        userMessage: normalized.userMessage,
        technicalMessage: normalized.technicalMessage,
        recoverable: normalized.recoverable
      }
    });
  }

  async ensureReady() {
    if (this.rpc) return;
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = this.startRpc();
    try {
      return await this.readyPromise;
    } finally {
      this.readyPromise = null;
    }
  }

  async startRpc() {
    this.updateStatus("starting", {error: null, response: null});
    const child = await this.processManager.start();
    this.rpc = new JsonlRpcClient(child.stdout, child.stdin, {defaultTimeoutMs: this.config.rpcTimeoutMs});
    this.rpc.on("notification", notification => this.handleNotification(notification));
    this.rpc.on("protocol-error", error => this.setError(error));
    await this.rpc.request("initialize", {
      clientInfo: {name: "visual_structure_canvas", title: "Visual Structure Canvas", version: "0.5.0"},
      capabilities: {experimentalApi: true, requestAttestation: false}
    }, this.config.startupTimeoutMs);
    this.rpc.notify("initialized", {});
    this.auth = new CodexAuthService(this.rpc);
    this.emit("rpc-ready", this.rpc);
    this.emit("log", {event: "RPC initialized"});
    this.updateStatus("running", {version: this.processManager.version, error: null});
  }

  getRpc() {
    if (!this.rpc) throw userError("app_server_stopped", "Codex App Server не запущен.", "Chat attempted to use an unavailable RPC client.");
    return this.rpc;
  }

  async ensureAuthenticated() {
    await this.ensureReady();
    const accountState = await this.auth.readAccount();
    this.emit("log", {event: "Account status received", authenticated: Boolean(accountState.account)});
    if (!accountState.account) {
      this.updateStatus("authentication_required", {error: null});
      throw userError("authentication_required", "Войдите через ChatGPT, чтобы отправлять сообщения Codex.", "Codex account is not authenticated.");
    }
    this.updateStatus("authenticated", {error: null});
    return accountState.account;
  }

  async checkConnection() {
    if (["checking", "starting", "authenticating", "testing", "stopping"].includes(this.status.phase)) return this.getStatus();
    this.updateStatus("checking", {error: null, response: null});
    try {
      await this.ensureAuthenticated();
      return await this.runTestRequest();
    } catch (error) {
      this.setError(error);
      return this.getStatus();
    }
  }

  async startLogin() {
    if (["checking", "starting", "authenticating", "testing", "stopping"].includes(this.status.phase)) return this.getStatus();
    try {
      await this.ensureReady();
      this.updateStatus("authenticating", {error: null});
      this.emit("log", {event: "Authentication requested"});
      const login = await this.auth.startLogin();
      try {
        await this.openExternal(login.authUrl);
      } catch (error) {
        throw userError("browser_not_open", "Не удалось открыть браузер для входа через ChatGPT.", error.message);
      }
      return this.getStatus();
    } catch (error) {
      this.setError(error);
      return this.getStatus();
    }
  }

  async runTestRequest() {
    this.updateStatus("testing", {response: null, error: null});
    try {
      const threadResult = await this.rpc.request("thread/start", {
        sandbox: this.config.allowedSandbox,
        approvalPolicy: this.config.allowedApprovalPolicy,
        ephemeral: true,
        developerInstructions: "This is a connection test. Answer the user message only. Do not inspect files, folders, environment, tools, skills, or run commands."
      });
      const threadId = threadResult.thread.id;
      const turnResult = await this.rpc.request("turn/start", {
        threadId,
        input: [{type: "text", text: this.config.testPrompt, text_elements: []}],
        approvalPolicy: this.config.allowedApprovalPolicy,
        sandboxPolicy: {type: "readOnly", networkAccess: false}
      });
      this.activeTurn = {threadId, turnId: turnResult.turn.id, response: ""};
      this.emit("log", {event: "Test request sent"});
      const response = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.testCompletion = null;
          reject(userError("test_timeout", "Тестовый запрос к Codex завершился по тайм-ауту.", "Timed out waiting for turn/completed."));
        }, this.config.rpcTimeoutMs);
        this.testCompletion = {resolve, reject, timer};
      });
      this.emit("log", {event: "Test response received"});
      this.updateStatus("connected", {response, error: null});
      this.activeTurn = null;
      return this.getStatus();
    } catch (error) {
      this.activeTurn = null;
      this.setError(error);
      return this.getStatus();
    }
  }

  handleNotification(notification) {
    const {method, params = {}} = notification;
    if (method === "item/agentMessage/delta" && this.activeTurn && params.turnId === this.activeTurn.turnId) {
      this.activeTurn.response += params.delta || "";
      return;
    }
    if (method === "turn/completed" && this.activeTurn && params.turn?.id === this.activeTurn.turnId) {
      const completion = this.testCompletion;
      this.testCompletion = null;
      if (!completion) return;
      clearTimeout(completion.timer);
      if (params.turn.status === "completed") completion.resolve(this.activeTurn.response.trim());
      else completion.reject(userError("test_failed", "Тестовый запрос к Codex завершился ошибкой.", params.turn.error?.message || `Turn ended with ${params.turn.status}.`));
      return;
    }
    if (method === "account/login/completed") {
      this.handleLoginCompleted(params);
    }
  }

  async handleLoginCompleted({success, error}) {
    if (!success) {
      this.setError(userError("authentication_cancelled", "Вход через ChatGPT не завершён.", error || "Login was cancelled."));
      return;
    }
    try {
      const accountState = await this.auth.readAccount();
      if (!accountState.account) throw userError("authentication_required", "Не удалось подтвердить вход через ChatGPT.", "Login completed without an account.");
      this.emit("log", {event: "Authentication completed"});
      this.updateStatus("authenticated", {error: null});
    } catch (loginError) {
      this.setError(loginError);
    }
  }

  async stop() {
    this.updateStatus("stopping", {error: null});
    const activeTurn = this.activeTurn;
    if (activeTurn && this.rpc) {
      try {
        await this.rpc.request("turn/interrupt", {threadId: activeTurn.threadId, turnId: activeTurn.turnId}, this.config.shutdownTimeoutMs);
      } catch (error) {
        this.emit("log", {event: "Codex turn interrupt failed", message: error.message});
      }
    }
    if (this.testCompletion) {
      clearTimeout(this.testCompletion.timer);
      this.testCompletion.reject(userError("application_closing", "Приложение закрывается.", "Cancelled while shutting down."));
      this.testCompletion = null;
    }
    this.rpc?.close(userError("application_closing", "Приложение закрывается.", "Connection service stopped."));
    this.rpc = null;
    this.auth = null;
    await this.processManager.stop();
    this.updateStatus("idle", {response: null, error: null});
  }

  handleProcessExit({code, signal, wasStopping}) {
    this.rpc?.close(userError("process_stopped", "Codex остановлен.", `App Server exited with code ${code}, signal ${signal}.`));
    this.rpc = null;
    this.auth = null;
    if (!wasStopping && this.status.phase !== "not_installed") {
      this.setError(userError("process_exited", "Codex завершился раньше времени.", `App Server exited with code ${code}, signal ${signal}.`));
    }
  }
}

module.exports = {CodexConnectionService};
