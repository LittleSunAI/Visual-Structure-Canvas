const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

const fileLocks = new Map();

function withFileLock(file, operation) {
  const key = path.resolve(file).toLowerCase();
  const previous = fileLocks.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(operation);
  const tracked = next.finally(() => {
    if (fileLocks.get(key) === tracked) fileLocks.delete(key);
  });
  fileLocks.set(key, tracked);
  return tracked;
}

async function readTextUnlocked(file, fallback = "", {readFile = fs.readFile, wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)), attempts = 8} = {}) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await readFile(file, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return fallback;
      const transient = error?.code === "EBUSY" || (process.platform === "win32" && ["EPERM", "EACCES"].includes(error?.code));
      if (!transient || attempt + 1 === attempts) throw error;
      await wait(15 * (2 ** attempt));
    }
  }
  return fallback;
}

async function readText(file, fallback = "", options = {}) {
  return withFileLock(file, () => readTextUnlocked(file, fallback, options));
}

async function writeTextAtomicUnlocked(file, content) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  await fs.writeFile(temporary, String(content || "").replace(/\r\n/g, "\n"), "utf8");
  let renamed = false;
  try {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        await fs.rename(temporary, file);
        renamed = true;
        break;
      } catch (error) {
        const transient = error?.code === "EBUSY" || (process.platform === "win32" && ["EPERM", "EACCES"].includes(error?.code));
        if (!transient || attempt === 7) throw error;
        await new Promise(resolve => setTimeout(resolve, 15 * (2 ** attempt)));
      }
    }
  } finally {
    if (!renamed) await fs.rm(temporary, {force: true}).catch(() => {});
  }
}

async function writeTextAtomic(file, content) {
  return withFileLock(file, () => writeTextAtomicUnlocked(file, content));
}

function sections(markdown, matcher) {
  const text = String(markdown || "").replace(/\r\n/g, "\n");
  const headings = [];
  const expression = /^## (.+)$/gm;
  let match;
  while ((match = expression.exec(text))) headings.push({title: match[1].trim(), start: match.index, bodyStart: expression.lastIndex});
  return headings.map((heading, index) => ({
    ...heading,
    end: headings[index + 1]?.start ?? text.length,
    text: text.slice(heading.start, headings[index + 1]?.start ?? text.length).trim()
  })).filter(section => matcher(section.title));
}

function parseSteps(markdown) {
  return sections(markdown, title => /^(?:Шаг|Step)\s+\d+(?:\.|\s|—|-|$)/iu.test(title)).map((section, index) => {
    const number = Number(section.title.match(/^(?:Шаг|Step)\s+(\d+)/iu)?.[1] || index + 1);
    const id = section.text.match(/^<!--\s*sm-step-id:\s*([a-z0-9-]+)\s*-->\s*$/imu)?.[1] || null;
    return {index, number, id, title: section.title, text: section.text, start: section.start, end: section.end};
  });
}

function normalizePlanRevisionEcho(markdown) {
  return String(markdown || "").replace(/\bplan\s*revision\b[^.;\n]*?\b(?:null|\d+)\b/giu, "plan revision назначается orchestrator");
}

function setPlanRevisionMetadata(markdown, revision) {
  const marker = `<!-- sm-plan-revision: ${Number(revision)} -->`;
  const text = String(markdown || "").replace(/\uFEFF/gu, "").replace(/^\s*<!--\s*sm-plan-revision:\s*\d+\s*-->\s*\n?/gimu, "").replace(/\r\n/g, "\n").replace(/^\s+/u, "");
  const heading = text.match(/^#\s+.+$/mu);
  if (!heading) return `${marker}\n${text}`;
  const end = heading.index + heading[0].length;
  return `${text.slice(0, end)}\n${marker}${text.slice(end)}`;
}

function normalizeStepIds(markdown, previousMarkdown = "") {
  let text = normalizePlanRevisionEcho(markdown).replace(/\r\n/g, "\n");
  text=text.replace(/(^## Шаг\s+\d+(?:\.|\s)[\s\S]*?)(?=^## Шаг\s+\d+(?:\.|\s)|^## Финальная проверка|(?![\s\S]))/gimu,block=>{
    if(/^Targets:\s*\S.*$/imu.test(block))return block;
    return block.replace(/^([^\n]*\S)\s+Targets:\s*([^\n]+)$/imu,(_line,prefix,targets)=>`${prefix.trimEnd()}\nTargets: ${targets.trim()}`);
  });
  const previous = parseSteps(previousMarkdown);
  const steps = parseSteps(text).reverse();
  for (const step of steps) {
    let id = step.id;
    if (!id || id === "pending") {
      const continued = previous.find(item => item.title === step.title && item.id && item.id !== "pending");
      id = continued?.id || `step-${crypto.randomUUID()}`;
    }
    const bodyStart = step.text.indexOf("\n") + 1;
    const body = bodyStart > 0 ? step.text.slice(bodyStart) : "";
    const withoutMarker = body.replace(/^\s*<!--\s*sm-step-id:\s*[a-z0-9-]+\s*-->\s*\n?/iu, "");
    const replacement = `${step.text.split("\n")[0]}\n<!-- sm-step-id: ${id} -->\n${withoutMarker}`.trimEnd();
    text = `${text.slice(0, step.start)}${replacement}\n\n${text.slice(step.end).replace(/^\s*/u, "")}`;
  }
  text = normalizeNodeReferences(text);
  return text.replace(/\s+$/u, "") + "\n";
}

function normalizeReferenceKey(value) {
  return String(value || "").trim().replace(/^`|`$/gu, "").replace(/\s+/gu, " ").replace(/[.]$/u, "").toLowerCase();
}

function isEmptyReference(value) {
  return /^(?:none|null|root|top-level|no|not applicable|n\/a|\u043d\u0435\u0442|\u043a\u043e\u0440\u0435\u043d\u044c|\u043e\u0442\u0441\u0443\u0442\u0441\u0442\u0432\u0443\u044e\u0442|\u043d\u0435 \u0442\u0440\u0435\u0431\u0443\u044e\u0442\u0441\u044f)(?:\s|[.,;:\u2013\u2014-]|$)/iu.test(String(value || "").trim());
}

function normalizeNodeReferences(markdown) {
  let text = String(markdown || "");
  const steps = parseSteps(text), aliases = new Map();
  const add = (alias, id) => {
    const key = normalizeReferenceKey(alias);
    if (!key) return;
    if (!aliases.has(key)) aliases.set(key, id);
    else if (aliases.get(key) !== id) aliases.set(key, null);
  };
  for (const step of steps) {
    const name = step.title.replace(/^(?:Шаг|Step)\s+\d+(?:[.\s—-]+)?/iu, "").trim();
    add(step.id, step.id); add(`step-${step.number}`, step.id); add(`Шаг ${step.number}`, step.id); add(`Step ${step.number}`, step.id);
    add(step.title, step.id); add(name, step.id);
  }
  const resolve = value => aliases.get(normalizeReferenceKey(value)) || value.trim();
  const resolveList = value => {
    if (isEmptyReference(value)) return [];
    const whole = aliases.get(normalizeReferenceKey(value));
    if (whole) return [whole];
    const pieces = String(value || "").split(/[,;]/u).map(item => item.trim()).filter(Boolean), resolved = [];
    for (let index = 0; index < pieces.length;) {
      let matched = null;
      for (let end = pieces.length; end > index; end -= 1) {
        const candidate = pieces.slice(index, end).join(", ");
        const id = aliases.get(normalizeReferenceKey(candidate));
        if (id) { matched = {id, end}; break; }
      }
      if (matched) { resolved.push(matched.id); index = matched.end; }
      else { resolved.push(resolve(pieces[index])); index += 1; }
    }
    return resolved;
  };
  for (const step of parseSteps(text).reverse()) {
    const replacement = step.text
      .replace(/^(Parent|Parent ID|Родитель):\s*([^\r\n]+)$/gimu, (line, label, value) => isEmptyReference(value) ? `${label}: none` : `${label}: ${resolve(value)}`)
      .replace(/^(Dependencies|Зависимости):\s*([^\r\n]+)$/gimu, (line, label, value) => isEmptyReference(value) ? `${label}: none` : `${label}: ${resolveList(value).join(", ")}`);
    text = `${text.slice(0, step.start)}${replacement}\n\n${text.slice(step.end).replace(/^\s*/u, "")}`;
  }
  return text;
}

function planError(message) {
  const error = new Error(message);
  error.code = "INVALID_PLAN";
  return error;
}

function structuredStrings(value, field, {required = false} = {}) {
  const values = Array.isArray(value) ? value.map(item => String(item || "").trim()).filter(Boolean) : [];
  if (required && !values.length) throw planError(`Structured plan field ${field} must contain at least one value.`);
  return values;
}

function singleLine(value, field, {required = false} = {}) {
  const text = String(value || "").replace(/[\r\n]+/gu, " ").trim();
  if (required && !text) throw planError(`Structured plan field ${field} is required.`);
  return text;
}

function compileStructuredPlan(definition, {previousMarkdown = ""} = {}) {
  if (!definition || typeof definition !== "object" || Array.isArray(definition)) throw planError("Structured plan must be an object.");
  const title = singleLine(definition.title, "title", {required: true});
  const inputNodes = Array.isArray(definition.nodes) ? definition.nodes : [];
  if (!inputNodes.length) throw planError("Structured plan must contain nodes.");
  if (inputNodes.length > 500) throw planError("Structured plan contains too many nodes.");

  const previousByKey = new Map(parseSteps(previousMarkdown).map(step => {
    const key = step.text.match(/^<!--\s*sm-node-key:\s*([^\r\n]+?)\s*-->$/imu)?.[1]?.trim() || "";
    return key ? [key, step.id] : null;
  }).filter(Boolean));
  const nodes = [], byKey = new Map();
  for (const raw of inputNodes) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw planError("Every structured plan node must be an object.");
    const key = singleLine(raw.key, "nodes[].key", {required: true});
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/u.test(key)) throw planError(`Structured plan node key ${key} is unsafe.`);
    if (byKey.has(key)) throw planError(`Duplicate structured plan node key: ${key}.`);
    const kind = singleLine(raw.kind, `nodes[${key}].kind`, {required: true}).toLowerCase();
    if (!["folder", "block", "leaf"].includes(kind)) throw planError(`Structured plan node ${key} has unsupported kind ${kind}.`);
    const node = {
      key,
      id: previousByKey.get(key) || `step-${crypto.randomUUID()}`,
      kind,
      title: singleLine(raw.title, `nodes[${key}].title`, {required: true}),
      description: singleLine(raw.description, `nodes[${key}].description`),
      parentKey: raw.parentKey == null ? null : singleLine(raw.parentKey, `nodes[${key}].parentKey`),
      dependencyKeys: structuredStrings(raw.dependencyKeys, `nodes[${key}].dependencyKeys`),
      grounds: structuredStrings(raw.grounds, `nodes[${key}].grounds`, {required: true}),
      result: singleLine(raw.result, `nodes[${key}].result`),
      targets: structuredStrings(raw.targets, `nodes[${key}].targets`),
      constraints: structuredStrings(raw.constraints, `nodes[${key}].constraints`),
      prescribedChecks: structuredStrings(raw.prescribedChecks, `nodes[${key}].prescribedChecks`),
      completionCriterion: singleLine(raw.completionCriterion, `nodes[${key}].completionCriterion`)
    };
    if (kind === "leaf") {
      if (!node.result) throw planError(`Structured plan leaf ${key} has no result.`);
      if (!node.constraints.length) throw planError(`Structured plan leaf ${key} has no constraints.`);
      if (!node.prescribedChecks.length) throw planError(`Structured plan leaf ${key} has no prescribed checks.`);
      if (!node.completionCriterion) throw planError(`Structured plan leaf ${key} has no completion criterion.`);
    }
    nodes.push(node); byKey.set(key, node);
  }
  for (const node of nodes) {
    if (node.parentKey) {
      const parent = byKey.get(node.parentKey);
      if (!parent) throw planError(`Structured plan node ${node.key} has unknown parent ${node.parentKey}.`);
      if (parent.kind === "leaf") throw planError(`Structured plan node ${node.key} has leaf parent ${node.parentKey}.`);
    }
    for (const dependencyKey of node.dependencyKeys) {
      const dependency = byKey.get(dependencyKey);
      if (!dependency) throw planError(`Structured plan node ${node.key} has unknown dependency ${dependencyKey}.`);
      if (dependency.kind !== "leaf") throw planError(`Structured plan node ${node.key} depends on structural node ${dependencyKey}.`);
    }
  }

  const lines = [`# ${title}`];
  nodes.forEach((node, index) => {
    lines.push("", `## Шаг ${index + 1}. ${node.title}`, `<!-- sm-step-id: ${node.id} -->`, `<!-- sm-node-key: ${node.key} -->`, `Node-Type: ${node.kind}`, `Parent: ${node.parentKey ? byKey.get(node.parentKey).id : "none"}`, `Основания: ${node.grounds.join("; ")}`);
    if (node.description) lines.push(node.description);
    if (node.kind === "leaf") {
      lines.push(`Result: ${node.result}`, `Dependencies: ${node.dependencyKeys.length ? node.dependencyKeys.map(key => byKey.get(key).id).join(", ") : "none"}`, `Targets: ${node.targets.length ? node.targets.join("; ") : "none"}`, `Constraints: ${node.constraints.join("; ")}`, `Prescribed Checks: ${node.prescribedChecks.join("; ")}`, `Completion Criterion: ${node.completionCriterion}`);
    }
  });
  const finalChecks = structuredStrings(definition.finalChecks, "finalChecks");
  if (finalChecks.length) lines.push("", "# Дополнительные финальные проверки", ...finalChecks.map(item => `- ${item}`));
  const humanChecks = Array.isArray(definition.humanChecks) ? definition.humanChecks : [];
  for (const check of humanChecks) {
    const checkTitle = singleLine(check?.title, "humanChecks[].title", {required: true});
    const action = singleLine(check?.action, `humanChecks[${checkTitle}].action`, {required: true});
    const expected = singleLine(check?.expected, `humanChecks[${checkTitle}].expected`, {required: true});
    lines.push("", `### Проверка пользователем: ${checkTitle}`, "userCheck: true", `Действие: ${action}`, `Ожидаемый результат: ${expected}`);
  }
  const markdown = `${lines.join("\n").trim()}\n`;
  assertPlanDag(markdown, {strict: true});
  return markdown;
}

function listValues(body, label) {
  const line = String(body || "").match(new RegExp(`^${label}:\\s*(.+)$`, "imu"))?.[1] || "";
  if (isEmptyReference(line)) return [];
  return line.split(/[,;]/u).map(value => value.trim().replace(/[.]$/u, "")).filter(Boolean);
}

function firstLineValue(body, labels) {
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const value = String(body || "").match(new RegExp(`^${escaped}:[ \\t]*([^\\r\\n]+)$`, "imu"))?.[1]?.trim();
    if (value) return value;
  }
  return "";
}

function firstListValue(body, labels) {
  const value = firstLineValue(body, labels);
  if (!value || isEmptyReference(value)) return [];
  return value.split(/[,;]/u).map(item => item.trim().replace(/[.]$/u, "")).filter(Boolean);
}

function parsePlanDag(markdown, {strict = false} = {}) {
  const parsed = parseSteps(markdown);
  const nodes = parsed.map(step => {
    const type = firstLineValue(step.text, ["Node-Type", "Node Type", "Тип узла"]).toLowerCase();
    const kind = ["folder", "block"].includes(type) ? type : "leaf";
    const result = firstLineValue(step.text, ["Result", "Expected Result", "Результат", "Наблюдаемый результат"]);
    const dependencies = firstListValue(step.text, ["Dependencies", "Зависимости"]);
    const constraints = firstListValue(step.text, ["Constraints", "Ограничения", "Контракт изменения"]);
    const prescribedChecks = firstListValue(step.text, ["Prescribed Checks", "Checks", "Проверки", "Проверки и evidence"]);
    const completionCriterion = firstLineValue(step.text, ["Completion Criterion", "Done When", "Критерий готовности", "Граница готовности"]);
    const parentValue=firstLineValue(step.text,["Parent","Parent ID","Родитель"]);
    const parentId=!parentValue||isEmptyReference(parentValue)?null:parentValue;
    return {
      id: step.id,
      number: step.number,
      title: step.title,
      text: step.text,
      kind,
      dispatchOnly: kind !== "leaf",
      parentId,
      result: result || (strict || kind !== "leaf" ? "" : step.title),
      dependencies,
      constraints: constraints.length || strict || kind !== "leaf" ? constraints : ["Respect the active task scope."],
      prescribedChecks: prescribedChecks.length || strict || kind !== "leaf" ? prescribedChecks : ["Run the checks prescribed by the active plan."],
      completionCriterion: completionCriterion || (strict || kind !== "leaf" ? "" : "The plan step is implemented and its checks pass.")
    };
  });
  const errors = [], ids = new Set();
  for (const node of nodes) {
    if (!node.id) errors.push(`Plan node ${node.number} has no stable id.`);
    else if (ids.has(node.id)) errors.push(`Duplicate plan node id: ${node.id}.`);
    else ids.add(node.id);
  }
  const byId = new Map(nodes.map(node => [node.id, node]));
  for (const node of nodes) {
    if (node.parentId && !byId.has(node.parentId)) errors.push(`Plan node ${node.id} has unknown parent ${node.parentId}.`);
    if (node.parentId && byId.get(node.parentId)?.kind === "leaf") errors.push(`Plan node ${node.id} has leaf parent ${node.parentId}; Parent must reference a structural folder or block.`);
    for (const dependency of node.dependencies) {
      if (!byId.has(dependency)) errors.push(`Plan node ${node.id} has unknown dependency ${dependency}.`);
      else if (byId.get(dependency).kind !== "leaf") errors.push(`Plan node ${node.id} depends on dispatch-only node ${dependency}; Dependencies must reference executable leaves.`);
    }
    if (node.kind === "leaf") {
      if (!node.result) errors.push(`Plan leaf ${node.id} has no result.`);
      if (!node.constraints.length) errors.push(`Plan leaf ${node.id} has no constraints.`);
      if (!node.prescribedChecks.length) errors.push(`Plan leaf ${node.id} has no prescribed checks.`);
      if (!node.completionCriterion) errors.push(`Plan leaf ${node.id} has no completion criterion.`);
    }
  }
  const visiting = new Set(), visited = new Set();
  function visit(id) {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    for (const dependency of byId.get(id)?.dependencies || []) if (visit(dependency)) return true;
    visiting.delete(id); visited.add(id); return false;
  }
  if ([...byId.keys()].some(visit)) errors.push("Plan dependency graph contains a cycle.");
  return {schemaVersion: "PlanDag.v1", valid: errors.length === 0, errors, nodes, leaves: nodes.filter(node => node.kind === "leaf")};
}

function assertPlanDag(markdown, options = {}) {
  const dag = parsePlanDag(markdown, options);
  if (!dag.valid) {
    const error = new Error(`PlanDag validation failed: ${dag.errors.join(" ")}`);
    error.code = "INVALID_PLAN";
    throw error;
  }
  return dag;
}

function dependencyClosure(dag, nodeId) {
  const byId = new Map((dag?.nodes || []).map(node => [node.id, node]));
  if (!byId.has(nodeId)) throw Object.assign(new Error(`Unknown plan leaf: ${nodeId}.`), {code: "INVALID_SCOPE"});
  const result = [], seen = new Set();
  function add(id) {
    for (const dependency of byId.get(id)?.dependencies || []) add(dependency);
    if (!seen.has(id)) { seen.add(id); result.push(id); }
  }
  add(nodeId);
  return result;
}

function readyPlanLeaves(dag, completedIds = [], requestedId = null) {
  const completed = new Set(completedIds || []);
  return (dag?.leaves || []).filter(node => (!requestedId || node.id === requestedId) && !completed.has(node.id) && node.dependencies.every(dependency => completed.has(dependency)));
}

function immutableExecutionSnapshot({task, manifests = {}, planDag, baseline = {}, createdAt = new Date().toISOString()} = {}) {
  if (!task?.taskId || !task?.selectedRunId || !Number.isInteger(task?.transferRevision)) throw Object.assign(new Error("Execution snapshot requires exact task/run/transfer identity."), {code: "PROTOCOL_ERROR"});
  const documentBindings = {};
  for (const level of ["IDEA", "TECH", "PLAN"]) {
    const manifest = manifests[level];
    if (manifest) documentBindings[level] = {revision: manifest.revision, manifestHash: manifest.manifestHash, rootHash: manifest.rootHash, owner: manifest.owner};
  }
  const body = {
    schemaVersion: "ExecutionSnapshot.v1",
    taskId: task.taskId,
    runId: task.selectedRunId,
    projectId: task.projectId,
    thinkerWorkspaceId: task.thinkerWorkspaceId,
    ideaLineageId: task.ideaLineageId,
    transferRevision: task.transferRevision,
    route: task.transferRoute || "PROJECT",
    documentBindings,
    baseline: {revision: baseline.revision ?? null, fingerprint: baseline.fingerprint ?? null, ownerEpoch: baseline.ownerEpoch ?? null},
    plan: {dagHash: `sha256:${crypto.createHash("sha256").update(JSON.stringify(planDag)).digest("hex")}`, leaves: (planDag?.leaves || []).map(node => ({id: node.id, result: node.result, dependencies: [...node.dependencies], constraints: [...node.constraints], prescribedChecks: [...node.prescribedChecks], completionCriterion: node.completionCriterion}))},
    createdAt
  };
  body.snapshotHash = `sha256:${crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex")}`;
  return deepFreeze(body);
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function subsectionBody(body,label){
  const expression=new RegExp(`^###\\s+${label}\\s*$`,"imu"),match=expression.exec(String(body||""));
  if(!match)return null;
  const tail=String(body).slice(match.index+match[0].length).replace(/^\s*/u,"");
  const next=tail.search(/^###\s+/mu);
  return (next<0?tail:tail.slice(0,next)).trim();
}

class WorkflowPlanValidator {
  validate(markdown, options = {}) {
    const text = String(markdown || "");
    const errors = [];
    const steps = parseSteps(text);
    if (!steps.length) errors.push("План не содержит смысловых шагов.");
    const ids = new Set();
    for (const step of steps) {
      if (!step.id || step.id === "pending") errors.push(`Шаг ${step.number} не имеет опубликованного sm-step-id.`);
      else if (ids.has(step.id)) errors.push(`Повторяется sm-step-id ${step.id}.`);
      else ids.add(step.id);
      const body=step.text.replace(/^##[^\n]*\n?/u,"").replace(/^<!--\s*sm-step-id:[^\n]+-->\s*/iu,"").trim();
      if(body.length<12)errors.push(`Шаг ${step.number} не объясняет, что нужно получить.`);
      if (options.foundation) {
        const foundationLine = step.text.match(/^Основания:\s*(.+)$/imu)?.[1]?.trim() || "";
        const allowedRefs = (options.foundation.refs || []).map(ref => ref.sourceId || (ref.path ? path.basename(ref.path) : "")).filter(Boolean);
        if (!foundationLine) errors.push(`Шаг ${step.number} не содержит короткую строку «Основания: ...».`);
        else if (allowedRefs.length && !allowedRefs.some(ref => foundationLine.includes(ref))) errors.push(`Шаг ${step.number} не ссылается ни на одно действующее основание задачи.`);
      }
      for (const dependency of listValues(step.text, "Зависимости")) if (!steps.some(candidate => candidate.id === dependency)) errors.push(`Шаг ${step.number}: неизвестная зависимость ${dependency}.`);
    }
    const graph = new Map(steps.map(step => [step.id, listValues(step.text, "Зависимости")]));
    const visiting = new Set(), visited = new Set();
    const visit = id => { if (visiting.has(id)) return true; if (visited.has(id)) return false; visiting.add(id); for (const dep of graph.get(id) || []) if (graph.has(dep) && visit(dep)) return true; visiting.delete(id); visited.add(id); return false; };
    if ([...graph.keys()].some(visit)) errors.push("Зависимости шагов содержат цикл.");
    if (options.foundation) {
      const allowedRefs = (options.foundation.refs || []).map(ref => ref.sourceId || (ref.path ? path.basename(ref.path) : "")).filter(Boolean);
      if (!allowedRefs.length) errors.push("У задачи нет действующего адресуемого основания.");
      else if (!allowedRefs.some(ref => text.includes(ref))) errors.push("План не ссылается на действующее основание задачи.");
    }
    if (options.semantic) {
      // Match the store publication boundary for legacy Markdown plans. New
      // structured plans are compiled with strict leaf contracts above, while
      // compatibility input must not acquire new mandatory prose fields.
      const dag = parsePlanDag(text, {strict: false});
      for (const error of dag.errors) if (!errors.includes(error)) errors.push(error);
    }
    return {valid: errors.length === 0, errors, steps};
  }
  assert(markdown, options) { const result = this.validate(markdown, options); if (!result.valid) { const error = new Error(`PlanContract не прошёл проверку: ${result.errors.join(" ")}`); error.code = "INVALID_PLAN"; throw error; } return result; }
}

function valueAfter(body, label) {
  const expression = new RegExp(`^${label}:\\s*(.+)$`, "imu");
  return String(body || "").match(expression)?.[1]?.trim() || "";
}

function parseHumanChecks(markdown) {
  const text = String(markdown || "").replace(/\r\n/g, "\n");
  const matches = [];
  const expression = /^### Проверка пользователем:\s*(.+)$/gimu;
  let match;
  while ((match = expression.exec(text))) matches.push({title: match[1].trim(), start: match.index, bodyStart: expression.lastIndex});
  return matches.map((entry, index) => {
    const end = matches[index + 1]?.start ?? text.length;
    const body = text.slice(entry.bodyStart, end).split(/^#{1,3}\s+/m)[0];
    if (!/^userCheck:\s*true\s*$/imu.test(body)) return null;
    const action = valueAfter(body, "Действие");
    const expected = valueAfter(body, "Ожидаемый результат");
    if (!action || !expected) return null;
    const key = crypto.createHash("sha256").update(`${entry.title}\n${action}\n${expected}`).digest("hex").slice(0, 16);
    return {key, title: entry.title, action, expected, start: entry.start, end};
  }).filter(Boolean);
}

function replaceStep(markdown, stepNumber, nextText, activeStepIndex = -1) {
  const text = String(markdown || "").replace(/\r\n/g, "\n");
  const steps = parseSteps(text);
  const targetIndex = steps.findIndex(step => step.number === Number(stepNumber));
  if (targetIndex < 0) throw new Error(`Шаг ${stepNumber} не найден в plan.md.`);
  if (targetIndex <= activeStepIndex) throw new Error("Текущий или уже завершённый шаг нельзя менять через редактор будущих шагов.");
  const target = steps[targetIndex];
  let replacement = String(nextText || "").trim();
  if (!/^## Шаг\s+\d+(?:\.|\s|$)/iu.test(replacement)) throw new Error("Раздел должен начинаться заголовком «## Шаг N. …».");
  if (target.id && !/<!--\s*sm-step-id:/iu.test(replacement)) replacement = replacement.replace(/^(##[^\n]+)\n?/u, `$1\n<!-- sm-step-id: ${target.id} -->\n`);
  if (target.id && /<!--\s*sm-step-id:\s*([a-z0-9-]+)/iu.test(replacement)) replacement = replacement.replace(/<!--\s*sm-step-id:\s*[a-z0-9-]+\s*-->/iu, `<!-- sm-step-id: ${target.id} -->`);
  return `${text.slice(0, target.start)}${replacement}\n\n${text.slice(target.end).replace(/^\s+/, "")}`.replace(/\s+$/, "") + "\n";
}

function isJsonPlanPath(file) {
  return path.extname(String(file || "")).toLowerCase() === ".json";
}

function jsonArtifactKind(file, value) {
  const name=path.basename(String(file||"")).toUpperCase();
  if(name==="PLAN.JSON")return "plan";
  if(name==="VERIFICATION_PLAN.JSON")return "verification";
  if(value&&Object.prototype.hasOwnProperty.call(value,"group_number"))return "group";
  return "unknown";
}

function assertPlainObject(value,label) {
  if(!value||typeof value!=="object"||Array.isArray(value))throw planError(`${label} must be an object.`);
}

function onlyJsonKeys(value,allowed,label){const extras=Object.keys(value).filter(key=>!allowed.includes(key));if(extras.length)throw planError(`${label} contains unsupported fields: ${extras.join(", ")}.`);}
function validateJsonGround(value,label){assertPlainObject(value,label);onlyJsonKeys(value,["document","headings"],label);singleLine(value.document,`${label}.document`,{required:true});if(!Array.isArray(value.headings)||!value.headings.length)throw planError(`${label}.headings must not be empty.`);value.headings.forEach((heading,index)=>singleLine(heading,`${label}.headings[${index}]`,{required:true}));}

function validateJsonPlanArtifact(value, {file = "PLAN.json"} = {}) {
  assertPlainObject(value,path.basename(file));
  if(Number(value.schema_version)!==1)throw planError(`${path.basename(file)} schema_version must be 1.`);
  const kind=jsonArtifactKind(file,value);
  if(kind==="plan"){
    onlyJsonKeys(value,["schema_version","profile","title","strategy","invariants","groups","coverage"],"PLAN.json");
    if(!["standard","detailed"].includes(value.profile))throw planError("PLAN.json profile must be standard or detailed.");
    singleLine(value.title,"PLAN.json.title",{required:true});singleLine(value.strategy,"PLAN.json.strategy",{required:true});
    if(!Array.isArray(value.invariants))throw planError("PLAN.json invariants must be an array.");
    if(!Array.isArray(value.groups)||!value.groups.length)throw planError("PLAN.json groups must not be empty.");
    value.groups.forEach((group,index)=>{assertPlainObject(group,`PLAN.json.groups[${index}]`);onlyJsonKeys(group,["number","title","purpose"],`PLAN.json.groups[${index}]`);if(Number(group.number)!==index+1)throw planError("PLAN.json group numbers must be sequential from 1.");singleLine(group.title,`PLAN.json.groups[${index}].title`,{required:true});singleLine(group.purpose,`PLAN.json.groups[${index}].purpose`,{required:true});});
    if(!Array.isArray(value.coverage)||!value.coverage.length)throw planError("PLAN.json coverage must not be empty.");
    value.coverage.forEach((entry,index)=>{assertPlainObject(entry,`PLAN.json.coverage[${index}]`);onlyJsonKeys(entry,["requirement","groups","technical_references"],`PLAN.json.coverage[${index}]`);singleLine(entry.requirement,`PLAN.json.coverage[${index}].requirement`,{required:true});if(!Array.isArray(entry.groups)||!entry.groups.length||entry.groups.some(number=>!value.groups.some(group=>Number(group.number)===Number(number))))throw planError(`PLAN.json.coverage[${index}].groups contains no valid group.`);if(!Array.isArray(entry.technical_references)||!entry.technical_references.length)throw planError(`PLAN.json.coverage[${index}].technical_references must not be empty.`);entry.technical_references.forEach((ground,groundIndex)=>validateJsonGround(ground,`PLAN.json.coverage[${index}].technical_references[${groundIndex}]`));});
  }else if(kind==="group"){
    onlyJsonKeys(value,["schema_version","group_number","title","purpose","steps"],"group JSON");
    if(!Number.isInteger(Number(value.group_number))||Number(value.group_number)<1)throw planError("Group JSON requires a positive group_number.");
    singleLine(value.title,"group.title",{required:true});singleLine(value.purpose,"group.purpose",{required:true});
    if(!Array.isArray(value.steps)||!value.steps.length)throw planError("Group JSON steps must not be empty.");
    value.steps.forEach((step,index)=>{assertPlainObject(step,`group.steps[${index}]`);onlyJsonKeys(step,["number","title","implementation","grounds","protect"],`group.steps[${index}]`);if(Number(step.number)!==index+1)throw planError("Group step numbers must be sequential from 1.");singleLine(step.title,`group.steps[${index}].title`,{required:true});singleLine(step.implementation,`group.steps[${index}].implementation`,{required:true});if(!Array.isArray(step.grounds)||!step.grounds.length)throw planError(`group.steps[${index}].grounds must not be empty.`);step.grounds.forEach((ground,groundIndex)=>validateJsonGround(ground,`group.steps[${index}].grounds[${groundIndex}]`));if(step.protect!=null&&typeof step.protect!=="string")throw planError(`group.steps[${index}].protect must be a string.`);});
  }else if(kind==="verification"){
    onlyJsonKeys(value,["schema_version","title","preconditions","checks","unavailable_environment_policy"],"VERIFICATION_PLAN.json");singleLine(value.title,"VERIFICATION_PLAN.json.title",{required:true});if(!Array.isArray(value.preconditions))throw planError("VERIFICATION_PLAN.json preconditions must be an array.");singleLine(value.unavailable_environment_policy,"VERIFICATION_PLAN.json.unavailable_environment_policy",{required:true});
    if(!Array.isArray(value.checks)||!value.checks.length)throw planError("VERIFICATION_PLAN.json checks must not be empty.");
    value.checks.forEach((check,index)=>{assertPlainObject(check,`verification.checks[${index}]`);onlyJsonKeys(check,["number","title","procedure","expected_result","technical_references","requires_running_application","requires_visual_evidence"],`verification.checks[${index}]`);if(Number(check.number)!==index+1)throw planError("Verification check numbers must be sequential from 1.");singleLine(check.title,`verification.checks[${index}].title`,{required:true});singleLine(check.procedure,`verification.checks[${index}].procedure`,{required:true});singleLine(check.expected_result,`verification.checks[${index}].expected_result`,{required:true});if(!Array.isArray(check.technical_references)||!check.technical_references.length)throw planError(`verification.checks[${index}].technical_references must not be empty.`);check.technical_references.forEach((ground,groundIndex)=>validateJsonGround(ground,`verification.checks[${index}].technical_references[${groundIndex}]`));for(const key of ["requires_running_application","requires_visual_evidence"])if(check[key]!=null&&typeof check[key]!=="boolean")throw planError(`verification.checks[${index}].${key} must be boolean.`);});
  }else throw planError(`Unsupported JSON plan artifact: ${path.basename(file)}.`);
  return value;
}

function jsonGroupPath(planFile, number) {
  return path.join(path.dirname(planFile),"groups",`${String(number).padStart(2,"0")}.json`);
}

async function readJsonArtifact(file) {
  const text=await readText(file,"");
  if(!text.trim())return null;
  try{return JSON.parse(text);}catch(error){throw Object.assign(planError(`${path.basename(file)} contains invalid JSON: ${error.message}`),{cause:error});}
}

function legacyStructuredPlanToJson(definition, previousMarkdown="") {
  const markdown=compileStructuredPlan(definition,{previousMarkdown}),dag=assertPlanDag(markdown,{strict:true}),leaves=dag.leaves;
  const groups=leaves.map((leaf,index)=>({number:index+1,title:leaf.title.replace(/^(?:Шаг|Step)\s+\d+(?:[.\s—-]+)?/iu,"")||leaf.title,purpose:leaf.result||leaf.title}));
  const plan={schema_version:1,profile:"standard",title:singleLine(definition.title,"title",{required:true}),strategy:"Выполнить группы последовательно в порядке PLAN.json.",invariants:[...new Set(leaves.flatMap(leaf=>leaf.constraints||[]))],groups,coverage:[{requirement:"Полностью выполнить опубликованный план",groups:groups.map(group=>group.number),technical_references:[{document:"task-basis.md",headings:["Задача"]}]}]};
  const groupDocuments=leaves.map((leaf,index)=>({schema_version:1,group_number:index+1,title:groups[index].title,purpose:groups[index].purpose,steps:[{number:1,title:groups[index].title,implementation:leaf.result||leaf.text,grounds:(leaf.text.match(/^Основания:\s*(.+)$/imu)?.[1]||"task-basis.md").split(/[,;]/u).map(document=>({document:document.trim(),headings:["Задача"]})),protect:(leaf.constraints||[]).join("; ")}]}));
  return {plan,groupDocuments};
}

function legacyMarkdownPlanToJson(markdown,previousMarkdown="") {
  const normalized=normalizeStepIds(markdown,previousMarkdown),dag=parsePlanDag(normalized,{strict:false}),leaves=dag.leaves;
  if(!leaves.length)throw planError("Legacy plan has no executable steps.");
  const groups=leaves.map((leaf,index)=>({number:index+1,title:leaf.title.replace(/^(?:Шаг|Step)\s+\d+(?:[.\s—-]+)?/iu,"")||leaf.title,purpose:leaf.result||leaf.title}));
  const plan={schema_version:1,profile:"standard",title:String(normalized.match(/^#\s+(.+)$/mu)?.[1]||"План внедрения").trim(),strategy:"Выполнить группы последовательно в порядке PLAN.json.",invariants:[...new Set(leaves.flatMap(leaf=>leaf.constraints||[]))],groups,coverage:[{requirement:"Полностью выполнить опубликованный план",groups:groups.map(group=>group.number),technical_references:[{document:"task-basis.md",headings:["Задача"]}]}]};
  const groupDocuments=leaves.map((leaf,index)=>({schema_version:1,group_number:index+1,title:groups[index].title,purpose:groups[index].purpose,steps:[{number:1,title:groups[index].title,implementation:leaf.result||leaf.title,grounds:[{document:"task-basis.md",headings:["Задача"]}],protect:(leaf.constraints||[]).join("; ")}]}));
  return {plan,groupDocuments};
}

async function jsonPlanSteps(file) {
  const plan=validateJsonPlanArtifact(await readJsonArtifact(file),{file});
  const result=[];let previous=null;
  for(const group of plan.groups){
    const groupFile=jsonGroupPath(file,group.number),document=validateJsonPlanArtifact(await readJsonArtifact(groupFile),{file:groupFile});
    if(Number(document.group_number)!==Number(group.number)||document.title!==group.title||document.purpose!==group.purpose)throw planError(`Group ${group.number} does not match PLAN.json.`);
    for(const step of document.steps){
      const id=`g${String(group.number).padStart(2,"0")}-s${String(step.number).padStart(2,"0")}`;
      const text=JSON.stringify({group:{number:group.number,title:group.title,purpose:group.purpose},step},null,2);
      result.push({id,stepId:id,index:result.length,number:result.length+1,title:step.title,text,kind:"leaf",dispatchOnly:false,parentId:null,result:step.implementation,dependencies:previous?[previous]:[],constraints:step.protect?[step.protect]:["Сохранить поведение вне границ текущего шага."],prescribedChecks:["Проверить критерии и основания текущего шага."],completionCriterion:`Результат шага «${step.title}» реализован и проверен.`,grounds:step.grounds,groupNumber:Number(group.number),stepNumber:Number(step.number),groupDocument:groupFile});
      previous=id;
    }
  }
  return result;
}

async function jsonPlanDag(file) {
  const leaves=await jsonPlanSteps(file);
  return {schemaVersion:"JsonPlanDag.v1",valid:true,errors:[],nodes:leaves,leaves};
}

class WorkflowPlan {
  constructor({validator = new WorkflowPlanValidator()} = {}) { this.validator = validator; }
  async read(file) {
    return readText(file, "");
  }

  async exists(file) {
    try {
      await fs.access(file);
      return true;
    } catch (_) {
      return false;
    }
  }

  async write(file, markdown, {previousMarkdown = "", validate = false, validationOptions = {}} = {}) {
    if(isJsonPlanPath(file)){
      let value=typeof markdown==="string"?null:markdown;
      if(typeof markdown==="string"){
        try{value=JSON.parse(markdown);}catch(_){const converted=legacyMarkdownPlanToJson(markdown,previousMarkdown),targetKind=jsonArtifactKind(file,null);if(targetKind==="plan"){value=converted.plan;await fs.mkdir(path.join(path.dirname(file),"groups"),{recursive:true});for(const group of converted.groupDocuments)await writeTextAtomic(jsonGroupPath(file,group.group_number),`${JSON.stringify(group,null,2)}\n`);}else if(path.basename(path.dirname(file)).toLowerCase()==="groups"){const number=Number(path.basename(file,".json"));value=converted.groupDocuments.find(group=>Number(group.group_number)===number)||converted.groupDocuments[0];}else throw planError(`${path.basename(file)} requires its native JSON contract.`);}
      }
      validateJsonPlanArtifact(value,{file});await writeTextAtomic(file,`${JSON.stringify(value,null,2)}\n`);return this.read(file);
    }
    const normalized = normalizeStepIds(markdown, previousMarkdown);
    if (validate) this.validator.assert(normalized, validationOptions);
    await writeTextAtomic(file, normalized);
    return this.read(file);
  }

  async publish(file, {structuredPlan = null, markdown = ""} = {}) {
    if(isJsonPlanPath(file)){
      if(!structuredPlan)throw planError("JSON plan publication requires planJson.");
      if(structuredPlan.plan&&Array.isArray(structuredPlan.groups)){
        const planDocument=validateJsonPlanArtifact(structuredPlan.plan,{file}),byNumber=new Map(structuredPlan.groups.map(group=>[Number(group?.group_number),group]));
        if(byNumber.size!==planDocument.groups.length)throw planError("JSON plan package must contain exactly one document for every PLAN.json group.");
        await fs.mkdir(path.join(path.dirname(file),"groups"),{recursive:true});
        for(const group of planDocument.groups){const document=byNumber.get(Number(group.number));validateJsonPlanArtifact(document,{file:jsonGroupPath(file,group.number)});if(document.title!==group.title||document.purpose!==group.purpose)throw planError(`Group ${group.number} does not match PLAN.json.`);await writeTextAtomic(jsonGroupPath(file,group.number),`${JSON.stringify(document,null,2)}\n`);}
        await writeTextAtomic(file,`${JSON.stringify(planDocument,null,2)}\n`);return this.read(file);
      }
      const kind=jsonArtifactKind(file,structuredPlan);
      if(kind!=="unknown"){validateJsonPlanArtifact(structuredPlan,{file});await writeTextAtomic(file,`${JSON.stringify(structuredPlan,null,2)}\n`);return this.read(file);}
      const converted=legacyStructuredPlanToJson(structuredPlan,"");await fs.mkdir(path.join(path.dirname(file),"groups"),{recursive:true});for(const group of converted.groupDocuments)await writeTextAtomic(jsonGroupPath(file,group.group_number),`${JSON.stringify(group,null,2)}\n`);await writeTextAtomic(file,`${JSON.stringify(converted.plan,null,2)}\n`);return this.read(file);
    }
    return withFileLock(file, async () => {
      const previous = await readTextUnlocked(file, "");
      const candidate = structuredPlan
        ? compileStructuredPlan(structuredPlan, {previousMarkdown: previous})
        : normalizeStepIds(String(markdown || ""), previous);
      assertPlanDag(candidate, {strict: true});
      await writeTextAtomicUnlocked(file, candidate);
      return candidate;
    });
  }

  validate(markdown, options) { return this.validator.validate(markdown, options); }

  async steps(file) {
    if(isJsonPlanPath(file))return jsonPlanSteps(file);
    return parseSteps(await this.read(file));
  }

  async dag(file, options = {}) {
    if(isJsonPlanPath(file))return jsonPlanDag(file);
    return assertPlanDag(await this.read(file), options);
  }

  async humanChecks(file) {
    if(isJsonPlanPath(file))return [];
    return parseHumanChecks(await this.read(file));
  }

  async updateFutureStep(file, stepNumber, text, activeStepIndex) {
    if(isJsonPlanPath(file))throw Object.assign(new Error("Принятый JSON-план неизменяем; создайте новый запуск с другим планом."),{code:"IMMUTABLE_PLAN"});
    const current = await this.read(file);
    const updated = replaceStep(current, stepNumber, text, activeStepIndex);
    await this.write(file, updated);
    return {markdown: updated, steps: parseSteps(updated)};
  }
}

module.exports = {WorkflowPlan, WorkflowPlanValidator, parseSteps, parsePlanDag, assertPlanDag, dependencyClosure, readyPlanLeaves, immutableExecutionSnapshot, parseHumanChecks, replaceStep, normalizeStepIds, normalizePlanRevisionEcho, setPlanRevisionMetadata, compileStructuredPlan, readText, writeTextAtomic,isJsonPlanPath,validateJsonPlanArtifact,jsonPlanSteps,jsonPlanDag,jsonGroupPath};
