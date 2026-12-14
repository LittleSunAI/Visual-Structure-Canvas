"use strict";

const {parentPort, workerData} = require("node:worker_threads");
const {layoutImplementationGraph} = require("./layout-engine");

try {
  parentPort.postMessage({ok: true,
    positions: [...layoutImplementationGraph(workerData.index, workerData.layout)]});
} catch {
  parentPort.postMessage({ok: false});
}
