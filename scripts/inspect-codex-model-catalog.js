const path = require("path");
const { _electron: electron } = require("playwright-core");

async function main() {
  const root = path.resolve(__dirname, "..");
  const env = {...process.env, VSC_UI_AUTOMATION: "1"};
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({executablePath: require("electron"), args: [root], cwd: root, env});
  const page = await app.firstWindow();
  try {
    await page.waitForFunction(() => Boolean(window.desktopAPI?.codex?.loadModels));
    const state = await page.evaluate(async () => {
      const loaded = await window.desktopAPI.codex.loadModels();
      return {
        selectedModelId: loaded.modelCatalog?.selectedModelId || null,
        selectedReasoningEffort: loaded.modelCatalog?.selectedReasoningEffort || null,
        models: (loaded.modelCatalog?.models || []).map(model => ({id:model.id, displayName:model.displayName || model.name || null, reasoningEfforts:model.reasoningEfforts || model.supportedReasoningEfforts || []}))
      };
    });
    process.stdout.write(`${JSON.stringify(state, null, 2)}\n`);
  } finally {
    await app.close();
  }
}

main().catch(error => { process.stderr.write(`${error.stack || error.message}\n`); process.exitCode = 1; });
