"use strict";

const path = require("path");
const crypto = require("crypto");

const DOCUMENT_KINDS = Object.freeze({
  CURRENT_TASK: "CurrentTask.v1",
  DIRECT_ORDER: "DirectOrder.v1",
  TECH_MANIFEST: "TechManifest.v1",
  PLAN_MAP: "PlanMap.v1",
  PLAN_GROUP: "PlanGroup.v1",
  PLAN_MANIFEST: "PlanManifest.v1",
  VERIFICATION_PLAN: "VerificationPlan.v1"
});

const MODEL_AUTHORED_KINDS = Object.freeze([
  "CURRENT_TASK", "DIRECT_ORDER", "PLAN_MAP", "PLAN_GROUP", "VERIFICATION_PLAN"
]);

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function objectSchema(required, properties) {
  return {type: "object", additionalProperties: false, required, properties};
}
function authoredSchema(required,properties){return {type:"object",additionalProperties:true,required,properties};}

const textSchema = maximum => ({type: "string", minLength: 1, maxLength: maximum});
const stringArraySchema = (maximum = 100) => ({
  type: "array", maxItems: maximum, items: textSchema(4096)
});
const relativePathSchema = extension => ({
  type: "string",
  minLength: 1,
  maxLength: 1024,
  pattern: extension === ".md"
    ? "^(?![A-Za-z]:)(?!/)(?!.*(?:^|/)\\.\\.(?:/|$))[^\\\\\\0]+\\.md$"
    : "^(?![A-Za-z]:)(?!/)(?!.*(?:^|/)\\.\\.(?:/|$))[^\\\\\\0]+\\.json$"
});
const hashSchema = {type: "string", pattern: "^sha256:[a-f0-9]{64}$"};
const positiveRevisionSchema = {type: "integer", minimum: 1};
const dateTimeSchema = {type: "string", format: "date-time"};
const technicalSectionsSchema = {
  type: "array",
  minItems: 1,
  maxItems: 100,
  items: authoredSchema(["document", "headings"], {
    document: relativePathSchema(".md"),
    headings: {...stringArraySchema(), minItems: 1, uniqueItems: true}
  })
};

const semanticTaskProperties = schemaVersion => ({
  schemaVersion: {const: schemaVersion},
  title: textSchema(512),
  instruction: textSchema(32768),
  expectedResult: textSchema(32768),
  materials: stringArraySchema(),
  protect: stringArraySchema()
});

const DOCUMENT_SCHEMAS = deepFreeze({
  CURRENT_TASK: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "vsc://project-workflow/schemas/current-task.v1.json",
    ...objectSchema(
      ["schemaVersion", "title", "instruction", "expectedResult", "materials", "protect"],
      semanticTaskProperties(DOCUMENT_KINDS.CURRENT_TASK)
    ),
    "x-authority": "model"
  },
  DIRECT_ORDER: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "vsc://project-workflow/schemas/direct-order.v1.json",
    ...objectSchema(
      ["schemaVersion", "title", "instruction", "expectedResult", "materials", "protect"],
      semanticTaskProperties(DOCUMENT_KINDS.DIRECT_ORDER)
    ),
    "x-authority": "model"
  },
  TECH_MANIFEST: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "vsc://project-workflow/schemas/tech-manifest.v1.json",
    ...objectSchema(["schemaVersion", "revision", "documents", "createdAt"], {
      schemaVersion: {const: DOCUMENT_KINDS.TECH_MANIFEST},
      revision: {...positiveRevisionSchema, "x-systemOwned": true},
      documents: {
        type: "array", minItems: 1, maxItems: 1000,
        items: objectSchema(["path", "headings", "hash"], {
          path: {...relativePathSchema(".md"), "x-systemOwned": true},
          headings: {...stringArraySchema(1000), minItems: 1, uniqueItems: true, "x-systemOwned": true},
          hash: {...hashSchema, "x-systemOwned": true}
        })
      },
      createdAt: dateTimeSchema
    }),
    "x-authority": "runtime"
  },
  PLAN_MAP: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "vsc://project-workflow/schemas/plan-map.v1.json",
    ...authoredSchema(["schemaVersion", "title", "groups"], {
      schemaVersion: {const: DOCUMENT_KINDS.PLAN_MAP},
      title: textSchema(512),
      groups: {
        type: "array", minItems: 1, maxItems: 100,
        items: authoredSchema(["file", "title", "purpose"], {
          file: {...relativePathSchema(".json"), pattern: "^groups/[0-9]{2,}\\.json$"},
          title: textSchema(512),
          purpose: textSchema(4096)
        })
      }
    }),
    "x-authority": "model"
  },
  PLAN_GROUP: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "vsc://project-workflow/schemas/plan-group.v1.json",
    ...authoredSchema(["schemaVersion", "title", "purpose", "protect", "steps"], {
      schemaVersion: {const: DOCUMENT_KINDS.PLAN_GROUP},
      title: textSchema(512),
      purpose: textSchema(4096),
      protect: stringArraySchema(),
      steps: {
        type: "array", minItems: 1, maxItems: 1000,
        items: authoredSchema(["title", "implementation", "technicalSections", "protect"], {
          title: textSchema(512),
          implementation: textSchema(32768),
          technicalSections: technicalSectionsSchema,
          protect: stringArraySchema()
        })
      }
    }),
    "x-authority": "model"
  },
  PLAN_MANIFEST: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "vsc://project-workflow/schemas/plan-manifest.v1.json",
    ...objectSchema(
      ["schemaVersion", "manifestRevision", "techRevision", "profile", "promptProvenance", "groups", "orderedStepIds", "createdAt"],
      {
        schemaVersion: {const: DOCUMENT_KINDS.PLAN_MANIFEST},
        manifestRevision: {...positiveRevisionSchema, "x-systemOwned": true},
        techRevision: {...positiveRevisionSchema, "x-systemOwned": true},
        profile: {enum: ["standard", "high_guidance"], "x-systemOwned": true},
        promptProvenance: objectSchema(
          ["buildPromptId", "coveragePromptId", "executionPromptId", "promptSetVersion"],
          {
            buildPromptId: {...textSchema(256), "x-systemOwned": true}, coveragePromptId: {...textSchema(256), "x-systemOwned": true},
            executionPromptId: {...textSchema(256), "x-systemOwned": true}, promptSetVersion: {...textSchema(256), "x-systemOwned": true}
          }
        ),
        groups: {
          type: "array", minItems: 1, maxItems: 100,
          items: objectSchema(["groupId", "path", "hash", "stepIds"], {
            groupId: {...textSchema(200), "x-systemOwned": true},
            path: {...relativePathSchema(".json"), pattern: "^groups/[0-9]{2,}\\.json$", "x-systemOwned": true},
            hash: {...hashSchema, "x-systemOwned": true},
            stepIds: {...stringArraySchema(1000), minItems: 1, uniqueItems: true, "x-systemOwned": true}
          })
        },
        orderedStepIds: {...stringArraySchema(100000), minItems: 1, uniqueItems: true, "x-systemOwned": true},
        createdAt: {...dateTimeSchema, "x-systemOwned": true}
      }
    ),
    "x-authority": "runtime"
  },
  VERIFICATION_PLAN: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "vsc://project-workflow/schemas/verification-plan.v1.json",
    ...authoredSchema(["schemaVersion", "checks"], {
      schemaVersion: {const: DOCUMENT_KINDS.VERIFICATION_PLAN},
      checks: {
        type: "array", minItems: 1, maxItems: 1000,
        items: authoredSchema(
          ["title", "procedure", "expectedResult", "technicalSections", "requiresApplication", "requiresVisualEvidence"],
          {
            title: textSchema(512), procedure: textSchema(32768), expectedResult: textSchema(32768),
            technicalSections: technicalSectionsSchema,
            requiresApplication: {type: "boolean"}, requiresVisualEvidence: {type: "boolean"},
            userAcceptanceRequired:{type:"boolean"}
          }
        )
      }
    }),
    "x-authority": "model"
  }
});

const HEX_HASH = /^sha256:[a-f0-9]{64}$/u;
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

function documentError(message) {
  const error = new Error(message);
  error.code = "PROJECT_DOCUMENT_INVALID";
  return error;
}

function fail(location, message) { throw documentError(`${location}: ${message}`); }
function isObject(value) { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function own(value, key) { return Object.prototype.hasOwnProperty.call(value, key); }

function validateSchema(schema, value, location = "$") {
  if (own(schema, "const") && value !== schema.const) fail(location, `expected ${schema.const}.`);
  if (schema.enum && !schema.enum.includes(value)) fail(location, `expected one of ${schema.enum.join(", ")}.`);
  if (schema.type === "object") {
    if (!isObject(value)) fail(location, "expected object.");
    for (const key of schema.required || []) if (!own(value, key)) fail(`${location}.${key}`, "field is required.");
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) if (!own(schema.properties || {}, key)) fail(`${location}.${key}`, "unknown field.");
    }
    for (const [key, childSchema] of Object.entries(schema.properties || {})) {
      if (own(value, key)) validateSchema(childSchema, value[key], `${location}.${key}`);
    }
    return;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) fail(location, "expected array.");
    if (schema.minItems != null && value.length < schema.minItems) fail(location, `must contain at least ${schema.minItems} item(s).`);
    if (schema.maxItems != null && value.length > schema.maxItems) fail(location, `must contain at most ${schema.maxItems} item(s).`);
    if (schema.uniqueItems && new Set(value.map(item => JSON.stringify(item))).size !== value.length) fail(location, "items must be unique.");
    value.forEach((item, index) => validateSchema(schema.items, item, `${location}[${index}]`));
    return;
  }
  if (schema.type === "string") {
    if (typeof value !== "string") fail(location, "expected string.");
    if (schema.minLength != null && value.trim().length < schema.minLength) fail(location, "expected non-empty string.");
    if (schema.maxLength != null && value.length > schema.maxLength) fail(location, `exceeds ${schema.maxLength} characters.`);
    if (schema.pattern && !(new RegExp(schema.pattern, "u")).test(value)) fail(location, "does not match the required format.");
    if (schema.format === "date-time" && Number.isNaN(Date.parse(value))) fail(location, "expected ISO date-time.");
    return;
  }
  if (schema.type === "integer") {
    if (!Number.isSafeInteger(value)) fail(location, "expected safe integer.");
    if (schema.minimum != null && value < schema.minimum) fail(location, `must be at least ${schema.minimum}.`);
    if (schema.maximum != null && value > schema.maximum) fail(location, `must be at most ${schema.maximum}.`);
    return;
  }
  if (schema.type === "boolean" && typeof value !== "boolean") fail(location, "expected boolean.");
}

function exactObject(value, required, optional, location) {
  if (!isObject(value)) fail(location, "expected object.");
  for (const key of required) if (!own(value, key)) fail(`${location}.${key}`, "field is required.");
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`${location}.${key}`, "unknown field.");
}
function authoredObject(value,required,location){if(!isObject(value))fail(location,"expected object.");for(const key of required)if(!own(value,key))fail(`${location}.${key}`,"field is required.");}

function nonEmpty(value, location, maximum = 32768) {
  if (typeof value !== "string" || !value.trim()) fail(location, "expected non-empty string.");
  if (Buffer.byteLength(value, "utf8") > maximum) fail(location, `exceeds ${maximum} UTF-8 bytes.`);
  return value.trim();
}

function stringList(value, location, {nonEmptyItems = true, maximum = 100} = {}) {
  if (!Array.isArray(value) || value.length > maximum) fail(location, `expected an array of at most ${maximum} strings.`);
  return value.map((item, index) => nonEmptyItems ? nonEmpty(item, `${location}[${index}]`, 4096) : String(item));
}

function canonicalRelative(value, location, {extension = null, prefix = null} = {}) {
  const raw = nonEmpty(value, location, 1024);
  if (value !== raw) fail(location, "path must not contain leading or trailing whitespace.");
  if (raw.includes("\\")) fail(location, "path must use canonical forward slashes.");
  if (path.posix.isAbsolute(raw) || /^[A-Za-z]:/u.test(raw) || raw.includes("\0")) fail(location, "absolute paths are forbidden.");
  const normalized = path.posix.normalize(raw);
  if (normalized === "." || normalized === ".." || normalized.startsWith("../") || normalized !== raw) fail(location, "path must be canonical and remain inside the allowed root.");
  if (normalized.split("/").some(part => !SAFE_SEGMENT.test(part))) fail(location, "path contains an unsafe segment.");
  if (extension && !normalized.endsWith(extension)) fail(location, `path must end with ${extension}.`);
  if (prefix && !normalized.startsWith(prefix)) fail(location, `path must be inside ${prefix}.`);
  return normalized;
}

function semanticTask(value, expectedVersion, location = "$") {
  exactObject(value, ["schemaVersion", "title", "instruction", "expectedResult", "materials", "protect"], [], location);
  if (value.schemaVersion !== expectedVersion) fail(`${location}.schemaVersion`, `expected ${expectedVersion}.`);
  return {
    schemaVersion: expectedVersion,
    title: nonEmpty(value.title, `${location}.title`, 512),
    instruction: nonEmpty(value.instruction, `${location}.instruction`),
    expectedResult: nonEmpty(value.expectedResult, `${location}.expectedResult`),
    materials: stringList(value.materials, `${location}.materials`).map((item, index) => canonicalRelative(item, `${location}.materials[${index}]`)),
    protect: stringList(value.protect, `${location}.protect`)
  };
}

function technicalSections(value, location, acceptedTech) {
  if (!Array.isArray(value) || !value.length) fail(location, "must be a non-empty array.");
  const seen = new Set();
  return value.map((section, index) => {
    const here = `${location}[${index}]`;
    authoredObject(section, ["document", "headings"], here);
    const document = canonicalRelative(section.document, `${here}.document`, {extension: ".md"});
    const headings = stringList(section.headings, `${here}.headings`);
    if (!headings.length) fail(`${here}.headings`, "must be non-empty.");
    const accepted = acceptedTech?.documents?.[document];
    for (const heading of headings) {
      const key = `${document}\n${heading}`;
      if (seen.has(key)) fail(here, "duplicate technical heading reference.");
      seen.add(key);
    }
    return {...section,document,headings};
  });
}

function validateTechManifest(value) {
  exactObject(value, ["schemaVersion", "revision", "documents", "createdAt"], [], "$");
  if (value.schemaVersion !== DOCUMENT_KINDS.TECH_MANIFEST) fail("$.schemaVersion", `expected ${DOCUMENT_KINDS.TECH_MANIFEST}.`);
  if (!Number.isSafeInteger(value.revision) || value.revision < 1) fail("$.revision", "expected positive integer.");
  if (!Array.isArray(value.documents) || !value.documents.length) fail("$.documents", "must be non-empty.");
  const documents = Object.create(null);
  const normalized = value.documents.map((item, index) => {
    const here = `$.documents[${index}]`;
    exactObject(item, ["path", "headings", "hash"], [], here);
    const documentPath = canonicalRelative(item.path, `${here}.path`, {extension: ".md"});
    if (documents[documentPath]) fail(`${here}.path`, "duplicate document.");
    const headings = stringList(item.headings, `${here}.headings`);
    if (!headings.length || new Set(headings).size !== headings.length) fail(`${here}.headings`, "headings must be non-empty and unique.");
    if (!HEX_HASH.test(item.hash)) fail(`${here}.hash`, "expected sha256 hash.");
    documents[documentPath] = {headings, hash: item.hash};
    return {path: documentPath, headings, hash: item.hash};
  });
  const createdAt = nonEmpty(value.createdAt, "$.createdAt", 64);
  if (Number.isNaN(Date.parse(createdAt))) fail("$.createdAt", "expected ISO date-time.");
  return {value: {schemaVersion: DOCUMENT_KINDS.TECH_MANIFEST, revision: value.revision, documents: normalized, createdAt}, index: {revision: value.revision, documents}};
}

function validatePlanMap(value) {
  authoredObject(value, ["schemaVersion", "title", "groups"], "$");
  if (value.schemaVersion !== DOCUMENT_KINDS.PLAN_MAP) fail("$.schemaVersion", `expected ${DOCUMENT_KINDS.PLAN_MAP}.`);
  if (!Array.isArray(value.groups) || !value.groups.length) fail("$.groups", "must be non-empty.");
  const files = new Set();
  const groups = value.groups.map((group, index) => {
    const here = `$.groups[${index}]`;
    authoredObject(group, ["file", "title", "purpose"], here);
    const file = canonicalRelative(group.file, `${here}.file`, {extension: ".json", prefix: "groups/"});
    if (files.has(file)) fail(`${here}.file`, "duplicate group file.");
    files.add(file);
    return {...group,file, title: nonEmpty(group.title, `${here}.title`, 512), purpose: nonEmpty(group.purpose, `${here}.purpose`, 4096)};
  });
  return {...value,schemaVersion: DOCUMENT_KINDS.PLAN_MAP, title: nonEmpty(value.title, "$.title", 512), groups};
}

function validatePlanGroup(value, {acceptedTech = null} = {}) {
  if (!acceptedTech) fail("$.steps", "accepted TECH manifest is required.");
  authoredObject(value, ["schemaVersion", "title", "purpose", "protect", "steps"], "$");
  if (value.schemaVersion !== DOCUMENT_KINDS.PLAN_GROUP) fail("$.schemaVersion", `expected ${DOCUMENT_KINDS.PLAN_GROUP}.`);
  if (!Array.isArray(value.steps) || !value.steps.length) fail("$.steps", "must be non-empty.");
  const steps = value.steps.map((step, index) => {
    const here = `$.steps[${index}]`;
    authoredObject(step, ["title", "implementation", "technicalSections", "protect"], here);
    return {...step,
      title: nonEmpty(step.title, `${here}.title`, 512),
      implementation: nonEmpty(step.implementation, `${here}.implementation`),
      technicalSections: technicalSections(step.technicalSections, `${here}.technicalSections`, acceptedTech),
      protect: stringList(step.protect, `${here}.protect`)
    };
  });
  return {...value,schemaVersion: DOCUMENT_KINDS.PLAN_GROUP, title: nonEmpty(value.title, "$.title", 512), purpose: nonEmpty(value.purpose, "$.purpose", 4096), protect: stringList(value.protect, "$.protect"), steps};
}

function validateVerificationPlan(value, {acceptedTech = null} = {}) {
  if (!acceptedTech) fail("$.checks", "accepted TECH manifest is required.");
  authoredObject(value, ["schemaVersion", "checks"], "$");
  if (value.schemaVersion !== DOCUMENT_KINDS.VERIFICATION_PLAN) fail("$.schemaVersion", `expected ${DOCUMENT_KINDS.VERIFICATION_PLAN}.`);
  if (!Array.isArray(value.checks) || !value.checks.length) fail("$.checks", "must be non-empty.");
  return {...value,schemaVersion: DOCUMENT_KINDS.VERIFICATION_PLAN, checks: value.checks.map((check, index) => {
    const here = `$.checks[${index}]`;
    authoredObject(check, ["title", "procedure", "expectedResult", "technicalSections", "requiresApplication", "requiresVisualEvidence"], here);
    if (typeof check.requiresApplication !== "boolean" || typeof check.requiresVisualEvidence !== "boolean" || (check.userAcceptanceRequired !== undefined && typeof check.userAcceptanceRequired !== "boolean")) fail(here, "application, visual and user-acceptance flags must be booleans.");
    if (check.requiresVisualEvidence && !check.requiresApplication) fail(`${here}.requiresVisualEvidence`, "visual evidence requires application execution.");
    return {...check,title: nonEmpty(check.title, `${here}.title`, 512), procedure: nonEmpty(check.procedure, `${here}.procedure`), expectedResult: nonEmpty(check.expectedResult, `${here}.expectedResult`), technicalSections: technicalSections(check.technicalSections, `${here}.technicalSections`, acceptedTech), requiresApplication: check.requiresApplication, requiresVisualEvidence: check.requiresVisualEvidence, userAcceptanceRequired: check.userAcceptanceRequired === true};
  })};
}

function validatePlanManifest(value) {
  exactObject(value, ["schemaVersion", "manifestRevision", "techRevision", "profile", "promptProvenance", "groups", "orderedStepIds", "createdAt"], [], "$");
  if (value.schemaVersion !== DOCUMENT_KINDS.PLAN_MANIFEST) fail("$.schemaVersion", `expected ${DOCUMENT_KINDS.PLAN_MANIFEST}.`);
  for (const field of ["manifestRevision", "techRevision"]) if (!Number.isSafeInteger(value[field]) || value[field] < 1) fail(`$.${field}`, "expected positive integer.");
  if (!["standard", "high_guidance"].includes(value.profile)) fail("$.profile", "unsupported profile.");
  exactObject(value.promptProvenance, ["buildPromptId", "coveragePromptId", "executionPromptId", "promptSetVersion"], [], "$.promptProvenance");
  if (!Array.isArray(value.groups) || !value.groups.length) fail("$.groups", "must be non-empty.");
  const stepIds = [];
  const groupIds = new Set();
  const groupPaths = new Set();
  const groups = value.groups.map((group, index) => {
    const here = `$.groups[${index}]`;
    exactObject(group, ["groupId", "path", "hash", "stepIds"], [], here);
    const groupId = nonEmpty(group.groupId, `${here}.groupId`, 200);
    const groupPath = canonicalRelative(group.path, `${here}.path`, {extension: ".json", prefix: "groups/"});
    if (groupIds.has(groupId)) fail(`${here}.groupId`, "duplicate group ID.");
    if (groupPaths.has(groupPath)) fail(`${here}.path`, "duplicate group path.");
    groupIds.add(groupId);
    groupPaths.add(groupPath);
    if (!HEX_HASH.test(group.hash)) fail(`${here}.hash`, "expected sha256 hash.");
    const ids = stringList(group.stepIds, `${here}.stepIds`);
    if (!ids.length) fail(`${here}.stepIds`, "must be non-empty.");
    stepIds.push(...ids);
    return {groupId, path: groupPath, hash: group.hash, stepIds: ids};
  });
  const orderedStepIds = stringList(value.orderedStepIds, "$.orderedStepIds");
  if (orderedStepIds.length !== stepIds.length || orderedStepIds.some((item, index) => item !== stepIds[index]) || new Set(stepIds).size !== stepIds.length) fail("$.orderedStepIds", "must be the unique linear group step order.");
  const promptProvenance = Object.fromEntries(Object.entries(value.promptProvenance).map(([key, item]) => [key, nonEmpty(item, `$.promptProvenance.${key}`, 256)]));
  const createdAt = nonEmpty(value.createdAt, "$.createdAt", 64);
  if (Number.isNaN(Date.parse(createdAt))) fail("$.createdAt", "expected ISO date-time.");
  return {schemaVersion: DOCUMENT_KINDS.PLAN_MANIFEST, manifestRevision: value.manifestRevision, techRevision: value.techRevision, profile: value.profile, promptProvenance, groups, orderedStepIds, createdAt};
}

function validateProjectDocument(kind, value, options = {}) {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch (error) { throw documentError(`Invalid JSON: ${error.message}`); }
  }
  const schema = DOCUMENT_SCHEMAS[kind];
  if (!schema) fail("$.schemaVersion", `unsupported document kind ${JSON.stringify(kind)}.`);
  validateSchema(schema, value);
  switch (kind) {
    case "CURRENT_TASK": return semanticTask(value, DOCUMENT_KINDS.CURRENT_TASK);
    case "DIRECT_ORDER": return semanticTask(value, DOCUMENT_KINDS.DIRECT_ORDER);
    case "TECH_MANIFEST": return validateTechManifest(value).value;
    case "PLAN_MAP": return validatePlanMap(value);
    case "PLAN_GROUP": return validatePlanGroup(value, options);
    case "PLAN_MANIFEST": return validatePlanManifest(value);
    case "VERIFICATION_PLAN": return validateVerificationPlan(value, options);
    default: fail("$.schemaVersion", `unsupported document kind ${JSON.stringify(kind)}.`);
  }
}

function techManifestIndex(value) { return validateTechManifest(value).index; }

function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalJson(value[key])]));
}

function serializeProjectDocument(kind, value, options = {}) {
  return `${JSON.stringify(canonicalJson(validateProjectDocument(kind, value, options)), null, 2)}\n`;
}

function hashProjectDocument(kind, value, options = {}) {
  return `sha256:${crypto.createHash("sha256").update(serializeProjectDocument(kind, value, options)).digest("hex")}`;
}

function validateModelAuthoredDocument(kind, value, options = {}) {
  if (!MODEL_AUTHORED_KINDS.includes(kind)) fail("$.schemaVersion", `${kind} is machine-authored and cannot be accepted from a model.`);
  return validateProjectDocument(kind, value, options);
}

function revisionGuard(expectedRevision, currentRevision) {
  for (const [name, value] of [["expectedRevision", expectedRevision], ["currentRevision", currentRevision]]) {
    if (!Number.isSafeInteger(value) || value < 0) fail(`$.${name}`, "expected a non-negative integer.");
  }
  if (expectedRevision !== currentRevision) fail("$.expectedRevision", `stale revision; current revision is ${currentRevision}.`);
  return currentRevision + 1;
}

const ARTIFACT_PATH_RULES = Object.freeze({
  CURRENT_TASK: /(?:^|\/)CURRENT_TASK\.json$/u,
  DIRECT_ORDER: /(?:^|\/)DIRECT_ORDER\.json$/u,
  TECH_MANIFEST: /(?:^|\/)TECH_MANIFEST\.json$/u,
  PLAN_MAP: /(?:^|\/)PLAN\.json$/u,
  PLAN_GROUP: /(?:^|\/)groups\/[0-9]{2,}\.json$/u,
  PLAN_MANIFEST: /(?:^|\/)PLAN_MANIFEST\.json$/u,
  VERIFICATION_PLAN: /(?:^|\/)VERIFICATION_PLAN\.json$/u
});

function prepareProjectDocumentWrite({kind, relativePath, value, authority, expectedRevision, currentRevision, acceptedTech = null}) {
  exactObject(arguments[0], ["kind", "relativePath", "value", "authority", "expectedRevision", "currentRevision"], ["acceptedTech"], "$write");
  if (!DOCUMENT_SCHEMAS[kind]) fail("$write.kind", `unsupported document kind ${JSON.stringify(kind)}.`);
  if (!["model", "runtime"].includes(authority)) fail("$write.authority", "expected model or runtime.");
  if (authority === "model" && !MODEL_AUTHORED_KINDS.includes(kind)) fail("$write.kind", `${kind} is machine-authored and cannot be accepted from a model.`);
  const target = canonicalRelative(relativePath, "$write.relativePath", {extension: ".json"});
  if (!ARTIFACT_PATH_RULES[kind].test(target)) fail("$write.relativePath", `path does not match the canonical ${kind} artifact name.`);
  const nextRevision = revisionGuard(expectedRevision, currentRevision);
  const body = authority === "model"
    ? validateModelAuthoredDocument(kind, value, {acceptedTech})
    : validateProjectDocument(kind, value, {acceptedTech});
  if (kind === "TECH_MANIFEST" && body.revision !== nextRevision) fail("$.revision", `must equal next revision ${nextRevision}.`);
  if (kind === "PLAN_MANIFEST" && body.manifestRevision !== nextRevision) fail("$.manifestRevision", `must equal next revision ${nextRevision}.`);
  const serialized = serializeProjectDocument(kind, body, {acceptedTech});
  return deepFreeze({
    kind,
    relativePath: target,
    body,
    serialized,
    bodyHash: `sha256:${crypto.createHash("sha256").update(serialized).digest("hex")}`,
    baseRevision: currentRevision,
    nextRevision
  });
}

function acceptedTechIndex(value) {
  if (value && Array.isArray(value.documents)) return techManifestIndex(value);
  if (value && Number.isSafeInteger(value.revision) && isObject(value.documents)) return value;
  fail("$.acceptedTech", "expected a validated accepted TECH manifest or index.");
}

function validatePlanPackage(value, {acceptedTech, expectedRevision, currentRevision} = {}) {
  exactObject(value, ["plan", "groups", "manifest"], [], "$package");
  const nextRevision = revisionGuard(expectedRevision, currentRevision);
  const techIndex = acceptedTechIndex(acceptedTech);
  const plan = validateProjectDocument("PLAN_MAP", value.plan);
  if (!Array.isArray(value.groups) || !value.groups.length) fail("$package.groups", "must be a non-empty array.");
  const groups = value.groups.map((entry, index) => {
    const here = `$package.groups[${index}]`;
    exactObject(entry, ["path", "body"], [], here);
    const groupPath = canonicalRelative(entry.path, `${here}.path`, {extension: ".json", prefix: "groups/"});
    const body = validateProjectDocument("PLAN_GROUP", entry.body, {acceptedTech: techIndex});
    return {path: groupPath, body};
  });
  const manifest = validateProjectDocument("PLAN_MANIFEST", value.manifest);
  if (plan.groups.length !== groups.length || groups.length !== manifest.groups.length) fail("$package.groups", "PLAN map, group bodies and manifest must have the same group count.");
  if (manifest.manifestRevision !== nextRevision) fail("$package.manifest.manifestRevision", `must equal next revision ${nextRevision}.`);
  if (manifest.techRevision !== techIndex.revision) fail("$package.manifest.techRevision", "must match the accepted TECH revision.");
  for (let index = 0; index < groups.length; index += 1) {
    const mapEntry = plan.groups[index];
    const groupEntry = groups[index];
    const manifestEntry = manifest.groups[index];
    if (mapEntry.file !== groupEntry.path || mapEntry.file !== manifestEntry.path) fail(`$package.groups[${index}].path`, "map, body and manifest order/path must match.");
    if (manifestEntry.stepIds.length !== groupEntry.body.steps.length) fail(`$package.manifest.groups[${index}].stepIds`, "must contain one machine ID for every semantic step.");
    const actualHash = hashProjectDocument("PLAN_GROUP", groupEntry.body, {acceptedTech: techIndex});
    if (manifestEntry.hash !== actualHash) fail(`$package.manifest.groups[${index}].hash`, "does not match the canonical group body.");
  }
  return deepFreeze({plan, groups, manifest, techRevision: techIndex.revision, baseRevision: currentRevision, nextRevision});
}

function preparePlanPackageWrite({relativeRoot, package: packageValue, acceptedTech, expectedRevision, currentRevision}) {
  exactObject(arguments[0], ["relativeRoot", "package", "acceptedTech", "expectedRevision", "currentRevision"], [], "$packageWrite");
  const root = canonicalRelative(relativeRoot, "$packageWrite.relativeRoot");
  const techIndex = acceptedTechIndex(acceptedTech);
  const validated = validatePlanPackage(packageValue, {acceptedTech: techIndex, expectedRevision, currentRevision});
  const entries = [
    {kind: "PLAN_MAP", relativePath: `${root}/PLAN.json`, body: validated.plan},
    ...validated.groups.map(group => ({kind: "PLAN_GROUP", relativePath: `${root}/${group.path}`, body: group.body})),
    {kind: "PLAN_MANIFEST", relativePath: `${root}/PLAN_MANIFEST.json`, body: validated.manifest}
  ];
  const documents = entries.map(entry => {
    const target = canonicalRelative(entry.relativePath, "$packageWrite.relativePath", {extension: ".json"});
    if (!ARTIFACT_PATH_RULES[entry.kind].test(target)) fail("$packageWrite.relativePath", `path does not match the canonical ${entry.kind} artifact name.`);
    const options = entry.kind === "PLAN_GROUP" ? {acceptedTech: techIndex} : {};
    const serialized = serializeProjectDocument(entry.kind, entry.body, options);
    return {
      ...entry,
      relativePath: target,
      serialized,
      bodyHash: `sha256:${crypto.createHash("sha256").update(serialized).digest("hex")}`
    };
  });
  return deepFreeze({
    documents,
    techRevision: validated.techRevision,
    baseRevision: validated.baseRevision,
    nextRevision: validated.nextRevision
  });
}

function validateLegacyProjectSettingsSnapshot(settings) {
  exactObject(settings, [
    "usePlan", "executionMode", "stepCheckEnabled", "projectPlanDetailProfile",
    "verificationPlanEnabled", "enabledChecks", "finalCheckScope", "finalCheckBehavior", "maxCheckSweeps"
  ], ["screenshotPolicy"], "$settings");
  for (const field of ["usePlan", "stepCheckEnabled", "verificationPlanEnabled"]) {
    if (typeof settings[field] !== "boolean") fail(`$settings.${field}`, "expected boolean.");
  }
  if (!["whole", "steps"].includes(settings.executionMode)) fail("$settings.executionMode", "expected whole or steps.");
  if (!["standard", "high_guidance"].includes(settings.projectPlanDetailProfile)) fail("$settings.projectPlanDetailProfile", "unsupported profile.");
  if (!Array.isArray(settings.enabledChecks) || !settings.enabledChecks.length || new Set(settings.enabledChecks).size !== settings.enabledChecks.length) fail("$settings.enabledChecks", "must be a non-empty unique array.");
  for (const item of settings.enabledChecks) if (!["SPEC", "FUNCTIONAL", "UI_QUALITY", "SAFETY", "PERFORMANCE"].includes(item)) fail("$settings.enabledChecks", `unknown check ${JSON.stringify(item)}.`);
  if (!settings.enabledChecks.includes("FUNCTIONAL")) fail("$settings.enabledChecks", "FUNCTIONAL is required.");
  if (!["whole", "items"].includes(settings.finalCheckScope)) fail("$settings.finalCheckScope", "expected whole or items.");
  if (!["independent_audit", "check_and_fix"].includes(settings.finalCheckBehavior)) fail("$settings.finalCheckBehavior", "unsupported final check behavior.");
  if (!Number.isSafeInteger(settings.maxCheckSweeps) || settings.maxCheckSweeps < 1 || settings.maxCheckSweeps > 10) fail("$settings.maxCheckSweeps", "must be between 1 and 10.");
  if(settings.screenshotPolicy!==undefined){exactObject(settings.screenshotPolicy,["mode","instructions"],[],"$settings.screenshotPolicy");if(!["relevant","required"].includes(settings.screenshotPolicy.mode))fail("$settings.screenshotPolicy.mode","expected relevant or required.");if(typeof settings.screenshotPolicy.instructions!=="string")fail("$settings.screenshotPolicy.instructions","expected string.");}
  if (!settings.usePlan) {
    if (settings.executionMode !== "whole") fail("$settings.executionMode", "must be whole when usePlan is false.");
    if (settings.stepCheckEnabled) fail("$settings.stepCheckEnabled", "must be false when usePlan is false.");
    if (settings.finalCheckScope !== "whole") fail("$settings.finalCheckScope", "must be whole when usePlan is false.");
  }
  if (settings.executionMode === "steps" && !settings.usePlan) fail("$settings.executionMode", "steps requires usePlan=true.");
  if (settings.executionMode === "whole" && settings.stepCheckEnabled) fail("$settings.stepCheckEnabled", "must be false for whole execution.");
  if (settings.finalCheckScope === "items" && !settings.usePlan) fail("$settings.finalCheckScope", "items requires usePlan=true.");
  return settings;
}

const RUN_POLICY_DISPATCH_FIELDS = Object.freeze([
  "schemaVersion", "planningMode", "planDetail", "executionMode", "localStepCheck",
  "finalVerificationEnabled", "enabledFinalChecks", "finalCheckScope", "finalCheckBehavior",
  "verificationPlanMode", "verificationPlanExecutionMode", "maxCheckSweeps", "screenshotMode",
  "screenshotInstructions", "verificationParticipation", "preparationInstructions",
  "executionInstructions", "verificationInstructions", "helperAgents", "accessMode",
  "applyProjectRules", "usePlan", "stepCheckEnabled", "projectPlanDetailProfile",
  "verificationPlanEnabled", "enabledChecks", "promptSelectionRevision",
  "projectAutonomyMode", "projectAutonomyModeRevision"
]);

function validateRunPolicyDispatchSnapshot(settings) {
  exactObject(settings, RUN_POLICY_DISPATCH_FIELDS, ["screenshotPolicy","specificationWorkflowVersion","specConsistencyEnabled","specRoleInstructions"], "$settings");
  if (settings.schemaVersion !== "RunPolicySnapshot.v1") fail("$settings.schemaVersion", "expected RunPolicySnapshot.v1.");
  for (const field of ["localStepCheck", "finalVerificationEnabled", "applyProjectRules", "usePlan", "stepCheckEnabled", "verificationPlanEnabled"]) {
    if (typeof settings[field] !== "boolean") fail(`$settings.${field}`, "expected boolean.");
  }
  if (!["none", "reuseAccepted", "generate"].includes(settings.planningMode)) fail("$settings.planningMode", "unsupported planning mode.");
  if (!["standard", "highGuidance"].includes(settings.planDetail)) fail("$settings.planDetail", "unsupported plan detail.");
  if (!["whole", "steps"].includes(settings.executionMode)) fail("$settings.executionMode", "expected whole or steps.");
  if (!["whole", "items"].includes(settings.finalCheckScope)) fail("$settings.finalCheckScope", "expected whole or items.");
  if (!["independent_audit", "check_and_fix"].includes(settings.finalCheckBehavior)) fail("$settings.finalCheckBehavior", "unsupported final check behavior.");
  if (!["none", "reuseAccepted", "generate"].includes(settings.verificationPlanMode)) fail("$settings.verificationPlanMode", "unsupported verification plan mode.");
  if (!["whole", "items"].includes(settings.verificationPlanExecutionMode)) fail("$settings.verificationPlanExecutionMode", "expected whole or items.");
  if (!["off", "relevant", "required"].includes(settings.screenshotMode)) fail("$settings.screenshotMode", "unsupported screenshot mode.");
  if (!["ai", "userAndAi"].includes(settings.verificationParticipation)) fail("$settings.verificationParticipation", "unsupported verification participation.");
  if (!["forbidden", "allowed"].includes(settings.helperAgents)) fail("$settings.helperAgents", "unsupported helper-agent mode.");
  if (!["projectWrite", "fullComputer"].includes(settings.accessMode)) fail("$settings.accessMode", "unsupported access mode.");
  if (!["standard", "high_guidance"].includes(settings.projectPlanDetailProfile)) fail("$settings.projectPlanDetailProfile", "unsupported profile.");
  if (!["COLLABORATIVE", "AI_LEADS", "USER_LEADS", "AUTONOMOUS"].includes(settings.projectAutonomyMode)) fail("$settings.projectAutonomyMode", "unsupported autonomy mode.");
  if(settings.specificationWorkflowVersion!==undefined){
    if(settings.specificationWorkflowVersion!==1||settings.usePlan!==true)fail("$settings.specificationWorkflowVersion","is valid only as version 1 for planned runs.");
    if(typeof settings.specConsistencyEnabled!=="boolean")fail("$settings.specConsistencyEnabled","expected boolean.");
    if(!settings.specRoleInstructions||typeof settings.specRoleInstructions!=="object"||Array.isArray(settings.specRoleInstructions))fail("$settings.specRoleInstructions","expected object.");
    const names=["specAuthor","specAnalyzer","specEditor","specCheck","specSetCheck"],keys=Object.keys(settings.specRoleInstructions);if(keys.some(name=>!names.includes(name)))fail("$settings.specRoleInstructions","contains unknown role.");for(const name of names)if(typeof settings.specRoleInstructions[name]!=="string")fail(`$settings.specRoleInstructions.${name}`,"expected string.");
  }else if(settings.specConsistencyEnabled!==undefined||settings.specRoleInstructions!==undefined)fail("$settings.specificationWorkflowVersion","is required with specification settings.");
  for (const field of ["screenshotInstructions", "preparationInstructions", "executionInstructions", "verificationInstructions"]) if (typeof settings[field] !== "string") fail(`$settings.${field}`, "expected string.");
  for (const field of ["maxCheckSweeps", "promptSelectionRevision", "projectAutonomyModeRevision"]) if (!Number.isSafeInteger(settings[field]) || settings[field] < 1) fail(`$settings.${field}`, "expected positive integer.");
  const allowedChecks = ["SPEC", "FUNCTIONAL", "UI_QUALITY", "SAFETY", "PERFORMANCE"];
  for (const field of ["enabledFinalChecks", "enabledChecks"]) {
    if (!Array.isArray(settings[field]) || new Set(settings[field]).size !== settings[field].length) fail(`$settings.${field}`, "must be a unique array.");
    for (const item of settings[field]) if (!allowedChecks.includes(item)) fail(`$settings.${field}`, `unknown check ${JSON.stringify(item)}.`);
  }
  if (JSON.stringify(settings.enabledChecks) !== JSON.stringify(settings.enabledFinalChecks)) fail("$settings.enabledChecks", "must equal enabledFinalChecks.");
  if (settings.finalVerificationEnabled) {
    if (!settings.enabledFinalChecks.includes("FUNCTIONAL")) fail("$settings.enabledFinalChecks", "FUNCTIONAL is required when final verification is enabled.");
  } else if (settings.enabledFinalChecks.length || settings.verificationPlanMode !== "none" || settings.verificationPlanEnabled) {
    fail("$settings.finalVerificationEnabled", "disabled final verification requires no final checks or verification plan.");
  }
  if (settings.usePlan !== (settings.planningMode !== "none")) fail("$settings.usePlan", "must match planningMode.");
  if (settings.localStepCheck !== settings.stepCheckEnabled || (settings.stepCheckEnabled && !(settings.usePlan && settings.executionMode === "steps"))) fail("$settings.stepCheckEnabled", "localStepCheck must equal stepCheckEnabled; step checks require planned step execution.");
  if (!settings.usePlan && (settings.executionMode !== "whole" || settings.finalCheckScope !== "whole")) fail("$settings.usePlan", "plan-free execution must use whole scopes.");
  if (settings.verificationPlanEnabled !== (settings.finalVerificationEnabled && settings.verificationPlanMode !== "none")) fail("$settings.verificationPlanEnabled", "must match final verification and verificationPlanMode.");
  if (settings.screenshotPolicy !== undefined) {
    exactObject(settings.screenshotPolicy, ["mode", "instructions"], [], "$settings.screenshotPolicy");
    if (!["relevant", "required"].includes(settings.screenshotPolicy.mode)) fail("$settings.screenshotPolicy.mode", "expected relevant or required.");
    if (typeof settings.screenshotPolicy.instructions !== "string") fail("$settings.screenshotPolicy.instructions", "expected string.");
  }
  return settings;
}

function validateProjectSettingsSnapshot(settings) {
  return settings?.schemaVersion === "RunPolicySnapshot.v1"
    ? validateRunPolicyDispatchSnapshot(settings)
    : validateLegacyProjectSettingsSnapshot(settings);
}

function canonicalRevisionReference(value,location){
  const raw=nonEmpty(value,location,1024);
  if(raw!==value||raw.includes("\\")||raw.includes("\0"))fail(location,"reference must be canonical.");
  const match=/^([^?#]+)(?:\?revision=([1-9][0-9]*))?$/u.exec(raw);
  if(!match)fail(location,"reference may contain only one positive revision query.");
  const logicalPath=canonicalRelative(match[1],location,{extension:".json"});
  const pathBound=/(?:^|\/)(?:revisions\/[1-9][0-9]*(?:\/|$)|(?:snapshots|direct)\/[1-9][0-9]*\.json$)/u.test(logicalPath);
  if(!match[2]&&!pathBound)fail(location,"reference must be bound to an explicit positive revision.");
  return raw;
}

function validateDispatchBoundary(value) {
  exactObject(value, ["route", "settings", "documentRefs"], ["stage"], "$dispatch");
  if (!["PROJECT", "DIRECT"].includes(value.route)) fail("$dispatch.route", "expected PROJECT or DIRECT.");
  const stage=value.stage==null?null:String(value.stage);
  if(stage!==null&&!['SOURCE_IDEA_CHECK','TECH','PLAN','DIRECT_ORDER','EXECUTION','FINAL_CHECKS','VERIFICATION_PLAN_CHECKS'].includes(stage))fail("$dispatch.stage","is not dispatchable.");
  const settings = validateProjectSettingsSnapshot(value.settings);
  exactObject(value.documentRefs, ["taskSnapshot"], ["advisorHandoff","sourceIdea","techManifest", "planManifest", "verificationPlan", "directOrder"], "$dispatch.documentRefs");
  const refs = Object.fromEntries(Object.entries(value.documentRefs).map(([key, item]) => [key, canonicalRevisionReference(item, `$dispatch.documentRefs.${key}`)]));
  if (value.route === "DIRECT") {
    if(stage!==null&&!['DIRECT_ORDER','EXECUTION','FINAL_CHECKS'].includes(stage))fail("$dispatch.stage","is forbidden for DIRECT route.");
    if (!refs.directOrder) fail("$dispatch.documentRefs.directOrder", "is required for DIRECT route.");
    for (const field of ["techManifest", "planManifest", "verificationPlan"]) if (refs[field]) fail(`$dispatch.documentRefs.${field}`, "is forbidden for DIRECT route.");
    if (settings.usePlan || settings.verificationPlanEnabled) fail("$dispatch.settings", "DIRECT route cannot enable PLAN or verification plan.");
  } else {
    if (refs.directOrder) fail("$dispatch.documentRefs.directOrder", "is forbidden for PROJECT route.");
    const authoringStage=stage&&['SOURCE_IDEA_CHECK','TECH','PLAN'].includes(stage);
    if(stage==='SOURCE_IDEA_CHECK'&&!refs.sourceIdea)fail("$dispatch.documentRefs.sourceIdea","is required for the first source check.");
    if(stage!==null&&stage!=='SOURCE_IDEA_CHECK'&&refs.sourceIdea)fail("$dispatch.documentRefs.sourceIdea","is forbidden after the one-time source check.");
    // TECH has no manifest during first authoring, but does have the previously
    // accepted manifest when a strict final check sends the run back for a
    // revision. In that revision cycle the old accepted TECH is required input,
    // not a prematurely activated replacement.
    if(!authoringStage||stage==='PLAN'){
      if (!refs.techManifest) fail("$dispatch.documentRefs.techManifest", "is required for this PROJECT stage.");
    }else if(stage==='SOURCE_IDEA_CHECK'&&refs.techManifest)fail("$dispatch.documentRefs.techManifest","is not active before TECH is accepted.");
    if(!authoringStage){
      if (Boolean(refs.planManifest) !== settings.usePlan) fail("$dispatch.documentRefs.planManifest", "presence must match usePlan.");
      if (Boolean(refs.verificationPlan) !== settings.verificationPlanEnabled) fail("$dispatch.documentRefs.verificationPlan", "presence must match verificationPlanEnabled.");
    }
  }
  return deepFreeze({route: value.route, ...(stage===null?{}:{stage}), settings: {...settings, enabledChecks: [...settings.enabledChecks]}, documentRefs: refs});
}

function normalizeProjectSettings(settings) {
  if (!isObject(settings)) fail("$", "settings must be an object.");
  const allowed = ["usePlan", "executionMode", "stepCheckEnabled", "projectPlanDetailProfile", "verificationPlanEnabled", "enabledChecks", "finalCheckScope", "finalCheckBehavior", "maxCheckSweeps"];
  exactObject(settings, ["usePlan"], allowed.filter(key => key !== "usePlan"), "$");
  if (typeof settings.usePlan !== "boolean") fail("$.usePlan", "expected boolean.");
  const usePlan = settings.usePlan;
  const executionMode = settings.executionMode ?? (usePlan ? "steps" : "whole");
  const stepCheckEnabled = settings.stepCheckEnabled ?? (executionMode === "steps");
  if (settings.enabledChecks != null && !Array.isArray(settings.enabledChecks)) fail("$.enabledChecks", "expected array.");
  const enabledChecks = settings.enabledChecks == null ? ["FUNCTIONAL"] : [...settings.enabledChecks];
  const maxCheckSweeps = settings.maxCheckSweeps == null ? 3 : settings.maxCheckSweeps;
  return validateProjectSettingsSnapshot({
    usePlan,
    executionMode,
    stepCheckEnabled,
    projectPlanDetailProfile: settings.projectPlanDetailProfile ?? "standard",
    verificationPlanEnabled: settings.verificationPlanEnabled ?? false,
    enabledChecks,
    finalCheckScope: settings.finalCheckScope ?? "whole",
    finalCheckBehavior: settings.finalCheckBehavior ?? "independent_audit",
    maxCheckSweeps
  });
}

module.exports = {
  DOCUMENT_KINDS,
  DOCUMENT_SCHEMAS,
  MODEL_AUTHORED_KINDS,
  validateProjectDocument,
  validateModelAuthoredDocument,
  serializeProjectDocument,
  hashProjectDocument,
  techManifestIndex,
  validatePlanPackage,
  preparePlanPackageWrite,
  prepareProjectDocumentWrite,
  validateProjectSettingsSnapshot,
  normalizeProjectSettings,
  validateDispatchBoundary,
  canonicalRelative
};
