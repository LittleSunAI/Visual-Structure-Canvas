class CodexThreadService {
  constructor({rpc, config}) {
    this.rpc = rpc;
    this.config = config;
  }

  start(policy, modelId = null) {
    const params = {
      sandbox: policy.threadSandbox,
      approvalPolicy: policy.approvalPolicy,
      // History uses server-side threads, so drafts alone are local while a
      // real thread is persisted after the user's first message.
      ephemeral: false,
      developerInstructions: policy.developerInstructions
    };
    if (modelId) params.model = modelId;
    if (policy.cwd) params.cwd = policy.cwd;
    return this.rpc.request("thread/start", params);
  }
}

module.exports = {CodexThreadService};
