"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
const {safeId, revision, clone} = require("./contracts"), {invariant} = require("../multi-project/errors");
const {validate: validateFragment} = require("./fragment-locator");
const normalized = value => path.resolve(value).replace(/\\/g, "/").toLowerCase();
async function regularSourceFile(sourceRoot, relativePath) {
  invariant(typeof relativePath === "string" && relativePath && !path.isAbsolute(relativePath) && !relativePath.includes(":"),
    "CONTENT_SOURCE_UNSAFE", "Материал должен иметь относительный адрес внутри выбранного проекта.");
  const root = path.resolve(sourceRoot), target = path.resolve(root, relativePath), relative = path.relative(root, target);
  invariant(relative && !relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative),
    "CONTENT_SOURCE_UNSAFE", "Материал находится вне выбранного проекта.");
  invariant(normalized(await fs.realpath(root)) === normalized(root), "CONTENT_SOURCE_UNSAFE", "Корень проекта перенаправлен через ссылку.");
  let current = root;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    invariant(!(await fs.lstat(current)).isSymbolicLink(), "CONTENT_SOURCE_UNSAFE", "Просмотр материала через ссылку или junction запрещён.");
  }
  invariant((await fs.lstat(target)).isFile(), "CONTENT_SOURCE_UNSAFE", "Материал больше не является обычным файлом.");
  return target;
}
class ContentMaterialReader {
  constructor({service, previewFile}) {this.service = service; this.previewFile = previewFile;}
  async validateInstruction(runtime, request) {
    if (request.scope?.kind !== "fragment") return;
    const read = await this.read(runtime, {taskId: request.taskId, materialId: request.scope.materialId,
      catalogRevision: request.catalogRevision, catalogOffset: request.catalogOffset});
    validateFragment(read.preview.content, request.scope, read.sourceVersion);
  }
  async read(runtime, request) {
    const projectId = safeId(runtime.projectId, "projectId"), taskId = safeId(request.taskId, "taskId"), materialId = safeId(request.materialId, "materialId");
    revision(request.catalogRevision);
    invariant(Number.isSafeInteger(request.catalogOffset) && request.catalogOffset >= 0, "CONTENT_INVALID_CURSOR", "Не указан адрес материала в каталоге.");
    invariant(typeof this.previewFile === "function", "CONTENT_PREVIEW_UNAVAILABLE", "Просмотр материалов ещё не подключён.");
    await this.service.task(projectId, taskId);
    const page = await this.service.catalogPage(projectId, {cursor: {revision: request.catalogRevision, offset: request.catalogOffset}, limit: 1});
    const material = page.materials[0];
    invariant(material?.materialId === materialId, "CONTENT_TARGET_MISMATCH", "Адрес каталога принадлежит другому материалу.");
    const relativePath = material.source?.relativePath || material.path;
    const target = await regularSourceFile(runtime.sourceRoot, relativePath), preview = await this.previewFile(target);
    invariant(preview && /^[a-f0-9]{64}$/i.test(preview.hash) && normalized(preview.absolutePath) === normalized(target),
      "CONTENT_PREVIEW_UNCONFIRMED", "Просмотр не подтвердил адрес и хеш фактически прочитанного файла.");
    invariant(await regularSourceFile(runtime.sourceRoot, relativePath) === target, "CONTENT_SOURCE_UNSAFE", "Адрес материала изменился во время чтения.");
    if(preview.kind==='text'&&preview.markdown){
      const local=await require('../codex/markdown-local-images').readMarkdownImages({projectRoot:runtime.sourceRoot,documentPath:target,content:preview.content});
      await local.verify();preview.markdownImages=local.images;
    }
    const current = await this.service.store.read(projectId, "catalog", "project");
    invariant(current?.revision === request.catalogRevision, "CONTENT_STALE_CURSOR", "Каталог изменился во время чтения материала.");
    const sourceVersion = `sha256:${preview.hash.toLowerCase()}`, knownVersion = material.sourceVersion || material.source?.hash;
    return {projectId, taskId, materialId, catalogRevision: request.catalogRevision, sourceVersion,
      analysisStale: typeof knownVersion === "string" ? knownVersion.replace(/^sha256:/, "").toLowerCase() !== preview.hash.toLowerCase() : null,
      material: clone(material), preview: {...preview, relativePath}};
  }
}
module.exports = {ContentMaterialReader, regularSourceFile};
