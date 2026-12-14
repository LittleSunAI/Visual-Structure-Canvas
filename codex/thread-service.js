class CodexThreadService {
  constructor({rpc, config}) {
    this.rpc = rpc;
    this.config = config;
  }

  start(policy, modelId = null, options = {}) {
    const params = {
      approvalPolicy: policy.approvalPolicy,
      // History uses server-side threads, so drafts alone are local while a
      // real thread is persisted after the user's first message.
      ephemeral: false,
      developerInstructions: options.developerInstructions || policy.developerInstructions
    };
    if (!policy.permissionProfileId) params.sandbox = policy.threadSandbox;
    else params.permissions = policy.permissionProfileId;
    if (Array.isArray(options.dynamicTools)) params.dynamicTools = options.dynamicTools;
    if (options.config && typeof options.config === "object") params.config = options.config;
    if (modelId) params.model = modelId;
    if (policy.cwd) params.cwd = policy.cwd;
    if (Array.isArray(policy.permissionRuntimeWorkspaceRoots) && policy.permissionRuntimeWorkspaceRoots.length) params.runtimeWorkspaceRoots = [...policy.permissionRuntimeWorkspaceRoots];
    return this.rpc.request("thread/start", params, this.config?.threadStartTimeoutMs);
  }
}

module.exports = {CodexThreadService};
