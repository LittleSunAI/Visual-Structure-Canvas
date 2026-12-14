"use strict";

const {randomUUID} = require("crypto");

const TERMINAL_CRASH_ACTIONS = new Set(["renderer-process-gone", "child-process-gone"]);

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function compactProcessMetric(metric = {}) {
  return {
    pid: finiteNumber(metric.pid),
    type: String(metric.type || "unknown").slice(0, 80),
    cpu: {
      percentCPUUsage: finiteNumber(metric.cpu?.percentCPUUsage),
      idleWakeupsPerSecond: finiteNumber(metric.cpu?.idleWakeupsPerSecond)
    },
    memory: {
      workingSetSize: finiteNumber(metric.memory?.workingSetSize),
      peakWorkingSetSize: finiteNumber(metric.memory?.peakWorkingSetSize),
      privateBytes: finiteNumber(metric.memory?.privateBytes),
      sharedBytes: finiteNumber(metric.memory?.sharedBytes)
    }
  };
}

function compactMemoryUsage(value = {}) {
  return {
    rss: finiteNumber(value.rss),
    heapTotal: finiteNumber(value.heapTotal),
    heapUsed: finiteNumber(value.heapUsed),
    external: finiteNumber(value.external),
    arrayBuffers: finiteNumber(value.arrayBuffers)
  };
}

function compactContext(value = {}) {
  return {
    projectId: value.projectId || null,
    taskId: value.taskId || null,
    threadId: value.threadId || null,
    turnId: value.turnId || null,
    operationId: value.operationId || null,
    runId: value.runId || null,
    status: value.status || null,
    queues: value.queues && typeof value.queues === "object" ? value.queues : null
  };
}

class CrashDiagnostics {
  constructor({record, fallback = () => {}, contextProvider = () => ({}), metricsProvider = () => [], memoryProvider = () => ({}), now = () => Date.now(), sessionId = randomUUID(), duplicateWindowMs = 5000} = {}) {
    if (typeof record !== "function") throw new Error("CrashDiagnostics requires record.");
    this.record = record;
    this.fallback = fallback;
    this.contextProvider = contextProvider;
    this.metricsProvider = metricsProvider;
    this.memoryProvider = memoryProvider;
    this.now = now;
    this.sessionId = sessionId;
    this.duplicateWindowMs = Math.max(250, Number(duplicateWindowMs) || 5000);
    this.recent = new Map();
  }

  fingerprint(action, details = {}) {
    return [action, details.type, details.processType, details.pid, details.reason, details.exitCode].map(value => String(value ?? "")).join(":");
  }

  isDuplicate(action, details = {}) {
    const timestamp = this.now();
    const key = this.fingerprint(action, details);
    const previous = this.recent.get(key) || 0;
    this.recent.set(key, timestamp);
    for (const [candidate, at] of this.recent) if (timestamp - at > this.duplicateWindowMs * 2) this.recent.delete(candidate);
    return timestamp - previous < this.duplicateWindowMs;
  }

  async capture(action, details = {}) {
    if (TERMINAL_CRASH_ACTIONS.has(action) && this.isDuplicate(action, details)) return null;
    let context = {}, metrics = [], memory = {};
    try { context = await this.contextProvider() || {}; } catch (_) {}
    try { metrics = (await this.metricsProvider() || []).map(compactProcessMetric).slice(0, 30); } catch (_) {}
    try { memory = compactMemoryUsage(await this.memoryProvider() || {}); } catch (_) {}
    const responsive = action === "renderer-responsive";
    const message = responsive
      ? "Renderer снова отвечает после эпизода зависания."
      : action === "renderer-unresponsive"
        ? "Renderer перестал отвечать."
      : action === "renderer-process-gone"
          ? "Процесс renderer завершился."
          : action === "renderer-load-failed"
            ? "Главная страница renderer не загрузилась."
          : "Дочерний процесс Electron завершился.";
    try {
      return await this.record({
        global: true,
        level: responsive ? "important" : "error",
        category: "crash-diagnostics",
        action,
        message,
        data: {
          sessionId: this.sessionId,
          uptimeMs: Math.round(process.uptime() * 1000),
          type: details.type || null,
          processType: details.processType || null,
          pid: finiteNumber(details.pid),
          reason: details.reason || null,
          exitCode: finiteNumber(details.exitCode),
          crashDumpId: details.crashDumpId || null,
          ...compactContext(context),
          memory,
          metrics
        }
      });
    } catch (error) {
      try { this.fallback({action,reason:details.reason||null,exitCode:finiteNumber(details.exitCode),error:String(error?.message||error)}); } catch (_) {}
      return null;
    }
  }
}

function installWindowCrashDiagnostics(window, diagnostics, {windowType = "main"} = {}) {
  if (!window?.webContents || !diagnostics) return () => {};
  const webContents = window.webContents;
  const processDetails = extra => ({
    type: windowType,
    pid: (() => { try { return webContents.getOSProcessId?.(); } catch (_) { return null; } })(),
    ...extra
  });
  const onUnresponsive = () => diagnostics.capture("renderer-unresponsive", processDetails()).catch(() => {});
  const onResponsive = () => diagnostics.capture("renderer-responsive", processDetails()).catch(() => {});
  const onGone = (_event, details = {}) => diagnostics.capture("renderer-process-gone", processDetails(details)).catch(() => {});
  const onLoadFailed = (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if(isMainFrame===false||Number(errorCode)===-3)return;
    diagnostics.capture("renderer-load-failed",processDetails({reason:String(errorDescription||"load failed"),exitCode:errorCode,validatedURL:String(validatedURL||"").slice(0,2048)})).catch(()=>{});
  };
  webContents.on("unresponsive", onUnresponsive);
  webContents.on("responsive", onResponsive);
  webContents.on("render-process-gone", onGone);
  webContents.on("did-fail-load",onLoadFailed);
  return () => {
    webContents.removeListener("unresponsive", onUnresponsive);
    webContents.removeListener("responsive", onResponsive);
    webContents.removeListener("render-process-gone", onGone);
    webContents.removeListener("did-fail-load",onLoadFailed);
  };
}

function installAppCrashDiagnostics(electronApp, diagnostics) {
  if (!electronApp || !diagnostics) return () => {};
  const onChildGone = (_event, details = {}) => diagnostics.capture("child-process-gone", {
    type: details.type || null,
    processType: details.type || null,
    pid: details.pid,
    reason: details.reason,
    exitCode: details.exitCode,
    crashDumpId: details.serviceName || null
  }).catch(() => {});
  const onRendererGone = (_event, webContents, details = {}) => diagnostics.capture("renderer-process-gone", {
    type: "browser-window",
    pid: (() => { try { return webContents?.getOSProcessId?.(); } catch (_) { return null; } })(),
    ...details
  }).catch(() => {});
  electronApp.on("child-process-gone", onChildGone);
  electronApp.on("render-process-gone", onRendererGone);
  return () => {
    electronApp.removeListener("child-process-gone", onChildGone);
    electronApp.removeListener("render-process-gone", onRendererGone);
  };
}

module.exports = {CrashDiagnostics, compactContext, compactMemoryUsage, compactProcessMetric, installAppCrashDiagnostics, installWindowCrashDiagnostics};
