const {EventEmitter} = require("events");
const {CODEX_CONFIG} = require("./config");
const {createStatus} = require("./connection-state");
const {toCodexError, userError} = require("./errors");
const {JsonlRpcClient} = require("./jsonl-rpc-client");
const {CodexAuthService} = require("./auth-service");

const DEFAULT_AUTHENTICATION_RETRY_DELAYS_MS = Object.freeze([0, 200, 600, 1_200]);

const wait = delayMs => delayMs > 0
  ? new Promise(resolve => setTimeout(resolve, delayMs))
  : Promise.resolve();

class CodexConnectionService extends EventEmitter {
  constructor({processManager, openExternal, config = CODEX_CONFIG}) {
    super();
    this.processManager = processManager;
    this.openExternal = openExternal;
    this.config = config;
    this.rpc = null;
    this.auth = null;
    this.rpcProcessPid = null;
    this.status = createStatus();
    this.activeTurn = null;
    this.testCompletion = null;
    this.readyPromise = null;
    this.reconnectPromise = null;
    this.authenticationPromise = null;
    this.authenticatedAccount = null;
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
    const phase = normalized.code === "not_installed"
      ? "not_installed"
      : normalized.code === "authentication_required" ? "authentication_required" : "error";
    return this.updateStatus(phase, {
      error: {
        code: normalized.code,
        userMessage: normalized.userMessage,
        technicalMessage: normalized.technicalMessage,
        recoverable: normalized.recoverable
      }
    });
  }

  async ensureReady() {
    if (this.readyPromise) return this.readyPromise;
    if (this.rpc && this.auth && this.status.phase !== "error") return;
    this.readyPromise = this.startRpcWithFallback();
    try {
      return await this.readyPromise;
    } finally {
      this.readyPromise = null;
    }
  }

  // A live child process is not sufficient evidence that its JSON-RPC stream is
  // usable: a request can time out while the process remains resident.  Give
  // callers a bounded way to replace that stale stream without shutting down
  // the Canvas application itself.
  async reconnect() {
    if (this.reconnectPromise) return this.reconnectPromise;
    const operation = this.startRpcWithFallback();
    this.reconnectPromise = operation;
    this.readyPromise = operation;
    try {
      return await operation;
    } finally {
      if (this.reconnectPromise === operation) this.reconnectPromise = null;
      if (this.readyPromise === operation) this.readyPromise = null;
    }
  }

  async startRpcWithFallback() {
    const browserMcp = this.processManager.browserMcpEnabled !== false;
    try {
      return await this.startRpc({browserMcp});
    } catch (error) {
      const retryWithoutMcp = browserMcp && ["rpc_timeout", "process_start_timeout"].includes(error?.code);
      if (!retryWithoutMcp) {
        this.setError(error);
        throw error;
      }
      this.processManager.disableBrowserMcpForSession?.();
      this.emit("log", {event: "Retrying Codex without browser MCP", reason: error.code});
      try {
        return await this.startRpc({browserMcp:false});
      } catch (retryError) {
        this.setError(retryError);
        throw retryError;
      }
    }
  }

  async startRpc({browserMcp = true} = {}) {
    if (this.rpc || this.auth || this.rpcProcessPid || this.processManager.process) {
      this.rpc?.close(userError("rpc_restarting", "Codex переподключается.", "Discarding a stale App Server session before initialize."));
      this.rpc = null;
      this.auth = null;
      this.authenticationPromise = null;
      this.authenticatedAccount = null;
      this.rpcProcessPid = null;
      await this.processManager.stop();
    }
    this.updateStatus("starting", {error: null, response: null});
    const child = await this.processManager.start({browserMcp});
    this.rpcProcessPid = child.pid || null;
    const rpc = new JsonlRpcClient(child.stdout, child.stdin, {defaultTimeoutMs: this.config.rpcTimeoutMs});
    rpc.on("notification", notification => this.handleNotification(notification));
    rpc.on("protocol-error", error => this.setError(error));
    try {
      await rpc.request("initialize", {
        clientInfo: {name: "visual_structure_canvas", title: "Visual Structure Canvas", version: "0.5.0"},
        capabilities: {experimentalApi: true, requestAttestation: false}
      }, this.config.startupTimeoutMs);
      rpc.notify("initialized", {});
      const auth = new CodexAuthService(rpc);
      this.rpc = rpc;
      this.auth = auth;
      this.emit("rpc-ready", rpc);
      this.emit("log", {event: "RPC initialized"});
      this.updateStatus("running", {version: this.processManager.version, error: null});
    } catch (error) {
      rpc.close(error);
      if (this.rpc === rpc) this.rpc = null;
      if (this.auth?.rpc === rpc) this.auth = null;
      this.rpcProcessPid = null;
      await this.processManager.stop();
      throw error;
    }
  }

  getRpc() {
    if (!this.rpc) throw userError("app_server_stopped", "Codex App Server не запущен.", "Chat attempted to use an unavailable RPC client.");
    return this.rpc;
  }

  async ensureAuthenticated({forceRefresh = false} = {}) {
    if (this.authenticationPromise) return this.authenticationPromise;
    if (forceRefresh) this.authenticatedAccount = null;
    const authenticationPromise = this.probeAuthentication();
    this.authenticationPromise = authenticationPromise;
    try {
      return await authenticationPromise;
    } finally {
      if (this.authenticationPromise === authenticationPromise) this.authenticationPromise = null;
    }
  }

  async probeAuthentication() {
    await this.ensureReady();
    const auth = this.auth;
    if (!auth) throw userError("app_server_stopped", "Codex App Server не запущен.", "Authentication service is unavailable.");
    if (this.authenticatedAccount) return this.authenticatedAccount;
    const configuredDelays = this.config.authenticationRetryDelaysMs;
    const delays = Array.isArray(configuredDelays) && configuredDelays.length
      ? configuredDelays.map(delay => Math.max(0, Number(delay) || 0))
      : DEFAULT_AUTHENTICATION_RETRY_DELAYS_MS;
    for (let index = 0; index < delays.length; index += 1) {
      await wait(delays[index]);
      if (this.auth !== auth) throw userError("app_server_stopped", "Codex App Server не запущен.", "Authentication service changed while checking the account.");
      const accountState = await auth.readAccount({refreshToken:false});
      const authenticated = Boolean(accountState?.account);
      this.emit("log", {event: "Account status received", authenticated, attempt: index + 1, attempts: delays.length});
      if (authenticated) {
        this.authenticatedAccount = accountState.account;
        this.updateStatus("authenticated", {error: null});
        return accountState.account;
      }
    }
    this.updateStatus("authentication_required", {error: null});
    throw userError("authentication_required", "Войдите через ChatGPT, чтобы отправлять сообщения Codex.", "Codex account is not authenticated after bounded startup retries.");
  }

  async checkConnection() {
    if (["checking", "starting", "authenticating", "testing", "stopping"].includes(this.status.phase)) return this.getStatus();
    this.updateStatus("checking", {error: null, response: null});
    try {
      await this.ensureReady();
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
    if (method === "account/updated") {
      if (params.authMode) {
        this.authenticatedAccount = this.authenticatedAccount || {type:params.authMode};
        this.updateStatus("authenticated", {error:null});
      } else {
        this.authenticatedAccount = null;
        this.updateStatus("authentication_required", {error:null});
      }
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
    this.authenticatedAccount = {type:"chatgpt"};
    this.emit("log", {event: "Authentication completed"});
    this.updateStatus("authenticated", {error:null});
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
    this.authenticationPromise = null;
    this.authenticatedAccount = null;
    this.rpcProcessPid = null;
    await this.processManager.stop();
    this.updateStatus("idle", {response: null, error: null});
  }

  handleProcessExit({code, signal, wasStopping, pid}) {
    if (pid && this.rpcProcessPid && pid !== this.rpcProcessPid) return;
    this.rpc?.close(userError("process_stopped", "Codex остановлен.", `App Server exited with code ${code}, signal ${signal}.`));
    this.rpc = null;
    this.auth = null;
    this.authenticationPromise = null;
    this.authenticatedAccount = null;
    this.rpcProcessPid = null;
    if (!wasStopping && this.status.phase !== "not_installed") {
      this.setError(userError("process_exited", "Codex завершился раньше времени.", `App Server exited with code ${code}, signal ${signal}.`));
    }
  }
}

module.exports = {CodexConnectionService};
