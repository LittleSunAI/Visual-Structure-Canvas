"use strict";

const {
  FORMAT, FORMAT_VERSION, PATHS, ROOT, canonicalJsonBytes, createOriginToken,
  createNeutralProgramEntries, sha256Bytes, validateManifest
} = require("./package-format");
const {canonicalArchivePath, classifyPackagePath} = require("./archive-path-policy");

const README_TEMPLATE_VERSION = "1.0";

function textBytes(value) {
  return Buffer.from(String(value || "").replace(/\r\n?/g, "\n"), "utf8");
}

function marker(id) { return "<!-- canvas:block:" + id + " -->"; }

function readmeTemplate(capsuleTitle) {
  return [
    "# Пакет проработки идеи Canvas",
    "",
    "Версия руководства: " + README_TEMPLATE_VERSION + ".",
    "",
    "Этот архив относится к капсуле «" + String(capsuleTitle || "Выбранная капсула").replace(/[\r\n]+/g, " ").slice(0, 180) + "». Прочитайте пакет целиком, работайте вместе с пользователем и верните весь каталог idea-package/ одним ZIP.",
    "",
    "## Порядок работы",
    "",
    "1. Прочитайте основание Фазы 1 и доступный контекст программы.",
    "2. В Фазе 1 развивайте понимание и решения: отличайте гипотезы и предложения от принятых решений, сохраняйте причины важных решений, границы и открытые вопросы.",
    "3. После завершения Фазы 1 сформируйте согласованный итог Фазы 2.",
    "4. После каждого содержательного изменения обновляйте соответствующие core-файлы. Дополнительные безопасные текстовые документы можно создавать только внутри двух фаз.",
    "",
    "## Неизменяемые источники",
    "",
    "README.md, ИДЕЯ/ПАКЕТ.json, ОСНОВАНИЕ.md, исходные МАТЕРИАЛЫ/** и вся ПРОГРАММА/** доступны только для чтения. Не переименовывайте служебные пути. Не переписывайте пользовательские заметки скрыто: предложите изменения отдельно.",
    "",
    "Не добавляйте исполняемые файлы, скрипты, HTML/SVG, вложенные архивы, макросы или активное содержимое. Не объявляйте предложение принятым решением без основания. Если существенный вопрос не решён, сохраните его явно.",
    "",
    "Завершите обе фазы и верните весь пакет ZIP-архивом.",
    ""
  ].join("\n");
}

function understandingTemplate(content = {}) {
  return [
    "# Понимание идеи", "", marker("problem_intent"), "## Проблема и намерение", "",
    content.problem_intent || "TODO: сформулируйте проблему и намерение.", "",
    marker("user_scope"), "## Пользователь и область", "",
    content.user_scope || "TODO: определите пользователя и область.", "",
    marker("context_constraints"), "## Контекст и ограничения", "",
    content.context_constraints || "TODO: зафиксируйте контекст и ограничения.", "",
    marker("open_questions_or_none"), "## Открытые вопросы или объяснённое отсутствие", "",
    content.open_questions_or_none || "TODO: перечислите открытые вопросы или объясните, почему существенных вопросов нет.", ""
  ].join("\n");
}

function ideasTemplate(content = {}) {
  return [
    "# Развитие идеи", "", marker("core_proposal"), "## Суть предложения", "",
    content.core_proposal || "TODO: сформулируйте основное предложение.", "",
    marker("main_scenario"), "## Основной сценарий", "",
    content.main_scenario || "TODO: опишите основной сценарий.", "",
    marker("alternatives_considered"), "## Рассмотренные альтернативы", "",
    content.alternatives_considered || "TODO: сравните существенные альтернативы.", "",
    marker("decisions_rationale"), "## Решения и причины", "",
    content.decisions_rationale || "TODO: зафиксируйте принятые решения и причины.", "",
    marker("boundaries_risks"), "## Границы и риски", "",
    content.boundaries_risks || "TODO: определите границы и риски.", ""
  ].join("\n");
}

function finalTemplate(content = {}) {
  return [
    "# Итог идеи", "", marker("canonical_definition"), "## Каноническое определение", "",
    content.canonical_definition || "TODO: сформулируйте каноническое определение.", "",
    marker("user_value"), "## Пользовательская ценность", "",
    content.user_value || "TODO: сформулируйте пользовательскую ценность.", "",
    marker("main_scenario"), "## Основной сценарий", "",
    content.main_scenario || "TODO: опишите основной сценарий.", "",
    marker("principles_decisions"), "## Принципы и решения", "",
    content.principles_decisions || "TODO: зафиксируйте ключевые принципы и решения.", "",
    marker("boundaries_non_goals"), "## Границы и не-цели", "",
    content.boundaries_non_goals || "TODO: определите границы и не-цели.", "",
    marker("unresolved_or_none"), "## Нерешённое или объяснённое отсутствие", "",
    content.unresolved_or_none || "TODO: перечислите нерешённое или объясните, почему существенных вопросов нет.", ""
  ].join("\n");
}

function relativeToRoot(packagePath) {
  if (!packagePath.startsWith(ROOT + "/")) throw new Error("Package path is outside the canonical root.");
  return packagePath.slice(ROOT.length + 1);
}

function integrityEntries(entries) {
  return entries
    .filter(entry => entry.readOnly && !entry.directory && entry.path !== PATHS.manifest)
    .map(entry => ({
      path: relativeToRoot(entry.path),
      byte_length: entry.bytes?.length ?? entry.size,
      digest: entry.sha256 || sha256Bytes(entry.bytes)
    }))
    .sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}

function buildPackagePlan({
  capsuleId,
  capsuleTitle,
  foundation,
  source = {kind: "blank", workspace_id: null, workspace_revision: null},
  lineId,
  generation,
  originToken = createOriginToken(),
  createdAt = new Date().toISOString(),
  documents = {},
  materials = [],
  extras = [],
  program = null
} = {}) {
  const neutral = createNeutralProgramEntries();
  const includedProgram = program?.manifest?.status === "included";
  const entries = [
    {path: PATHS.readme, bytes: textBytes(readmeTemplate(capsuleTitle)), readOnly: true},
    {path: PATHS.foundation, bytes: textBytes(foundation), readOnly: true},
    {path: PATHS.understanding, bytes: textBytes(documents.understanding || understandingTemplate()), readOnly: false},
    {path: PATHS.ideas, bytes: textBytes(documents.ideas || ideasTemplate()), readOnly: false},
    {path: PATHS.notes, bytes: textBytes(documents.notes || "# Заметки пользователя\n\n"), readOnly: false},
    {path: PATHS.finalIdea, bytes: textBytes(documents.finalIdea || finalTemplate()), readOnly: false},
    {path: PATHS.humanBrief, bytes: textBytes(documents.humanBrief || "# Кратко для человека\n\n"), readOnly: false},
    {path: PATHS.materials + "/", directory: true, readOnly: true},
    {path: PATHS.branches + "/", directory: true, readOnly: false},
    {path: PATHS.finalExtras + "/", directory: true, readOnly: false},
    {path: PATHS.programOverview, bytes: includedProgram ? textBytes(program.overview) : neutral.overviewBytes, readOnly: true},
    ...(includedProgram ? [{path:PATHS.programSelectionReport,bytes:textBytes(program.report||"# Отчёт отбора\n\nОтчёт не предоставлен.\n"),readOnly:true}] : []),
    {path: PATHS.programSnapshot, bytes: includedProgram ? canonicalJsonBytes(program.manifest) : neutral.snapshotBytes, readOnly: true},
    {path: PATHS.programFiles + "/", directory: true, readOnly: true}
  ];
  if (includedProgram) {
    for (const file of program.entries || []) {
      entries.push({
        path: PATHS.programFiles + "/" + file.path,
        filePath: file.filePath,
        size: file.byte_length,
        sha256: file.sha256,
        readOnly: true
      });
    }
  }
  for (const material of materials) {
    if (!material || typeof material.relativePath !== "string" || (!Buffer.isBuffer(material.bytes) && !material.filePath)) throw new Error("Material must provide a relative path and bytes or filePath.");
    const clean = material.relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean || clean.split("/").some(part => !part || part === "." || part === "..")) throw new Error("Unsafe material relative path.");
    entries.push({path: PATHS.materials + "/" + clean, bytes: material.bytes, filePath: material.filePath, size: material.size, sha256:material.sha256, readOnly: true});
  }
  for (const extra of extras) {
    if (!extra || typeof extra.path !== "string" || (!Buffer.isBuffer(extra.bytes) && !extra.filePath)) throw new Error("Extra must provide a package path and bytes or filePath.");
    const canonical=canonicalArchivePath(extra.path).canonical;
    const classification=classifyPackagePath(canonical);
    if(!["phase_extra_text","phase_attachment"].includes(classification))throw new Error("Extra path is outside the writable package phase roots.");
    entries.push({path:canonical,bytes:extra.bytes,filePath:extra.filePath,size:extra.size,sha256:extra.sha256,readOnly:false});
  }
  const seen=new Set();for(const entry of entries){const key=String(entry.path).normalize("NFC").toLocaleLowerCase("en-US");if(seen.has(key))throw new Error("Package plan contains a duplicate logical path: "+entry.path);seen.add(key);}
  const readOnlyIntegrity = integrityEntries(entries);
  const manifest = {
    format: FORMAT,
    format_version: FORMAT_VERSION,
    capsule_id: capsuleId,
    source,
    package_line_id: lineId,
    generation,
    origin_token: originToken,
    created_at: createdAt,
    read_only_integrity: {algorithm: "sha256", entries: readOnlyIntegrity}
  };
  validateManifest(manifest);
  const manifestBytes = canonicalJsonBytes(manifest);
  entries.push({path: PATHS.manifest, bytes: manifestBytes, readOnly: true});
  entries.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  return {
    schema_version: 1,
    source,
    line_id: lineId,
    generation,
    capsule_id: capsuleId,
    manifest,
    manifest_sha256: sha256Bytes(manifestBytes),
    program_status: includedProgram ? "included" : "not_included",
    snapshot_id: includedProgram ? program.manifest.snapshot_id : null,
    entries,
    totals: {
      entries: entries.length,
      uncompressed_bytes: entries.reduce((sum, entry) => sum + (entry.bytes?.length || entry.size || 0), 0)
    }
  };
}

module.exports = {
  README_TEMPLATE_VERSION, readmeTemplate, understandingTemplate, ideasTemplate, finalTemplate,
  integrityEntries, buildPackagePlan, marker
};
