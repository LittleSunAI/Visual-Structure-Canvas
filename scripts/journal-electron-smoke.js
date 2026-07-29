"use strict";

const path = require("path");
const fs = require("fs/promises");
const { _electron: electron } = require("playwright-core");

async function exists(file) { try { await fs.access(file); return true; } catch (_) { return false; } }
async function waitFor(check, message, timeout = 12000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(message);
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const projectRoot = path.join(root, "artifacts", "journal-smoke-project");
  await fs.rm(projectRoot, {recursive: true, force: true});
  await fs.mkdir(path.join(projectRoot, "src"), {recursive: true});
  await fs.writeFile(path.join(projectRoot, "src", "math.js"), "export function sum(left, right) { return left + right; }\n", "utf8");
  const env = {...process.env, VSC_UI_AUTOMATION: "1"};
  delete env.ELECTRON_RUN_AS_NODE;
  const packagedExecutable = process.env.VSC_JOURNAL_EXECUTABLE || "";
  const application = await electron.launch({executablePath: packagedExecutable || require("electron"), args: packagedExecutable ? [] : [root], cwd: packagedExecutable ? path.dirname(packagedExecutable) : root, env});
  const page = await application.firstWindow();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.waitForFunction(() => Boolean(window.desktopAPI?.journal && window.desktopAPI?.tasks?.connectProject));
    const result = await page.evaluate(async rootPath => {
      const project = await window.desktopAPI.tasks.connectProject(rootPath);
      await window.desktopAPI.journal.clearMemory();
      await window.desktopAPI.journal.updateSettings({enabled: true, persistToFile: true, level: "diagnostic"});
      const recorded = await window.desktopAPI.journal.record({level: "work", category: "system", action: "smoke-record", message: "Живой smoke-тест журнала."});
      const afterPersistent = await window.desktopAPI.journal.get();
      await window.desktopAPI.journal.updateSettings({persistToFile: false});
      const transient = await window.desktopAPI.journal.record({level: "diagnostic", category: "ui", action: "transient", message: "Только память."});
      await window.desktopAPI.journal.updateSettings({enabled: false});
      const blocked = await window.desktopAPI.journal.record({level: "error", category: "system", action: "blocked", message: "Не должно быть записано."});
      await window.desktopAPI.journal.updateSettings({enabled: true, persistToFile: true, level: "work"});
      return {projectRoot: project.projectRoot, recorded, transient, blocked, afterPersistent, final: await window.desktopAPI.journal.get(), entries: await window.desktopAPI.journal.list({projectRoot: project.projectRoot, limit: 30})};
    }, projectRoot);
    const userDataPath = await application.evaluate(({app}) => app.getPath("userData"));
    const logDirectory = path.join(userDataPath, "journal", "logs");
    await waitFor(async () => (await exists(logDirectory)) && (await fs.readdir(logDirectory)).some(name => name.endsWith(".jsonl")), "Application journal JSONL file was not created.");
    const files = (await fs.readdir(logDirectory)).filter(name => name.endsWith(".jsonl"));
    const persisted = await fs.readFile(path.join(logDirectory, files[0]), "utf8");
    if (!result.recorded || !result.transient || result.blocked !== null) throw new Error("Journal master and persistence switches did not return expected values.");
    if (!persisted.includes("smoke-record")) throw new Error("Persisted work event was not written to the application journal.");
    if (persisted.includes("transient")) throw new Error("Event was written to file while file persistence was disabled.");
    if (result.entries.some(entry => entry.action === "blocked")) throw new Error("Master-disabled event was retained in memory.");

    await page.evaluate(async rootPath => {
      await openProject(rootPath);
      if (workspaceView !== "code") await openCodeMapView();
    }, projectRoot);
    await page.waitForFunction(() => document.getElementById("appShell")?.classList.contains("code-map-mode"));
    const leftDiagnostics = await page.locator("#codeMapDiagnosticsHeading,#codeMapRunDiagnostics,#codeMapDiagnosticChecks").count();
    if (leftDiagnostics !== 0) throw new Error("Diagnostics still occupy the left code-map panel.");
    await page.locator("#openJournal").click();
    await waitFor(async () => (await application.windows()).length >= 2, "The Journal toolbar button did not open a separate window.", 5000);
    let journalPage = null;
    for (const candidate of await application.windows()) {
      if (candidate !== page && /Журнал|Journal/.test(await candidate.title())) { journalPage = candidate; break; }
    }
    if (!journalPage) throw new Error("The separate Journal window was not found.");
    const windowState = await application.evaluate(({BrowserWindow}) => {
      const journal = BrowserWindow.getAllWindows().find(window => /Журнал|Journal/.test(window.getTitle()));
      return journal ? {movable: journal.isMovable(), resizable: journal.isResizable(), modal: journal.isModal(), hasParent: Boolean(journal.getParentWindow())} : null;
    });
    if (!windowState || !windowState.movable || !windowState.resizable || windowState.modal || windowState.hasParent) throw new Error("The Journal window is not a freely movable independent window.");
    journalPage.on("pageerror", error => errors.push(error.message));
    await journalPage.waitForSelector("#list .entry");
    const ui = await journalPage.evaluate(() => ({
      enabled: document.getElementById("enabled").checked,
      persist: document.getElementById("persist").checked,
      level: document.getElementById("level").value,
      entries: document.querySelectorAll("#list .entry").length,
      independent: document.body.textContent.includes("Окно независимое")
    }));
    if (!ui.enabled || !ui.persist || ui.level !== "work" || ui.entries < 1 || !ui.independent) throw new Error("Journal window did not reflect actual settings and entries.");
    await journalPage.locator("#runDiagnostics").click();
    await waitFor(() => journalPage.locator("#runDiagnostics").evaluate(button => !button.disabled), "Code-map diagnostics did not finish from the Journal window.", 30000);
    const diagnostics = await journalPage.evaluate(() => ({
      results: [...document.querySelectorAll("#diagnosticResults .diagnostic-result")].map(item => ({text:item.textContent,pass:item.classList.contains("pass"),fail:item.classList.contains("fail")})),
      summary: document.getElementById("diagnosticsSummary").textContent
    }));
    if (diagnostics.results.length !== 5 || diagnostics.results.some(result => !result.pass) || !diagnostics.summary.includes("5 пройдено")) {
      throw new Error(`Journal diagnostics did not complete successfully: ${JSON.stringify(diagnostics)}`);
    }
    await journalPage.locator(".entry[data-has-details='true']").first().click();
    await waitFor(() => journalPage.locator(".entry[data-has-details='true']").first().evaluate(node => node.classList.contains("is-expanded")), "Journal entry details did not open.");
    await journalPage.locator("#refresh").click();
    await waitFor(() => journalPage.locator(".entry[data-has-details='true']").first().evaluate(node => node.classList.contains("is-expanded")), "Opened journal details were lost after refresh.");
    await journalPage.locator("#level").selectOption("diagnostic");
    await waitFor(() => page.evaluate(() => window.desktopAPI.journal.get().then(value => value.settings.level === "diagnostic")), "Journal level did not update through the separate window.");
    await page.waitForTimeout(160);
    for (let index = 0; index < 4; index++) {
      await page.locator(index % 2 ? "#ideaMapView" : "#codeMapView").click();
      await page.waitForTimeout(45);
    }
    await page.keyboard.press("Escape");
    await journalPage.locator("#testRecord").click();
    await waitFor(() => page.evaluate(rootPath => window.desktopAPI.journal.list({projectRoot:rootPath,level:"diagnostic",limit:100}).then(entries => entries.length >= 4), projectRoot), "Full diagnostic mode did not collect a dense stream of UI events.");
    await waitFor(async () => (await fs.readFile(path.join(logDirectory, files[0]), "utf8")).includes('"diagnostic"'), "Diagnostic events were not persisted into the application journal file.");
    await journalPage.locator("#persist").uncheck();
    await waitFor(() => page.evaluate(() => window.desktopAPI.journal.get().then(value => value.settings.persistToFile === false)), "File persistence did not update through the separate window.");
    await journalPage.locator("#persist").check();
    await journalPage.locator("#level").selectOption("work");
    await journalPage.locator("#enabled").uncheck();
    await waitFor(() => page.evaluate(() => window.desktopAPI.journal.get().then(value => value.settings.enabled === false)), "Master journal switch did not update through the separate window.");
    await journalPage.locator("#enabled").check();
    await journalPage.locator("#filterCategory").selectOption("ui");
    await journalPage.waitForSelector("#list .entry");
    await journalPage.locator("#filterCategory").selectOption("");
    await page.locator("#codeMapView").click();
    await page.waitForTimeout(120);
    const mainStillUsable = await page.evaluate(() => document.getElementById("appShell")?.classList.contains("code-map-mode"));
    if (!mainStillUsable) throw new Error("The main application was blocked while the Journal window was open.");
    await page.evaluate(() => window.desktopAPI.journal.record({level:"work",category:"system",action:"clear-check",message:"Проверка очистки сессии."}));
    await journalPage.waitForSelector("#list .entry");
    await journalPage.locator("#clear").click();
    await waitFor(() => page.evaluate(() => window.desktopAPI.journal.get().then(value => value.total === 0)), "The Journal window did not clear the in-memory session.");
    const screenshotDirectory = path.join(root, "artifacts", "screenshots", "journal");
    await fs.mkdir(screenshotDirectory, {recursive: true});
    const screenshot = path.join(screenshotDirectory, "journal-window.png");
    await journalPage.screenshot({path: screenshot, fullPage: false});
    if (errors.length) throw new Error(`Renderer errors:\n${errors.join("\n")}`);
    const finalPersisted = await fs.readFile(path.join(logDirectory, files[0]), "utf8");
    const report = {projectRoot, files, persistedBytes: Buffer.byteLength(finalPersisted), diagnosticEntries: (await page.evaluate(rootPath => window.desktopAPI.journal.list({projectRoot:rootPath,level:"diagnostic",limit:100}), projectRoot)).length, diagnostics, result: {settings: result.final.settings, total: result.final.total}, windowState, ui, screenshot};
    await fs.writeFile(path.join(projectRoot, "journal-smoke-report.json"), JSON.stringify(report, null, 2), "utf8");
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await application.close();
  }
}

main().catch(error => { process.stderr.write(`${error.stack || error.message}\n`); process.exitCode = 1; });
