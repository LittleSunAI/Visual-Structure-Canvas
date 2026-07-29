const fs = require("fs/promises");
const path = require("path");
const {CodexProcessManager} = require("../codex/process-manager");
const {CodexConnectionService} = require("../codex/connection-service");
const {CODEX_CONFIG} = require("../codex/config");

const systemRoot = path.resolve(process.argv[2] || process.env.VSC_CODEX_SYSTEM_ROOT || "");
const productRoot = path.dirname(systemRoot);
const config = {...CODEX_CONFIG, rpcTimeoutMs: 180_000};

function waitForTurn(rpc, threadId, turnId) {
  return new Promise((resolve, reject) => {
    let text = "";
    const timer = setTimeout(() => finish(new Error("Timed out waiting for the verification turn.")), config.rpcTimeoutMs);
    const onNotification = notification => {
      const params = notification.params || {};
      if (notification.method === "item/agentMessage/delta" && params.turnId === turnId) text += params.delta || "";
      if (notification.method !== "turn/completed" || params.turn?.id !== turnId) return;
      if (params.turn.status === "completed") finish(null, text.trim());
      else finish(new Error(params.turn.error?.message || `Turn ended with ${params.turn.status}.`));
    };
    const finish = (error, result) => {
      clearTimeout(timer);
      rpc.off("notification", onNotification);
      if (error) reject(error);
      else resolve(result);
    };
    rpc.on("notification", onNotification);
  });
}

async function main() {
  const info = await fs.stat(systemRoot);
  if (!info.isDirectory()) throw new Error(`System directory does not exist: ${systemRoot}`);

  const processManager = new CodexProcessManager({workingDirectory: systemRoot, config});
  const connection = new CodexConnectionService({
    processManager,
    config,
    openExternal: async () => {}
  });

  try {
    const account = await connection.ensureAuthenticated();
    const rpc = connection.getRpc();
    const skills = await rpc.request("skills/list", {cwds: [systemRoot], forceReload: true});
    const configResult = await rpc.request("config/read", {cwd: systemRoot, includeLayers: true});
    const started = await rpc.request("thread/start", {
      cwd: systemRoot,
      sandbox: "read-only",
      approvalPolicy: "never",
      ephemeral: true,
      developerInstructions: [
        `The selected product project root is ${productRoot}.`,
        `The managed Codex control plane and current working directory is ${systemRoot}.`,
        "Use the applicable AGENTS.md and repository skills normally.",
        "This is a read-only verification. Do not change any file."
      ].join("\n")
    });
    const thread = started.thread;
    const turnStarted = await rpc.request("turn/start", {
      threadId: thread.id,
      input: [{
        type: "text",
        text: [
          "Verify the current managed Codex project without modifying files.",
          "Read VERSION.txt and agent-system.config.json, and inspect .agents/skills plus .codex/agents.",
          "Reply with one short line in this exact shape:",
          "NATIVE_CODEX_OK version=<value> skills=<number> agents=<number> product_root=<absolute parent project path>"
        ].join("\n"),
        text_elements: []
      }],
      approvalPolicy: "never",
      sandboxPolicy: {type: "readOnly", networkAccess: false}
    });
    const completion = waitForTurn(rpc, thread.id, turnStarted.turn.id);
    const response = await completion;
    const skillEntries = skills?.data || skills?.skills || [];
    const cwdEntry = Array.isArray(skillEntries)
      ? skillEntries.find(item => path.resolve(item.cwd || item.path || systemRoot) === systemRoot)
      : null;
    const skillCount = Array.isArray(cwdEntry?.skills)
      ? cwdEntry.skills.length
      : Array.isArray(skillEntries) ? skillEntries.length : null;

    console.log(JSON.stringify({
      authenticated: Boolean(account),
      accountType: account?.type || account?.planType || null,
      codexVersion: processManager.version,
      requestedCwd: systemRoot,
      threadCwd: thread.cwd || null,
      threadModel: thread.model || null,
      skillCount,
      configModel: configResult?.config?.model || configResult?.model || null,
      response
    }, null, 2));
  } finally {
    await connection.stop();
  }
}

main().catch(error => {
  console.error(error.stack || error.message || String(error));
  process.exitCode = 1;
});
