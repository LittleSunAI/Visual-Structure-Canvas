"use strict";

const crypto = require("node:crypto");
const {setTimeout: sleepFor} = require("node:timers/promises");

const TRANSIENT_CODES = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNABORTED", "EAI_AGAIN",
  "RATE_LIMIT", "HTTP_429", "MODEL_RATE_LIMIT", "MODEL_TRANSPORT"]);

function isRetryableModelError(error) {
  return error?.retryable === true && TRANSIENT_CODES.has(error.code) &&
    Number.isSafeInteger(error.usage?.inputTokens) && error.usage.inputTokens >= 0 &&
    Number.isSafeInteger(error.usage?.outputTokens) && error.usage.outputTokens >= 0;
}

function accountTransientUsage(error, usage, {perCallInput, perCallOutput, totalInput, totalOutput}) {
  if (!isRetryableModelError(error)) return false;
  usage.input += error.usage.inputTokens;
  usage.output += error.usage.outputTokens;
  if (error.usage.inputTokens > perCallInput || error.usage.outputTokens > perCallOutput ||
    usage.input >= totalInput || usage.output >= totalOutput) {
    const limit = new Error("RESOURCE_LIMIT"); limit.code = "RESOURCE_LIMIT"; throw limit;
  }
  return true;
}

function cancelled() {
  const error = new Error("CANCELLED"); error.code = "CANCELLED"; throw error;
}

async function waitForModelRetry({signal, sleep = sleepFor, randomInt = crypto.randomInt} = {}) {
  if (signal?.aborted) cancelled();
  const delay = 1000 + randomInt(2001);
  try { await sleep(delay, undefined, {signal}); }
  catch (error) { if (signal?.aborted) cancelled(); throw error; }
  if (signal?.aborted) cancelled();
  return delay;
}

module.exports = {isRetryableModelError, accountTransientUsage, waitForModelRetry};
