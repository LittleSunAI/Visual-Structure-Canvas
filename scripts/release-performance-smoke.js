const path = require("path");
const fs = require("fs/promises");
const {performance} = require("perf_hooks");
const {_electron: electron} = require("playwright-core");
const {CodeMapService} = require("../code-map-service");

function stamp() { return new Date().toISOString().replace(/[:.]/g, "-"); }

async function measureScanner(artifactRoot) {
  const projectRoot = path.join(artifactRoot, "scan-project");
  const sourceRoot = path.join(projectRoot, "src");
  await fs.mkdir(sourceRoot, {recursive: true});
  await Promise.all(Array.from({length: 1000}, (_, fileIndex) => {
    const functions = Array.from({length: 10}, (_, functionIndex) =>
      `export function feature${fileIndex}_${functionIndex}(value){ return value + ${functionIndex}; }`
    ).join("\n");
    return fs.writeFile(path.join(sourceRoot, `module-${String(fileIndex).padStart(4, "0")}.mjs`), functions, "utf8");
  }));
  const service = new CodeMapService();
  let maximumEventLoopDelayMs = 0;
  let previousTick = performance.now();
  const timer = setInterval(() => {
    const current = performance.now();
    maximumEventLoopDelayMs = Math.max(maximumEventLoopDelayMs, current - previousTick - 10);
    previousTick = current;
  }, 10);
  const started = performance.now();
  const index = await service.scan(projectRoot);
  const elapsedMs = Math.round(performance.now() - started);
  clearInterval(timer);
  return {
    elapsedMs,
    maximumEventLoopDelayMs: Math.round(maximumEventLoopDelayMs),
    files: index.files.length,
    symbols: index.symbols.length,
    diagnostics: index.diagnostics.length
  };
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const artifactRoot = path.join(root, "artifacts", "release-performance", stamp());
  const userData = path.join(artifactRoot, "user-data");
  await fs.mkdir(userData, {recursive: true});
  const scanner = await measureScanner(artifactRoot);
  const env = {...process.env, VSC_UI_AUTOMATION: "1", VSC_TEST_USER_DATA: userData};
  delete env.ELECTRON_RUN_AS_NODE;
  const launchStarted = performance.now();
  const application = await electron.launch({executablePath: require("electron"), args: [root], cwd: root, env});
  const page = await application.firstWindow();
  const errors = [];
  page.on("pageerror", error => errors.push(error.stack || error.message));
  try {
    await page.waitForFunction(() => Boolean(window.desktopAPI) && typeof renderNodes === "function");
    const readyMs = Math.round(performance.now() - launchStarted);
    const renderer = await page.evaluate(async () => {
      const buildState = count => {
        const columns = 25;
        const nodes = Array.from({length: count}, (_, index) => ({
          id: `perf-node-${index}`,
          title: index % 17 === 0 ? `Long release performance capsule title ${index} with details` : `Capsule ${index}`,
          category: index % 3 ? "Release" : "Architecture",
          type: index % 5 ? "text" : "core",
          description: `Performance fixture ${index}`,
          details: [], attachments: [], expanded: false,
          x: 30 + (index % columns) * 355,
          y: 30 + Math.floor(index / columns) * 125
        }));
        const connections = Array.from({length: count - 1}, (_, index) => ({
          id: `perf-edge-${index}`, from: nodes[index].id, to: nodes[index + 1].id,
          fromPort: "right", toPort: "left"
        }));
        return {version: 1, canvas: {width: 9200, height: 6200, zoom: .2, panX: 0, panY: 0}, nodes, layouts: [], connections};
      };
      const measure = async count => {
        state = buildState(count);
        workspaceView = "ideas";
        clearSelection();
        let heartbeatMs = null;
        const started = performance.now();
        setTimeout(() => { heartbeatMs = performance.now() - started; }, 0);
        renderNodes();
        const renderMs = performance.now() - started;
        await new Promise(resolve => setTimeout(resolve, 0));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return {
          count,
          renderMs: Math.round(renderMs),
          heartbeatMs: Math.round(heartbeatMs || 0),
          domNodes: canvas.querySelectorAll(".node:not(.code-map-node)").length,
          connectionPaths: connectionsSvg.querySelectorAll(".connection-path:not(.temp),.connection-hit").length,
          heapBytes: performance.memory?.usedJSHeapSize || null
        };
      };
      const medium = await measure(500);
      const large = await measure(1000);
      const interactionStarted = performance.now();
      selectOnly("perf-node-500");
      renderIdeaSelection();
      const selectionMs = Math.round(performance.now() - interactionStarted);
      const moveStarted = performance.now();
      const moved = getNode("perf-node-500");
      moved.x += 10;
      ideaElementIndex.get(moved.id).style.left = `${moved.x}px`;
      updateIdeaConnectionsForNodeIds(new Set([moved.id]));
      const connectedMoveMs = Math.round(performance.now() - moveStarted);
      return {medium, large, selectionMs, connectedMoveMs};
    });
    const metrics = await application.evaluate(({app}) => app.getAppMetrics().map(metric => ({
      type: metric.type,
      cpuPercent: metric.cpu?.percentCPUUsage || 0,
      workingSetBytes: (metric.memory?.workingSetSize || 0) * 1024
    })));
    const tabWorkingSetBytes = metrics.find(metric => metric.type === "Tab")?.workingSetBytes || 0;
    const thresholds = {
      ready: {actualMs: readyMs, maximumMs: 2000, pass: readyMs <= 2000},
      scan1000Files: {actualMs: scanner.elapsedMs, maximumMs: 5000, pass: scanner.elapsedMs <= 5000},
      scannerEventLoop: {actualMs: scanner.maximumEventLoopDelayMs, maximumMs: 250, pass: scanner.maximumEventLoopDelayMs <= 250},
      render500Cards: {actualMs: renderer.medium.renderMs, maximumMs: 500, pass: renderer.medium.renderMs <= 500},
      render1000Cards: {actualMs: renderer.large.renderMs, maximumMs: 800, pass: renderer.large.renderMs <= 800},
      selectFrom1000Cards: {actualMs: renderer.selectionMs, maximumMs: 50, pass: renderer.selectionMs <= 50},
      moveConnectedCard: {actualMs: renderer.connectedMoveMs, maximumMs: 50, pass: renderer.connectedMoveMs <= 50},
      tabWorkingSet: {actualBytes: tabWorkingSetBytes, maximumBytes: 700 * 1024 * 1024, pass: tabWorkingSetBytes <= 700 * 1024 * 1024}
    };
    const report = {ok: !errors.length && scanner.files === 1000 && scanner.symbols === 11000 && scanner.diagnostics === 0 && Object.values(thresholds).every(item => item.pass), readyMs, scanner, renderer, processes: metrics, thresholds, errors};
    await fs.writeFile(path.join(artifactRoot, "report.json"), JSON.stringify(report, null, 2), "utf8");
    console.log(JSON.stringify({...report, artifactRoot}, null, 2));
    if (!report.ok) process.exitCode = 1;
  } finally {
    await application.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
