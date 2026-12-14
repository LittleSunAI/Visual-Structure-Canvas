"use strict";

const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const path = require("node:path");

const root = process.env.VSC_OPENWAKEWORD_ROOT;
const python = spawn(path.join(root, "python", "python.exe"), ["-I", "-B", path.join(__dirname, "openwakeword-worker.py"), root], {
  cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  env: {...process.env,PYTHONIOENCODING:"utf-8",OPENBLAS_NUM_THREADS:"1",OMP_NUM_THREADS:"1",MKL_NUM_THREADS:"1",NUMEXPR_NUM_THREADS:"1"}
});
let generation = 0, stderr = "", failed = false;
python.once("spawn",()=>process.send?.({type:"owned-child",pid:python.pid}));

function fail(message) {
  if (failed) return;
  failed = true;
  const details=String(message);
  if(/OpenBLAS.*(?:memory|alloc)|MemoryError|bad_alloc/isu.test(details))message="OpenWakeWord не смог выделить память. Освободите память и повторите включение обращения. Текстовый разговор доступен.";
  process.send?.({ type: "error", generation, message });
}

createInterface({ input: python.stdout }).on("line", line => {
  try { process.send?.(JSON.parse(line)); }
  catch { fail("Некорректный ответ OpenWakeWord."); }
});
python.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-1000); });
python.on("error", error => fail(error.message));
python.stdin.on("error", error => fail(error.message));
python.on("exit", code => fail(`OpenWakeWord завершился (${code}). ${stderr.trim()}`));
process.on("message", message => {
  if (failed) return;
  generation = message.generation;
  if (python.stdin.writableLength > 256 * 1024) {
    fail("OpenWakeWord не успевает обрабатывать звук.");
    return;
  }
  const data = message.type === "audio" ? Buffer.from(message.data).toString("base64") : undefined;
  python.stdin.write(JSON.stringify({ ...message, data }) + "\n");
});
process.on("disconnect", () => {python.stdin.end();const timeout=setTimeout(()=>python.kill(),4000);timeout.unref();python.once("close",()=>clearTimeout(timeout));});
