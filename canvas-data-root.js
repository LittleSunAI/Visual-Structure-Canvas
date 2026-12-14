"use strict";

const path = require("path");
const os = require("os");

function nonEmpty(value) {
  const text = String(value || "").trim();
  return text ? path.resolve(text) : null;
}

function resolveCanvasStorage({
  env = process.env,
  isPackaged = false,
  execPath = process.execPath,
  sourceDirectory = __dirname
} = {}) {
  const explicitDataRoot = nonEmpty(env.VSC_TEST_DATA_ROOT);
  if (explicitDataRoot) {
    const canvasRoot=path.dirname(explicitDataRoot);
    return {canvasRoot, dataRoot: explicitDataRoot, userDataRoot:path.join(canvasRoot,"user-data"), source: "test-data-root"};
  }

  if (env.VSC_UI_AUTOMATION === "1") {
    const testUserData = nonEmpty(env.VSC_TEST_USER_DATA);
    const owner = String(env.VSC_AUTOMATION_OWNER_PID || process.pid).replace(/\D/g, "") || String(process.pid);
    const canvasRoot = testUserData
      ? path.join(path.dirname(testUserData), "canvas-root")
      : path.join(os.tmpdir(), `visual-structure-canvas-automation-${owner}`, "canvas-root");
    return {canvasRoot, dataRoot: path.join(canvasRoot, "data"), userDataRoot:path.join(canvasRoot,"user-data"), source: "automation"};
  }

  const explicitCanvasRoot = nonEmpty(env.VSC_CANVAS_ROOT);
  if (explicitCanvasRoot) {
    return {canvasRoot: explicitCanvasRoot, dataRoot: path.join(explicitCanvasRoot, "data"), userDataRoot:path.join(explicitCanvasRoot,"user-data"), source: "canvas-root"};
  }

  if (!isPackaged) {
    const canvasRoot = path.resolve(sourceDirectory, "..", "..");
    return {canvasRoot, dataRoot: path.join(canvasRoot, "data"), userDataRoot:path.join(canvasRoot,"user-data"), source: "source-layout"};
  }

  const executableDirectory = path.dirname(path.resolve(execPath));
  if (path.basename(executableDirectory).toLowerCase() !== "win-unpacked") {
    return {canvasRoot: executableDirectory, dataRoot: path.join(executableDirectory, "data"), userDataRoot:path.join(executableDirectory,"user-data"), source: "portable-root"};
  }

  throw new Error("Canvas data root is unknown. Start the stable release through the Canvas launcher.");
}

module.exports = {resolveCanvasStorage};
