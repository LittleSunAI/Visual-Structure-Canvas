"use strict";

const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {resolveCanvasStorage} = require("../canvas-data-root.js");

test("explicit Canvas root is shared by packaged releases", () => {
  const canvasRoot = path.resolve("D:/Canvas");
  const result = resolveCanvasStorage({env: {VSC_CANVAS_ROOT: canvasRoot}, isPackaged: true, execPath: "D:/Canvas/releases/v1/win-unpacked/Canvas.exe"});
  assert.equal(result.canvasRoot, canvasRoot);
  assert.equal(result.dataRoot, path.join(canvasRoot, "data"));
  assert.equal(result.userDataRoot, path.join(canvasRoot, "user-data"));
});

test("automation gets an isolated stable data root", () => {
  const userData = path.resolve("D:/tmp/run/user-data");
  const result = resolveCanvasStorage({env: {VSC_UI_AUTOMATION: "1", VSC_TEST_USER_DATA: userData}, isPackaged: true, execPath: "D:/release/win-unpacked/Canvas.exe"});
  assert.equal(result.dataRoot, path.resolve("D:/tmp/run/canvas-root/data"));
  assert.equal(result.userDataRoot, path.resolve("D:/tmp/run/canvas-root/user-data"));
});

test("automation ignores an inherited production Canvas root", () => {
  const canvasRoot = path.resolve("D:/Canvas");
  const userData = path.resolve("D:/tmp/run/user-data");
  const result = resolveCanvasStorage({env: {VSC_CANVAS_ROOT: canvasRoot, VSC_UI_AUTOMATION: "1", VSC_TEST_USER_DATA: userData}, isPackaged: true, execPath: "D:/Canvas/Visual Structure Canvas.exe"});
  assert.equal(result.source, "automation");
  assert.equal(result.dataRoot, path.resolve("D:/tmp/run/canvas-root/data"));
  assert.notEqual(result.dataRoot, path.join(canvasRoot, "data"));
});

test("automation without a test path still avoids the production Canvas root", () => {
  const canvasRoot = path.resolve("D:/Canvas");
  const result = resolveCanvasStorage({env: {VSC_CANVAS_ROOT: canvasRoot, VSC_UI_AUTOMATION: "1", VSC_AUTOMATION_OWNER_PID: "12345"}, isPackaged: false});
  assert.equal(result.source, "automation");
  assert.equal(result.dataRoot, path.join(os.tmpdir(), "visual-structure-canvas-automation-12345", "canvas-root", "data"));
  assert.notEqual(result.dataRoot, path.join(canvasRoot, "data"));
});

test("release-local executable fails closed without a root", () => {
  assert.throws(() => resolveCanvasStorage({env: {}, isPackaged: true, execPath: "D:/Canvas/releases/v1/win-unpacked/Canvas.exe"}), /data root is unknown/i);
});

test("top-level portable executable owns the adjacent data directory", () => {
  const result = resolveCanvasStorage({env: {}, isPackaged: true, execPath: "D:/Canvas/Visual Structure Canvas.exe"});
  assert.equal(result.dataRoot, path.resolve("D:/Canvas/data"));
  assert.equal(result.userDataRoot, path.resolve("D:/Canvas/user-data"));
});
