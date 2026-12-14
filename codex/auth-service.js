const {userError} = require("./errors");

class CodexAuthService {
  constructor(rpc) {
    this.rpc = rpc;
  }

  async readAccount({refreshToken = false} = {}) {
    const result = await this.rpc.request("account/read", {refreshToken: Boolean(refreshToken)});
    return {account: result.account || null, authenticationRequired: Boolean(result.requiresOpenaiAuth)};
  }

  async startLogin() {
    const result = await this.rpc.request("account/login/start", {
      type: "chatgpt",
      codexStreamlinedLogin: true,
      appBrand: "codex"
    });
    if (result.type !== "chatgpt" || !result.authUrl) {
      throw userError("login_unsupported", "Вход через ChatGPT недоступен в этой версии Codex.", `Unexpected login response: ${JSON.stringify(result)}`);
    }
    return result;
  }
}

module.exports = {CodexAuthService};
