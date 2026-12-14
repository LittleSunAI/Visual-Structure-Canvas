"use strict";

const MAX_RSS_INCREASE = Math.floor(1.5 * 1024 * 1024 * 1024);

function createMemoryGuard({measure = () => process.memoryUsage().rss} = {}) {
  if (typeof measure !== "function") throw new TypeError("RSS measurement is required.");
  const baseline = measure();
  if (!Number.isSafeInteger(baseline) || baseline < 0) throw new TypeError("Invalid baseline RSS.");
  return () => {
    const current = measure();
    if (!Number.isSafeInteger(current) || current < 0) throw new TypeError("Invalid current RSS.");
    const increase = Math.max(0, current - baseline);
    if (increase > MAX_RSS_INCREASE) {
      const error = new Error("RESOURCE_LIMIT"); error.code = "RESOURCE_LIMIT"; throw error;
    }
    return increase / MAX_RSS_INCREASE;
  };
}

module.exports = {MAX_RSS_INCREASE, createMemoryGuard};
