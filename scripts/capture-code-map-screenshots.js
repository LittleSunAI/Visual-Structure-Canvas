const path = require("path");
const fs = require("fs/promises");
const { _electron: electron } = require("playwright-core");

async function main() {
  const applicationRoot = path.resolve(__dirname, "..");
  const projectRoot = path.resolve(process.argv[2] || applicationRoot);
  const outputRoot = path.resolve(
    process.argv[3] || path.join(applicationRoot, "artifacts", "screenshots", "code-map")
  );
  await fs.mkdir(outputRoot, { recursive: true });

  const launchEnvironment = {
    ...process.env,
    VSC_UI_AUTOMATION: "1"
  };
  delete launchEnvironment.ELECTRON_RUN_AS_NODE;
  const electronApplication = await electron.launch({
    executablePath: require("electron"),
    args: [applicationRoot],
    cwd: applicationRoot,
    env: launchEnvironment
  });
  const page = await electronApplication.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  const rendererErrors = [];
  page.on("pageerror", error => rendererErrors.push(error.stack || error.message));

  try {
    await page.waitForFunction(() => Boolean(window.desktopAPI?.tasks?.connectProject));
    await page.evaluate(async selectedProject => {
      const result = await window.desktopAPI.tasks.connectProject(selectedProject);
      activeProjectPath = result.projectRoot;
      setWorkspaceView("code");
      await refreshCodeMapStatus();
      if (!codeMapDocument?.symbols?.length) await scanCodeMap();
      codeMapMode = "graph";
      applyCodeMapMode(false);
      renderCodeMapCanvas();
    }, projectRoot);
    await page.waitForSelector(".code-map-node[data-code-depth='0']", { timeout: 120000 });

    const graphResult = await page.evaluate(() => {
      state.canvas.zoom = 1;
      state.canvas.panX = 0;
      state.canvas.panY = 0;
      codeMapExpansionPolicy = "single-per-level";
      codeMapProjectionControl.value = "structure";
      codeMapProjection = "structure";
      codeMapCodeViewControl.value = "structure";
      codeMapCodeView = "structure";
      codeMapSignificanceControl.value = "primary";
      codeMapSignificanceFilter = "primary";
      codeMapColorModeControl.value = "role";
      codeMapColorMode = "role";
      codeMapExpandedByDepth = new Map([[0, "project"]]);
      codeMapExpandedIds = new Set(["project"]);
      codeMapFocusPath = ["project"];
      codeMapFocusTailCollapsed = false;
      renderCodeMapCanvas();
      updateTransform();
      return {
        files: codeMapDocument.files.length,
        symbols: codeMapDocument.symbols.length,
        edges: codeMapDocument.edges.length
      };
    });
    await page.waitForTimeout(250);

    // P0: РїСѓСЃС‚РѕРµ РЅР°Р¶Р°С‚РёРµ РЅР° РєР°СЂС‚Рµ РєРѕРґР° РЅРµ РґРѕР»Р¶РЅРѕ СЃС‚РёСЂР°С‚СЊ РєРѕРґРѕРІС‹Рµ РєР°РїСЃСѓР»С‹.
    // Р Р°РЅСЊС€Рµ РѕРЅРѕ Р·Р°РїСѓСЃРєР°Р»Рѕ СЂРµРЅРґРµСЂ РёРґРµР№РЅРѕР№ РєР°СЂС‚С‹ Рё РѕСЃС‚Р°РІР»СЏР»Рѕ РЅР° РїРѕР»РѕС‚РЅРµ С‚РѕР»СЊРєРѕ СЃРІСЏР·Рё.
    const nodesBeforeBlankClick = await page.locator(".code-map-node").evaluateAll(nodes => nodes.map(node => node.dataset.codeNodeId));
    const blankPoint = await page.evaluate(() => {
      const viewport = document.getElementById("viewport");
      const bounds = viewport?.getBoundingClientRect();
      if (!bounds) return null;
      for (const vertical of [0.82, 0.72, 0.62, 0.52]) {
        for (const horizontal of [0.88, 0.76, 0.64, 0.52, 0.4]) {
          const x = Math.round(bounds.left + bounds.width * horizontal);
          const y = Math.round(bounds.top + bounds.height * vertical);
          const target = document.elementFromPoint(x, y);
          if (target?.closest("#viewport") && !target.closest(".code-map-node,.code-map-view-filter,.codex-chat")) return { x, y };
        }
      }
      return null;
    });
    if (!blankPoint) throw new Error("Could not find a blank clickable point inside the code-map viewport.");
    await page.mouse.click(blankPoint.x, blankPoint.y);
    await page.waitForTimeout(120);
    const nodesAfterBlankClick = await page.locator(".code-map-node").evaluateAll(nodes => nodes.map(node => node.dataset.codeNodeId));
    if (nodesBeforeBlankClick.length === 0 || nodesBeforeBlankClick.length !== nodesAfterBlankClick.length || nodesBeforeBlankClick.some((id, index) => id !== nodesAfterBlankClick[index])) {
      throw new Error("A blank click changed the visible code-map capsules.");
    }

    const levelOne = page.locator(".code-map-node[data-code-depth='1'] [data-code-action='toggle']");
    const levelOneCount = await levelOne.count();
    let branchCheck = { levelOneCount, firstDescendants: 0, secondDescendants: 0, staleDescendants: 0 };
    if (levelOneCount > 1) {
      const firstNode = page.locator(".code-map-node[data-code-depth='1']").nth(0);
      const firstId = await firstNode.getAttribute("data-logical-node-id");
      // Карта — свободное полотно: узел может быть за видимой областью, хотя
      // его обработчик уже доступен. Вызываем тот же DOM-action без ложного
      // падения проверки из-за положения полотна.
      await firstNode.locator("[data-code-action='toggle']").evaluate(button => button.click());
      await page.waitForTimeout(200);
      const firstDescendants = await page.locator(`.code-map-node[data-code-depth='2'][data-code-parent-id="${firstId}"]`).count();

      const secondNode = page.locator(".code-map-node[data-code-depth='1']").nth(1);
      const secondId = await secondNode.getAttribute("data-logical-node-id");
      await secondNode.locator("[data-code-action='toggle']").evaluate(button => button.click());
      await page.waitForTimeout(200);
      const secondDescendants = await page.locator(`.code-map-node[data-code-depth='2'][data-code-parent-id="${secondId}"]`).count();
      const staleDescendants = await page.locator(`.code-map-node[data-code-depth='2'][data-code-parent-id="${firstId}"]`).count();
      branchCheck = { levelOneCount, firstDescendants, secondDescendants, staleDescendants };
    }
    await page.screenshot({
      path: path.join(outputRoot, "01-code-map-graph.png"),
      fullPage: false
    });

    await page.locator("#codeMapTabProject").click();
    await page.waitForSelector("#codeMapRightPanel:not([hidden])");
    await page.locator("#codeMapFileSearch").fill("Program.cs");
    const sourceFile = page.locator("[data-tree-file$='Program.cs']").first();
    if (await sourceFile.count()) {
      await sourceFile.dblclick();
    } else {
      // Эталонные проекты могут содержать .mjs, .ts, .py или .cs, а не только .js.
      // После неудачного точного поиска возвращаем полный список и открываем первый
      // реально индексированный файл, не привязываясь к языку тестового проекта.
      await page.locator("#codeMapFileSearch").fill("");
      // Проводник намеренно открывается со свёрнутыми папками. Раскрываем реальные
      // корневые папки кликами, как это сделал бы пользователь, пока не появится файл.
      for (let depth = 0; depth < 32 && await page.locator("[data-tree-file]").count() === 0; depth++) {
        const directory = page.locator("[data-tree-directory]").first();
        if (!await directory.count()) break;
        await directory.click();
      }
      await page.waitForSelector("[data-tree-file]");
      await page.locator("[data-tree-file]").first().dblclick();
    }
    await page.waitForSelector("#codeMapEditorWorkspace:not([hidden])");
    await page.waitForFunction(() => Boolean(codeMapActiveFile) && Boolean(codeMapEditorOriginal));
    await page.waitForSelector("#codeMapEditorMonaco:not([hidden]), #codeMapEditorFallback:not([hidden])");
    await page.waitForTimeout(1200);
    const editorResult = await page.evaluate(() => ({
      file: codeMapActiveFile,
      editor: codeMapMonacoEditor ? "monaco" : "fallback",
      dirty: codeMapEditorIsDirty,
      symbolsInFile: codeMapDocument.symbols.filter(symbol => symbol.filePath === codeMapActiveFile).length
    }));
    await page.screenshot({
      path: path.join(outputRoot, "02-code-map-files-editor.png"),
      fullPage: false
    });
    await page.locator("#codeMapEditorBack").click();
    await page.waitForFunction(() => document.getElementById("codeMapEditorWorkspace")?.hidden === true);
    await page.locator("#codeMapTabProject").click();
    await page.waitForTimeout(150);
    await page.screenshot({
      path: path.join(outputRoot, "03-code-map-project-tree.png"),
      fullPage: false
    });

    if (branchCheck.levelOneCount > 1 && branchCheck.staleDescendants !== 0) {
      throw new Error(`Single-branch mode left ${branchCheck.staleDescendants} stale descendants.`);
    }
    if (branchCheck.levelOneCount > 1 && (branchCheck.firstDescendants === 0 || branchCheck.secondDescendants === 0)) {
      throw new Error(`Single-branch mode did not render the selected descendants: ${JSON.stringify(branchCheck)}`);
    }
    if (!editorResult.file || editorResult.dirty) {
      throw new Error("The source editor did not open a clean indexed file.");
    }
    if (rendererErrors.length) {
      throw new Error(`Renderer errors:\n${rendererErrors.join("\n\n")}`);
    }

    const report = {
      projectRoot,
      outputRoot,
      graph: graphResult,
      blankClick: { nodeCount: nodesAfterBlankClick.length, preserved: true },
      branch: branchCheck,
      editor: editorResult,
      screenshots: [
        path.join(outputRoot, "01-code-map-graph.png"),
        path.join(outputRoot, "02-code-map-files-editor.png"),
        path.join(outputRoot, "03-code-map-project-tree.png")
      ]
    };
    await fs.writeFile(path.join(outputRoot, "smoke-report.json"), JSON.stringify(report, null, 2), "utf8");
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await electronApplication.close();
  }
}

main().catch(error => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
