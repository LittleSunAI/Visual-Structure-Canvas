"use strict";

function finiteNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function clampPercent(value) {
  const parsed = finiteNumber(value);
  return parsed === null ? null : Math.min(100, Math.max(0, parsed));
}

function remainingPercent(usedPercent) {
  const used = clampPercent(usedPercent);
  return used === null ? null : clampPercent(100 - used);
}

function snapshotsFromResponse(value = {}) {
  const byId = value.rateLimitsByLimitId;
  if (byId && typeof byId === "object" && !Array.isArray(byId) && Object.keys(byId).length) {
    return Object.entries(byId).filter(([, snapshot]) => snapshot && typeof snapshot === "object");
  }
  return value.rateLimits && typeof value.rateLimits === "object"
    ? [[value.rateLimits.limitId || "default", value.rateLimits]]
    : [];
}

function limitWindows(value = {}) {
  const result = [];
  for (const [bucketId, snapshot] of snapshotsFromResponse(value)) {
    for (const slot of ["primary", "secondary"]) {
      const window = snapshot[slot];
      const remaining = remainingPercent(window?.usedPercent);
      if (remaining === null) continue;
      result.push({
        limitId: String(snapshot.limitId || bucketId || "default"),
        limitName: snapshot.limitName ? String(snapshot.limitName) : null,
        slot,
        usedPercent: clampPercent(window.usedPercent),
        remainingPercent: remaining,
        windowDurationMins: finiteNumber(window.windowDurationMins),
        resetsAt: finiteNumber(window.resetsAt),
        rateLimitReachedType: snapshot.rateLimitReachedType || null
      });
    }
  }
  return result;
}

function selectLimitWindow(value = {}) {
  return limitWindows(value).sort((left, right) => {
    if (left.remainingPercent !== right.remainingPercent) return left.remainingPercent - right.remainingPercent;
    if (left.slot !== right.slot) return left.slot === "primary" ? -1 : 1;
    return (left.resetsAt || Number.MAX_SAFE_INTEGER) - (right.resetsAt || Number.MAX_SAFE_INTEGER);
  })[0] || null;
}

function selectShortestLimitWindow(value = {}) {
  const main = value.rateLimits;
  const primaryRemaining = remainingPercent(main?.primary?.usedPercent);
  if (main && primaryRemaining !== null) {
    return {
      limitId: String(main.limitId || "default"),
      limitName: main.limitName ? String(main.limitName) : null,
      slot: "primary",
      usedPercent: clampPercent(main.primary.usedPercent),
      remainingPercent: primaryRemaining,
      windowDurationMins: finiteNumber(main.primary.windowDurationMins),
      resetsAt: finiteNumber(main.primary.resetsAt),
      rateLimitReachedType: main.rateLimitReachedType || null
    };
  }
  return limitWindows(value).sort((left, right) => {
    const leftDuration = left.windowDurationMins ?? Number.MAX_SAFE_INTEGER;
    const rightDuration = right.windowDurationMins ?? Number.MAX_SAFE_INTEGER;
    if (leftDuration !== rightDuration) return leftDuration - rightDuration;
    if (left.slot !== right.slot) return left.slot === "primary" ? -1 : 1;
    return (left.resetsAt || Number.MAX_SAFE_INTEGER) - (right.resetsAt || Number.MAX_SAFE_INTEGER);
  })[0] || null;
}

function selectWeeklyLimitWindow(value = {}) {
  const main = value.rateLimits;
  const secondaryRemaining = remainingPercent(main?.secondary?.usedPercent);
  if (main && secondaryRemaining !== null) {
    return {
      limitId: String(main.limitId || "default"),
      limitName: main.limitName ? String(main.limitName) : null,
      slot: "secondary",
      usedPercent: clampPercent(main.secondary.usedPercent),
      remainingPercent: secondaryRemaining,
      windowDurationMins: finiteNumber(main.secondary.windowDurationMins),
      resetsAt: finiteNumber(main.secondary.resetsAt),
      rateLimitReachedType: main.rateLimitReachedType || null
    };
  }
  return limitWindows(value).filter(window => window.slot === "secondary").sort((left, right) => {
    const leftDuration = left.windowDurationMins ?? 0;
    const rightDuration = right.windowDurationMins ?? 0;
    if (leftDuration !== rightDuration) return rightDuration - leftDuration;
    return (left.resetsAt || Number.MAX_SAFE_INTEGER) - (right.resetsAt || Number.MAX_SAFE_INTEGER);
  })[0] || null;
}

function sameLimitWindow(left, right) {
  if (!left || !right) return false;
  return left.limitId === right.limitId &&
    left.slot === right.slot &&
    left.windowDurationMins === right.windowDurationMins &&
    left.resetsAt === right.resetsAt;
}

function compareLimitWindows(previous, current, noticeableThreshold = 0.05) {
  if (!previous || !current) return {kind: "updating", percent: null};
  if (!sameLimitWindow(previous, current) || current.remainingPercent > previous.remainingPercent + noticeableThreshold) {
    return {kind: "refreshed", percent: null};
  }
  const spent = Math.max(0, previous.remainingPercent - current.remainingPercent);
  if (spent < noticeableThreshold) return {kind: "unchanged", percent: 0};
  return {kind: "spent", percent: spent};
}

function mergeObject(previous, next) {
  if (!next || typeof next !== "object" || Array.isArray(next)) return previous;
  const merged = {...(previous && typeof previous === "object" ? previous : {})};
  for (const [key, value] of Object.entries(next)) {
    merged[key] = value && typeof value === "object" && !Array.isArray(value)
      ? mergeObject(merged[key], value)
      : value;
  }
  return merged;
}

function mergeRateLimitUpdate(previous = {}, params = {}) {
  let update = params;
  if (params?.rateLimits && !params.rateLimitsByLimitId) {
    update = {rateLimits: params.rateLimits};
    const limitId = params.rateLimits.limitId;
    if (limitId && previous.rateLimitsByLimitId && Object.prototype.hasOwnProperty.call(previous.rateLimitsByLimitId, limitId)) {
      update.rateLimitsByLimitId = {[limitId]: params.rateLimits};
    }
  }
  return mergeObject(previous, update);
}

module.exports = {
  clampPercent,
  remainingPercent,
  limitWindows,
  selectLimitWindow,
  selectShortestLimitWindow,
  selectWeeklyLimitWindow,
  sameLimitWindow,
  compareLimitWindows,
  mergeRateLimitUpdate
};
