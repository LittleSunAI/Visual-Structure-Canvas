"use strict";
const fs = require("fs/promises"), path = require("path"), crypto = require("crypto");

// A prepared, self-contained UI sample. No project execution, preload or theme
// mutation occurs here. Original HTML is immutable and travels with the task.
async function importWorkingPreview(store, taskId, {sourcePath, title, screenId = null, partId=null,themeId = "base", limitations = "",jobId=null,resultId=null,kind="sample"}) {
  const source = path.resolve(sourcePath);
  if(!["sample","scene"].includes(kind)||resultId!==null&&(typeof resultId!=="string"||!resultId.trim()||resultId.length>200))throw new Error("Недопустимый тип/ID образца.");
  return store.mutate(taskId, async state => {
    const job=jobId&&state.jobs.find(j=>j.id===jobId);if(job?.scope){require("./job-scope").assertScopeWrite(state,job);screenId ||= job.scope.screenId;if(screenId!==job.scope.screenId||kind==="scene"&&job.scope.partIds.length&&!job.scope.partIds.includes(partId))throw new Error("Образец вне порученного экрана/части.");}
    if (screenId && !state.screens.some(item => item.id === screenId&&(!partId||item.parts?.some(part=>part.id===partId)))) throw new Error("Экран/часть образца не найдены.");
    if(partId&&!screenId||kind==="scene"&&!screenId)throw new Error("Назначьте сцену экрану/части.");
    if (themeId !== "base" && !(state.themes || []).some(item => item.id === themeId)) throw new Error("Тема образца не найдена.");
    const values={source:process.platform==="win32"?source.toLowerCase():source,title:String(title||path.basename(source)),screenId,partId,themeId,limitations:String(limitations),kind,jobId},importFingerprint=crypto.createHash("sha256").update(JSON.stringify(values)).digest("hex");
    const existing=resultId&&(state.workingPreviews||[]).find(item=>item.resultId===resultId);
    if(existing){if(existing.importFingerprint!==importFingerprint||existing.relativePath!==`assets/${existing.id}.html`)throw new Error("ID образца уже использован для другого поручения/варианта.");const body=await fs.readFile(await store.within(taskId,existing.relativePath));if(crypto.createHash("sha256").update(body).digest("hex")!==existing.sha256)throw new Error("Сохранённый образец повреждён.");return existing;}
    const stat=await fs.lstat(source);if(stat.isSymbolicLink()||!stat.isFile()||![".html",".htm"].includes(path.extname(source).toLowerCase()))throw new Error("Нужен обычный HTML-файл работающего образца.");if(stat.size>5*1024*1024)throw new Error("Работающий образец превышает 5 МБ.");
    const html=await fs.readFile(source),sha256=crypto.createHash("sha256").update(html).digest("hex");if(html.length>5*1024*1024)throw new Error("Работающий образец превышает 5 МБ.");
    const preview = {id: "preview-" + (resultId?crypto.createHash("sha256").update(taskId+"\0"+resultId).digest("hex").slice(0,32):crypto.randomUUID()), title:values.title, screenId, themeId, limitations:values.limitations, createdAt: store.clock(),sha256,...(kind==="scene"?{kind,partId}:{}),...(resultId?{resultId,importFingerprint}:{})};
    preview.relativePath = `assets/${preview.id}.html`;
    const filename = await store.within(taskId, preview.relativePath);
    await fs.mkdir(path.dirname(filename), {recursive: true});
    try{await fs.writeFile(filename, html, {flag: "wx"});}catch(error){if(error.code!=="EEXIST"||!resultId)throw error;const original=await fs.readFile(filename);if(crypto.createHash("sha256").update(original).digest("hex")!==sha256)throw new Error("Опубликованный образец этого ID отличается; сохранён исходный файл.");}
    (state.workingPreviews ||= []).push(preview);
    return preview;
  });
}
function previewDocument(html) {
  // First policy always applies even if the sample contains its own CSP.
  // The native child renderer has no preload/Node and its own blocked session.
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">${html.replace(/^\uFEFF?\s*<!doctype[^>]*>/i, "")}`;
}
async function readWorkingPreview(store, taskId, previewId) {
  const state = await store.read(taskId), preview = (state.workingPreviews || []).find(item => item.id === previewId);
  if (!preview || preview.relativePath !== `assets/${preview.id}.html`) throw new Error("Работающий образец не найден.");
  const bytes = await fs.readFile(await store.within(taskId, preview.relativePath));
  if(preview.sha256&&crypto.createHash("sha256").update(bytes).digest("hex")!==preview.sha256)throw new Error("Сохранённый образец повреждён.");
  return {...preview, html: previewDocument(bytes.toString("utf8"))};
}
module.exports = {importWorkingPreview, readWorkingPreview, previewDocument};
