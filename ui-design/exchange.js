"use strict";
const fs = require("fs/promises"), nativeFs = require("fs"), path = require("path"), crypto = require("crypto"), yazl = require("yazl"), yauzl = require("yauzl");
async function exportTask(store, taskId, filename) {
  return store.serial(taskId, async () => {
    require("./scene-selection").validateSceneSelections(await store.read(taskId));
    if (path.resolve(filename).startsWith(store.root + path.sep)) throw new Error("Экспорт сохраните вне рабочего хранилища.");
    const existing = await fs.lstat(filename).catch(error => {if (error.code !== "ENOENT") throw error; return null;});
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error("Экспорт сохраняется в обычный файл.");
    // Native Save dialog confirms replacement. Complete the new archive before
    // replacing the previous one, so a failed export preserves the old file.
    const temporary = filename + "." + crypto.randomUUID() + ".tmp";
    const zip = new yazl.ZipFile(), output = nativeFs.createWriteStream(temporary, {flags: "wx"});
    const completed = new Promise((resolve, reject) => {output.on("close", resolve); output.on("error", reject); zip.outputStream.on("error", reject);});
    zip.outputStream.pipe(output);
    async function add(relative) {
      const file = await store.within(taskId, relative), stat = await fs.lstat(file);
      if (stat.isSymbolicLink()) throw new Error("Ссылки не входят в экспорт задачи.");
      if (stat.isDirectory()) for (const name of await fs.readdir(file)) {if (!name.endsWith(".tmp") && !name.endsWith(".lock")) await add(relative + "/" + name);}
      else if (stat.isFile()) zip.addFile(file, relative);
    }
    try {for (const name of ["task.json", "assets", "documents", "workspace"]) {try {await add(name);} catch (error) {if (error.code !== "ENOENT") throw error;}} zip.end(); await completed; await fs.rename(temporary, filename);}
    catch (error) {output.destroy(); await completed.catch(() => {}); await fs.rm(temporary, {force: true}).catch(() => {}); throw error;}
    return {taskId, filename};
  });
}
async function importTask(store, filename) {
  const taskId = "design-" + crypto.randomUUID().replace(/-/g, "").slice(0, 16), root = store.taskRoot(taskId);
  await store.within(taskId, "task.json");
  await fs.mkdir(path.dirname(root), {recursive: true}); await fs.mkdir(root, {recursive: false}); let total = 0;
  try {
    await new Promise((resolve, reject) => yauzl.open(filename, {lazyEntries: true}, (error, zip) => {
      if (error) return reject(error); const fail = error => {zip.close(); reject(error);}; zip.on("error", fail);
      zip.on("entry", entry => {
        void (async () => {
          const name = entry.fileName;
          if (!/^(task\.json|assets\/|documents\/|workspace\/)/.test(name) || name.includes("\\") || name.split("/").some(part => part === ".." || part === ".") || /[:\x00]/.test(name)) throw new Error("Недопустимый файл в экспорте UI-дизайна.");
          if (((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000) throw new Error("Ссылки не импортируются.");
          total += entry.uncompressedSize; if (total > 512 * 1024 * 1024) throw new Error("Экспорт задачи превышает 512 МБ.");
          const destination = await store.within(taskId, name);
          if (name.endsWith("/")) await fs.mkdir(destination, {recursive: true});
          else {
            await fs.mkdir(path.dirname(destination), {recursive: true});
            const stream = await new Promise((resolve, reject) => zip.openReadStream(entry, (error, stream) => error ? reject(error) : resolve(stream)));
            await new Promise((resolve, reject) => {const target = nativeFs.createWriteStream(destination, {flags: "wx"}); stream.on("error", reject); target.on("error", reject); target.on("finish", resolve); stream.pipe(target);});
          }
          zip.readEntry();
        })().catch(fail);
      }); zip.on("end", resolve); zip.readEntry();
    }));
    const state = JSON.parse(await fs.readFile(path.join(root, "task.json"), "utf8"));
    if (state.format !== "vsc.ui-design.task" || !Array.isArray(state.materials) || !state.chats || !Array.isArray(state.jobs)) throw new Error("Это не экспорт задачи UI-дизайна.");
    require('./instruction-parts').parts(state);
    state.taskId = taskId; state.projectId = store.projectId; state.hold = true; state.updatedAt = store.clock();
    // Imported design history never imports authority to replay source controls.
    delete state.controlReceipts;
    state.importWarning = "Импортирована сохранённая задача. Чаты продолжаются в новом проекте; прежние факты о коде требуют сверки. Нажмите «Продолжить», когда готовы.";
    for (const chat of Object.values(state.chats)) {chat.threadId = null; delete chat.instructionHash;}
    for (const job of state.jobs) {
      job.threadId = null; job.turnId = null;
      if(job.queueInvocation){(state.receipts||=[]).push({kind:"imported-ui-invocation",jobId:job.id,queueInvocation:job.queueInvocation});delete job.queueInvocation;}
      if (["queued", "dispatching", "running", "stopping", "waiting", "reconciling"].includes(job.status)) job.status = "paused";
    }
    if (state.implementation) state.implementation.status = "historical";
    for(const handoff of state.implementationHandoffs||[])handoff.status="historical";
    for(const question of state.questions||[])if(question.external&&question.status==="open")question.status="superseded";
    require("./scene-selection").validateSceneSelections(state);
    await store.atomic(path.join(root, "task.json"), JSON.stringify(state, null, 2));
    await (await store.canvas(taskId)).validateStore();
    for (const material of state.materials) await fs.stat(await store.materialPath(taskId, material.id));
    for(const preview of state.workingPreviews||[])await require("./working-preview").readWorkingPreview(store,taskId,preview.id);
    return store.read(taskId);
  } catch (error) {
    const target = path.resolve(root), intended = path.resolve(store.root, "tasks");
    if (target.startsWith(intended + path.sep) && path.basename(target) === taskId) await fs.rm(target, {recursive: true, force: true, maxRetries: 5});
    store.repositories.delete(taskId); throw error;
  }
}
module.exports = {exportTask, importTask};
